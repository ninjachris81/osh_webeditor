/* global Vue */
'use strict';

import {
  ACTOR_COMMANDS,
  NATIVE_FUNCTION_TYPES,
  PROCESSOR_TASK_TRIGGER_TYPES,
  PROCESSOR_TASK_TYPES,
  VALUE_TYPES,
} from './js/constants.js';
import { methods as uiMethods } from './js/ui.js';
import { methods as tableBrowserMethods } from './js/table-browser.js';
import { methods as rowEditorMethods } from './js/row-editor.js';
import { methods as overviewMethods } from './js/overviews.js';
import { methods as watchMethods } from './js/watch.js';
import { methods as audioSetupMethods } from './js/audio-setup.js';
import { methods as mqttInspectorMethods } from './js/mqtt-inspector.js';
import { methods as statusMethods } from './js/status.js';

const { createApp } = Vue;

createApp({
  data() {
    return {
      mainTables: [],
      otherTables: [],
      missingMain: [],
      mobileNavOpen: false,
      navTableSearch: '',
      currentTable: null,
      currentView: 'system-overview',
      snapinView: null,
      theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
      systemOverview: { areas: [], loading: false, error: null, expandedAreas: {}, expandedRooms: {} },
      objectOverview: { groups: [], loading: false, error: null, expandedGroups: {}, searchTerm: '' },
      systemOverviewValueSource: null,
      schema: null,
      rows: [],
      processorVariableIds: [],
      total: 0,
      limit: 50,
      offset: 0,
      orderBy: null,
      dir: 'asc',
      searchInput: '',
      search: '',
      filters: {},
      hiddenColumns: [],
      filterOptions: {},
      lookupOptions: {},
      loading: false,
      error: null,
      watch: { show: false, topic: '', status: 'connecting', statusText: 'Connecting', error: null, messages: [] },
      watchSource: null,
      statusOverview: { devices: [], loading: false, connection: 'connecting', connectionText: 'Connecting', error: null, onlineTimeoutSeconds: 60, searchTerm: '', showDatabaseFields: false },
      statusSource: null,
      statusTimer: null,
      statusNow: Date.now(),
      warningLog: { messages: [], connection: 'connecting', connectionText: 'Connecting', error: null },
      warningSource: null,
      audioSetup: { actors: [], loading: false, creating: false, error: null },
      audioValueCreation: {
        fieldName: null,
        id: '',
        valueGroupId: '',
        groupOptions: [],
        saving: false,
        error: null,
      },
      mqttInspector: {
        topics: {},
        search: '',
        connection: 'connecting',
        connectionText: 'Connecting',
        error: null,
        now: Date.now(),
      },
      mqttInspectorSource: null,
      mqttInspectorTimer: null,
      editor: {
        show: false,
        mode: 'create',
        duplicate: false,
        fields: [],
        pk: {},
        saving: false,
        error: null,
        roomAssignments: {
          enabled: false,
          loading: false,
          rooms: [],
          assignedRoomIds: [],
          selectedRoomId: '',
          adding: false,
          removingRoomIds: [],
          error: null,
        },
      },
    };
  },

  created() {
    const route = window.location.pathname;
    if (route === '/statusOverview') {
      this.snapinView = 'status-overview';
      this.showStatusOverview();
    } else if (route === '/systemOverview') {
      this.snapinView = 'system-overview';
      this.showSystemOverview();
    } else {
      this.loadTables();
    }
  },

  beforeUnmount() {
    this.closeWatch();
    this.closeMqttInspector();
    this.closeStatusOverview();
    this.closeWarningLog();
    this.closeSystemOverviewValues();
  },

  computed: {
    // Editor fields to show: base fields always; subtype fields only when the
    // actor's class_type matches (ShutterActor -> shutter fields, etc.).
    visibleEditorFields() {
      return this.editor.fields.filter((f) => this.isFieldVisible(f));
    },
    editorIdentity() {
      if (this.editor.mode !== 'edit' || !this.schema) return '';
      return this.schema.primaryKey
        .map((column) => `${column}=${this.editor.pk[column]}`)
        .join(', ');
    },
    valueTypeOptions() {
      return Object.entries(VALUE_TYPES).map(([value, label]) => ({ value, label }));
    },
    nativeFunctionTypeOptions() {
      return NATIVE_FUNCTION_TYPES;
    },
    processorTaskTriggerTypeOptions() {
      return PROCESSOR_TASK_TRIGGER_TYPES;
    },
    processorTaskTypeOptions() {
      return PROCESSOR_TASK_TYPES;
    },
    filteredMainTables() {
      const query = this.navTableSearch.trim().toLocaleLowerCase();
      return this.mainTables.filter((table) => table.name.toLocaleLowerCase().includes(query));
    },
    filteredOtherTables() {
      const query = this.navTableSearch.trim().toLocaleLowerCase();
      return this.otherTables.filter((table) => table.name.toLocaleLowerCase().includes(query));
    },
    visibleTableColumns() {
      if (!this.schema) return [];
      return this.schema.columns.filter((column) => (
        column.isPrimaryKey || !this.hiddenColumns.includes(column.name)
      ));
    },
    actorCommandOptions() {
      return Object.entries(ACTOR_COMMANDS).map(([value, label]) => ({ value, label }));
    },
    statusDeviceColumns() {
      const device = this.statusOverview.devices[0];
      return device
        ? Object.keys(device.details).filter((column) => (
          !(column === 'serviceId' && 'service_id' in device.details) &&
          column !== 'name' && column !== 'device_name'
        ))
        : ['id', 'service_id'];
    },
    onlineDeviceCount() {
      return this.filteredStatusDevices.filter((device) => this.isDeviceOnline(device)).length;
    },
    filteredStatusDevices() {
      const query = this.statusOverview.searchTerm.trim().toLocaleLowerCase();
      return this.statusOverview.devices.filter((device) => (
        !query ||
        [device.id, device.serviceId, device.details.name, device.displayName, device.deviceName]
          .some((value) => String(value ?? '').toLocaleLowerCase().includes(query))
      )).sort((a, b) => this.deviceStatusPriority(a) - this.deviceStatusPriority(b));
    },
    mandatoryDevices() {
      return this.statusOverview.devices.filter((device) => (
        device.details.mandatory === true || device.details.is_mandatory === true
      ));
    },
    overallStateHealthy() {
      return this.mandatoryDevices.every((device) => (
        this.isDeviceOnline(device) && device.health === true
      ));
    },
    filteredObjectGroups() {
      const query = this.objectOverview.searchTerm.trim().toLocaleLowerCase();
      if (!query) return this.objectOverview.groups;
      return this.objectOverview.groups.filter((group) => (
        String(group.id).toLocaleLowerCase().includes(query) ||
        String(group.comment ?? '').toLocaleLowerCase().includes(query) ||
        group.actors.concat(group.values).some((item) => this.objectItemMatches(item, query))
      ));
    },
    matchingObjectCount() {
      return this.filteredObjectGroups.reduce((count, group) => (
        count + this.objectItems(group, 'actors').length + this.objectItems(group, 'values').length
      ), 0);
    },
    processorVariableMatcher() {
      const ids = [...this.processorVariableIds]
        .sort((a, b) => b.length - a.length)
        .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return ids.length
        ? new RegExp(`\\$(?:${ids.join('|')})(?![A-Za-z0-9_])`, 'g')
        : null;
    },
    mqttInspectorTopicRates() {
      const cutoff = this.mqttInspector.now - 60000;
      return Object.entries(this.mqttInspector.topics)
        .map(([topic, buckets]) => {
          const recentBuckets = buckets.filter((bucket) => bucket.timestamp >= cutoff);
          const senders = [...new Set(recentBuckets.flatMap((bucket) => bucket.senders))]
            .map((senderId) => {
              const name = this.mqttInspector.senderNames[senderId];
              return name ? `${name} (${senderId})` : senderId;
            })
            .sort();
          return {
            topic,
            senders,
            messagesPerMinute: recentBuckets.reduce((total, bucket) => total + bucket.count, 0),
          };
        })
        .filter((entry) => entry.messagesPerMinute > 0)
        .sort((a, b) => (
          b.messagesPerMinute - a.messagesPerMinute || a.topic.localeCompare(b.topic)
        ));
    },
    mqttInspectorFilteredTopicRates() {
      const query = this.mqttInspector.search.trim().toLocaleLowerCase();
      if (!query) return this.mqttInspectorTopicRates;
      return this.mqttInspectorTopicRates.filter((entry) => (
        entry.topic.toLocaleLowerCase().includes(query) ||
        entry.senders.some((sender) => sender.toLocaleLowerCase().includes(query))
      ));
    },
  },

  methods: {
    ...uiMethods,
    ...tableBrowserMethods,
    ...rowEditorMethods,
    ...overviewMethods,
    ...watchMethods,
    ...audioSetupMethods,
    ...mqttInspectorMethods,
    ...statusMethods,
  },
}).mount('#app');
