import { api } from './api.js';
import { ACTOR_COMMANDS } from './constants.js';

const { markRaw, nextTick } = Vue;

export const methods = {
  openWatch(row, tableName = this.currentTable) {
    this.closeWatch();
    this.focusDialog('watchDialog');
    const kind = tableName === 'dm_actors' ? 'ac' : 'va';
    const topic = `osh/${kind}/${row.value_group_id}/${row.id}`;
    const params = new URLSearchParams({
      table: tableName,
      value_group_id: row.value_group_id,
      id: row.id,
    });
    this.watch = {
      show: true,
      topic,
      table: tableName,
      value_group_id: row.value_group_id,
      id: row.id,
      status: 'connecting',
      statusText: 'Connecting',
      error: null,
      notice: null,
      clearing: false,
      command: '1',
      commandValue: '',
      sending: false,
      messages: [],
      senderNames: {},
      senderLookups: {},
    };
    nextTick(() => this.$refs.watchDialog?.focus());
    const source = markRaw(new EventSource(`/api/watch?${params}`));
    this.watchSource = source;
    source.addEventListener('status', (event) => {
      const status = JSON.parse(event.data);
      if (status.state === 'connected') {
        this.watch.status = 'connected';
        this.watch.statusText = 'Connected';
      } else if (status.state === 'connecting') {
        this.watch.status = 'connecting';
        this.watch.statusText = 'Reconnecting';
      }
    });
    source.addEventListener('message', (event) => {
      try {
        const { payload, retained, topic } = JSON.parse(event.data);
        if (payload === '') return;
        const data = JSON.parse(payload);
        const timestamp = Number(data.t);
        const offsetSeconds = (Date.now() - timestamp) / 1000;
        const inSync = Number.isFinite(offsetSeconds) && Math.abs(offsetSeconds) < 2;
        const command = data.c === undefined
          ? ''
          : `${Object.prototype.hasOwnProperty.call(ACTOR_COMMANDS, data.c) ? ACTOR_COMMANDS[data.c] : 'Unknown command'} (${data.c})`;
        const rawValue = data.v;
        const sender = data.s ?? '';
        const senderKey = String(sender);
        this.watch.messages.unshift({
          sender,
          senderName: this.watch.senderNames[senderKey] || '',
          command,
          value: rawValue === undefined ? '' : (typeof rawValue === 'object' ? JSON.stringify(rawValue) : String(rawValue)),
          timestamp: Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : 'Invalid timestamp',
          offset: inSync ? 'IN_SYNC' : Number.isFinite(offsetSeconds)
            ? `${offsetSeconds >= 0 ? '+' : ''}${offsetSeconds.toFixed(2)} s`
            : 'Invalid timestamp',
          inSync,
          retained,
        });
        if (sender !== '') this.resolveWatchSender(sender, this.watch);
        if (this.watch.messages.length > 500) this.watch.messages.pop();
      } catch (err) {
        this.watch.error = `Invalid MQTT JSON payload: ${err.message}`;
      }
    });
    source.addEventListener('error', (event) => {
      if (event.data) {
        const error = JSON.parse(event.data);
        this.watch.status = 'error';
        this.watch.statusText = 'Disconnected';
        this.watch.error = error.message;
        source.close();
        this.watchSource = null;
      } else if (this.watch.status !== 'error') {
        this.watch.status = 'connecting';
        this.watch.statusText = 'Reconnecting';
      }
    });
  },

  async resolveWatchSender(sender, watch) {
    const senderId = String(sender);
    if (Object.prototype.hasOwnProperty.call(watch.senderLookups, senderId)) return;
    watch.senderLookups[senderId] = true;
    try {
      const params = new URLSearchParams({ id: senderId });
      const { name } = await api(`/api/watch/sender-name?${params}`);
      const senderName = name || '';
      watch.senderNames[senderId] = senderName;
      if (senderName) {
        watch.messages.forEach((message) => {
          if (String(message.sender) === senderId) message.senderName = senderName;
        });
      }
    } catch (err) {
      if (this.watch === watch) {
        this.watch.error = `Failed to resolve MQTT sender ${senderId}: ${err.message}`;
      }
    }
  },

  closeWatch() {
    const wasOpen = this.watch?.show;
    if (this.watchSource) this.watchSource.close();
    this.watchSource = null;
    if (this.watch) this.watch.show = false;
    if (wasOpen) this.restoreDialogFocus();
  },

  async copyWatchTopic() {
    this.watch.error = null;
    this.watch.notice = null;
    try {
      const topic = this.watch.topic;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(topic);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = topic;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        try {
          textarea.select();
          if (!document.execCommand('copy')) {
            throw new Error('Clipboard access is unavailable in this browser.');
          }
        } finally {
          textarea.remove();
        }
      }
      this.watch.notice = 'MQTT path copied to clipboard.';
    } catch (err) {
      this.watch.error = `Failed to copy MQTT path: ${err.message}`;
    }
  },

  async clearRetained() {
    this.watch.clearing = true;
    this.watch.error = null;
    this.watch.notice = null;
    try {
      await api('/api/watch/clear-retained', {
        method: 'POST',
        body: {
          table: this.watch.table,
          value_group_id: this.watch.value_group_id,
          id: this.watch.id,
        },
      });
      this.watch.notice = 'Retained message cleared.';
      this.watch.messages = this.watch.messages.map((message) => ({ ...message, retained: false }));
    } catch (err) {
      this.watch.error = err.message;
    } finally {
      this.watch.clearing = false;
    }
  },

  async sendActorCommand() {
    this.watch.sending = true;
    this.watch.error = null;
    this.watch.notice = null;
    try {
      const body = {
        table: this.watch.table,
        value_group_id: this.watch.value_group_id,
        id: this.watch.id,
        command: this.watch.command,
      };
      if (this.watch.command === '9') {
        try {
          body.value = JSON.parse(this.watch.commandValue);
        } catch {
          body.value = this.watch.commandValue;
        }
      }
      await api('/api/watch/send-command', {
        method: 'POST',
        body,
      });
      const commandName = ACTOR_COMMANDS[this.watch.command];
      this.watch.notice = `${commandName} sent.`;
    } catch (err) {
      this.watch.error = err.message;
    } finally {
      this.watch.sending = false;
    }
  },

};
