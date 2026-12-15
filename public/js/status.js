import { api } from './api.js';

const { markRaw } = Vue;

export const methods = {
  showStatusOverview() {
    this.closeMobileNav();
    this.closeMqttInspector();
    this.closeSystemOverviewValues();
    this.closeStatusOverview();
    this.closeWarningLog();
    this.closeWatch();
    this.currentView = 'overview';
    this.currentTable = null;
    this.statusOverview = {
      devices: [],
      loading: true,
      connection: 'connecting',
      connectionText: 'Connecting',
      error: null,
      onlineTimeoutSeconds: 60,
      searchTerm: '',
      showDatabaseFields: false,
    };
    this.statusNow = Date.now();
    this.statusTimer = setInterval(() => {
      this.statusNow = Date.now();
    }, 1000);

    const source = markRaw(new EventSource('/api/status-overview/events'));
    this.statusSource = source;
    source.addEventListener('devices', (event) => {
      const data = JSON.parse(event.data);
      this.statusOverview.devices = data.devices.map((details) => ({
        id: String(details.id),
        serviceId: String(details.serviceId),
        details,
        displayName: details.name || details.device_name || details.serviceId,
        unknown: false,
        lastMessageAt: null,
        health: null,
        uptime: null,
      }));
      this.statusOverview.onlineTimeoutSeconds = data.onlineTimeoutSeconds;
      this.statusOverview.loading = false;
    });
    source.addEventListener('status', (event) => {
      const data = JSON.parse(event.data);
      this.statusOverview.connection = data.state === 'connected' ? 'connected' : 'connecting';
      this.statusOverview.connectionText = data.state === 'connected' ? 'MQTT connected' : 'Connecting to MQTT';
    });
    source.addEventListener('heartbeat', (event) => {
      try {
        const data = JSON.parse(event.data);
        const message = JSON.parse(data.payload);
        const index = this.statusOverview.devices.findIndex((device) => (
          device.id === data.deviceId && device.serviceId === data.serviceId
        ));
        const messageTimestamp = this.timestampMilliseconds(message.t);
        const device = index < 0
          ? {
            id: String(data.deviceId),
            serviceId: String(data.serviceId),
            details: { id: String(data.deviceId), service_id: String(data.serviceId) },
            displayName: 'Unknown Service',
            unknown: true,
          }
          : this.statusOverview.devices[index];
        const updatedDevice = {
          ...device,
          lastMessageAt: data.receivedAt,
          health: Number(message.h) === 1,
          uptime: this.formatUptime(message.v),
          deviceName: message.d,
          messageTimestamp,
          senderId: message.s,
          rawHeartbeat: message,
        };
        if (index < 0) this.statusOverview.devices.push(updatedDevice);
        else this.statusOverview.devices.splice(index, 1, updatedDevice);
      } catch (err) {
        this.statusOverview.error = `Invalid device heartbeat: ${err.message}`;
      }
    });
    source.addEventListener('error', (event) => {
      if (event.data) {
        const data = JSON.parse(event.data);
        this.statusOverview.connection = 'error';
        this.statusOverview.connectionText = 'MQTT disconnected';
        this.statusOverview.error = data.message;
        this.statusOverview.loading = false;
        source.close();
        this.statusSource = null;
      } else if (this.statusOverview.connection !== 'error') {
        this.statusOverview.connection = 'connecting';
        this.statusOverview.connectionText = 'Reconnecting to MQTT';
      }
    });
  },

  closeStatusOverview() {
    if (this.statusSource) this.statusSource.close();
    this.statusSource = null;
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
  },

  showWarningLog() {
    this.closeMobileNav();
    this.closeMqttInspector();
    this.closeSystemOverviewValues();
    this.closeWarningLog();
    this.closeStatusOverview();
    this.closeWatch();
    this.currentView = 'warning-log';
    this.currentTable = null;
    this.warningLog = {
      messages: [],
      connection: 'connecting',
      connectionText: 'Connecting',
      error: null,
    };
    const source = markRaw(new EventSource('/api/warning-log/events'));
    this.warningSource = source;
    source.addEventListener('status', (event) => {
      const data = JSON.parse(event.data);
      this.warningLog.connection = data.state === 'connected' ? 'connected' : 'connecting';
      this.warningLog.connectionText = data.state === 'connected' ? 'MQTT connected' : 'Connecting to MQTT';
    });
    source.addEventListener('warning', (event) => {
      const warning = JSON.parse(event.data);
      this.warningLog.messages.unshift(warning);
      if (this.warningLog.messages.length > 1000) this.warningLog.messages.pop();
    });
    source.addEventListener('warning-error', (event) => {
      const data = JSON.parse(event.data);
      this.warningLog.error = `${data.topic}: ${data.message}`;
    });
    source.addEventListener('error', (event) => {
      if (event.data) {
        const data = JSON.parse(event.data);
        this.warningLog.connection = 'error';
        this.warningLog.connectionText = 'MQTT disconnected';
        this.warningLog.error = data.message;
        source.close();
        this.warningSource = null;
      } else if (this.warningLog.connection !== 'error') {
        this.warningLog.connection = 'connecting';
        this.warningLog.connectionText = 'Reconnecting to MQTT';
      }
    });
  },

  closeWarningLog() {
    if (this.warningSource) this.warningSource.close();
    this.warningSource = null;
  },

  async openRegisterDevice(device) {
    const returnFocus = document.activeElement;
    try {
      const tableName = 'dm_known_devices';
      const schema = await api(`/api/tables/${encodeURIComponent(tableName)}/schema`);
      this.currentTable = tableName;
      this.schema = schema;
      this.filterOptions = {};
      this.lookupOptions = {};
      const fields = this.buildFields(null);
      const rawValues = {
        id: device.id,
        service_id: device.serviceId,
        serviceId: device.serviceId,
        name: 'Unknown Service',
        device_name: 'Unknown Service',
        sender_id: device.rawHeartbeat.s,
        senderId: device.rawHeartbeat.s,
        sender: device.rawHeartbeat.s,
        s: device.rawHeartbeat.s,
        health: device.rawHeartbeat.h,
        h: device.rawHeartbeat.h,
        timestamp: device.rawHeartbeat.t,
        t: device.rawHeartbeat.t,
        uptime: device.rawHeartbeat.v,
        v: device.rawHeartbeat.v,
      };
      for (const field of fields) {
        if (!Object.prototype.hasOwnProperty.call(rawValues, field.name)) continue;
        const value = rawValues[field.name];
        field.value = field.type === 'boolean'
          ? Number(value) === 1
          : this.toInputValue(value);
        field.isNull = value === null || value === undefined;
      }
      this.editor = {
        show: true,
        mode: 'create',
        duplicate: false,
        returnToOverview: true,
        fields,
        pk: {},
        saving: false,
        error: null,
      };
      this.focusDialog('editorDialog', returnFocus);
    } catch (err) {
      this.statusOverview.error = `Failed to prepare device registration: ${err.message}`;
    }
  },

  async openKnownDevice(device) {
    const returnFocus = document.activeElement;
    await this.selectTable('dm_known_devices');
    if (!this.schema) return;
    this.openEdit(device.details, returnFocus);
  },

  isDeviceOnline(device) {
    if (device.lastMessageAt === null) return false;
    const timeout = this.statusOverview.onlineTimeoutSeconds * 1000;
    if (this.statusNow - device.lastMessageAt > timeout) return false;
    return !Number.isFinite(device.messageTimestamp) ||
      Math.abs(this.statusNow - device.messageTimestamp) <= timeout;
  },

  deviceStatusPriority(device) {
    if (!this.isDeviceOnline(device)) return 0;
    if (device.health === false) return 1;
    if (device.health === null) return 2;
    return 3;
  },

  timestampMilliseconds(timestamp) {
    const value = Number(timestamp);
    if (!Number.isFinite(value) || value <= 0) return NaN;
    return value < 1e12 ? value * 1000 : value;
  },

  formatTimeAgo(timestamp) {
    if (!Number.isFinite(timestamp)) return '—';
    let remaining = Math.max(0, Math.floor((this.statusNow - timestamp) / 1000));
    const units = [
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
      ['second', 1],
    ];
    const parts = [];
    for (const [unit, seconds] of units) {
      const count = Math.floor(remaining / seconds);
      if (count > 0) {
        parts.push(`${count} ${unit}${count === 1 ? '' : 's'}`);
        remaining %= seconds;
      }
      if (parts.length === 2) break;
    }
    return `${parts.length ? parts.join(' ') : '0 seconds'} ago`;
  },

  formatUptime(milliseconds) {
    const totalSeconds = Math.floor(Number(milliseconds) / 1000);
    if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return 'Unknown';
    const units = [
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
      ['second', 1],
    ];
    let remaining = totalSeconds;
    const parts = [];
    for (const [unit, seconds] of units) {
      const count = Math.floor(remaining / seconds);
      if (count > 0) {
        parts.push(`${count} ${unit}${count === 1 ? '' : 's'}`);
        remaining %= seconds;
      }
      if (parts.length === 2) break;
    }
    return parts.length ? parts.join(' ') : '0 seconds';
  },

};
