/* global Vue */
'use strict';

const { createApp, markRaw, nextTick } = Vue;

let dialogReturnFocus = null;

const ACTOR_COMMANDS = {
  1: 'ACTOR_ON', 2: 'ACTOR_OFF', 3: 'ACTOR_UP', 4: 'ACTOR_DOWN',
  5: 'ACTOR_START', 6: 'ACTOR_STOP', 7: 'ACTOR_PAUSE', 8: 'ACTOR_TOGGLE',
  9: 'ACTOR_SET_VALUE', 10: 'ACTOR_TRIGGER_SCRIPT', 20: 'ACTOR_NEXT',
  21: 'ACTOR_PREVIOUS', 40: 'ACTOR_SHUTTER_HALF_CLOSE',
  41: 'ACTOR_SHUTTER_HALF_OPEN', 42: 'ACTOR_SHUTTER_FULL_OPEN',
  43: 'ACTOR_SHUTTER_TURN_OPEN', 44: 'ACTOR_SHUTTER_TURN_CLOSE',
  46: 'ACTOR_SHUTTER_MANUAL_UP', 47: 'ACTOR_SHUTTER_MANUAL_DOWN',
};

const VALUE_TYPES = {
  1: 'VALUE_TYPE_BRIGHTNESS',
  2: 'VALUE_TYPE_TEMP',
  3: 'VALUE_TYPE_HUMIDITY',
  4: 'VALUE_TYPE_MOTION',
  5: 'VALUE_TYPE_WATER_FLOW',
  6: 'VALUE_TYPE_WATER_LEVEL',
  7: 'VALUE_TYPE_TIMESTAMP',
  8: 'VALUE_TYPE_ENERGY_CONS',
  9: 'VALUE_TYPE_ENERGY_CONS_TIME',
  10: 'VALUE_TYPE_SWITCH',

  30: 'VALUE_TYPE_SHUTTER_CLOSE_STATE',
  31: 'VALUE_TYPE_SHUTTER_TILT_STATE',
  32: 'VALUE_TYPE_SHUTTER_MODE',
  33: 'VALUE_TYPE_SHUTTER_TILT_MODE',
  34: 'VALUE_TYPE_SHUTTER_DOWN_TIME',
  35: 'VALUE_TYPE_SHUTTER_UP_TIME',

  40: 'VALUE_TYPE_MOTION_RADAR',
  41: 'VALUE_TYPE_MOTION_PIR',
  42: 'VALUE_TYPE_REED_CONTACT',

  50: 'VALUE_TYPE_RELAY_LIGHT',
  51: 'VALUE_TYPE_RELAY_SHUTTER',
  52: 'VALUE_TYPE_RELAY_TEMP_VALVE',
  53: 'VALUE_TYPE_RELAY_DOOR_OPEN',
  59: 'VALUE_TYPE_RELAY_GENERIC',

  60: 'VALUE_TYPE_AUDIO',
  61: 'VALUE_TYPE_AUDIO_VOLUME',
  62: 'VALUE_TYPE_ALARM_SOUND',
  63: 'VALUE_TYPE_SOUND_URL',
  64: 'VALUE_TYPE_SOUND_CURRENT_TITLE',

  70: 'VALUE_TYPE_DOOR',

  80: 'VALUE_TYPE_HEAT_PUMP_DATA',

  90: 'VALUE_TYPE_VIRTUAL_ACTOR',
  91: 'VALUE_TYPE_TIMER',
  
  100: 'VALUE_TYPE_STATIC_TEMP',
};

const NATIVE_FUNCTION_TYPES = [
  { value: 0, label: 'NFT_INVALID' },
  { value: 100, label: 'NFT_INIT_SWITCH_LOGIC' },
  { value: 101, label: 'NFT_INIT_SWITCH_LOGIC2' },
  { value: 102, label: 'NFT_APPLY_SWITCH_TIMEOUT_LOGIC' },
  { value: 105, label: 'NFT_INIT_SWITCH_PRESENCE_LOGIC' },
  { value: 106, label: 'NFT_APPLY_SWITCH_PRESENCE_LOGIC' },
  { value: 110, label: 'NFT_INIT_PRESENCE_LOGIC' },
  { value: 111, label: 'NFT_APPLY_PRESENCE_LOGIC' },
  { value: 120, label: 'NFT_APPLY_SHUTTER_LOGIC' },
  { value: 1120, label: 'NFT_APPLY_SHUTTER_LOGIC_ADV' },
  { value: 130, label: 'NFT_INIT_DOOR_RING_LOGIC' },
  { value: 131, label: 'NFT_APPLY_DOOR_RING_TIMEOUT_LOGIC' },
  { value: 140, label: 'NFT_INIT_PLAY_SOUND_ON_VALUE' },
  { value: 141, label: 'NFT_INIT_PLAY_SOUND_ON_VALUE_2' },
  { value: 142, label: 'NFT_INIT_PLAY_SOUND_ON_CMD' },
  { value: 10, label: 'NFT_INIT_CONNECT_VALUES' },
  { value: 11, label: 'NFT_INIT_TRIGGER_CMD_ON_VALUE' },
  { value: 12, label: 'NFT_INIT_FOLLOW_ACTOR' },
  { value: 13, label: 'NFT_START_TIMER' },
  { value: 14, label: 'NFT_STOP_TIMER' },
  { value: 15, label: 'NFT_INIT_MAP_CMD' },
  { value: 16, label: 'NFT_INIT_TURN_ON_WHILE_TIMER_ACTIVE' },
];

const PROCESSOR_TASK_TRIGGER_TYPES = [
  { value: 0, label: 'PTTT_INTERVAL' },
  { value: 1, label: 'PTTT_ONLY_ONCE' },
  { value: 2, label: 'PTTT_TRIGGER' },
];

const PROCESSOR_TASK_TYPES = [
  { value: 0, label: 'PTT_JS' },
  { value: 1, label: 'PTT_NATIVE' },
];

const NUMERIC_TYPES = [
  'smallint', 'integer', 'bigint', 'numeric', 'decimal',
  'real', 'double precision', 'serial', 'bigserial',
];

const PROCESSOR_TASK_PARAMETER_COLUMNS = new Set(
  Array.from({ length: 17 }, (_, index) => `param_${index}`)
);

async function api(path, options = {}) {
  const opts = {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  };
  if (opts.body && typeof opts.body !== 'string') {
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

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
      audioSetup: { actors: [], loading: false, creating: false, error: null, activeTab: 'playback-actors' },
      audioValueCreation: {
        fieldName: null,
        id: '',
        valueGroupId: '',
        groupOptions: [],
        saving: false,
        error: null,
      },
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
    this.loadTables();
  },

  beforeUnmount() {
    this.closeWatch();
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
  },

  methods: {
    closeMobileNav() {
      const wasOpen = this.mobileNavOpen;
      this.mobileNavOpen = false;
      if (wasOpen) nextTick(() => this.$refs.mobileNavToggle?.focus());
    },

    setSystemAreasExpanded(expanded) {
      this.systemOverview.expandedAreas = Object.fromEntries(
        this.systemOverview.areas.map((area) => [String(area.id), expanded])
      );
      this.systemOverview.expandedRooms = expanded
        ? Object.fromEntries(this.systemOverview.areas.flatMap((area) => (
          area.rooms.map((room) => [`${area.id}:${room.id}`, true])
        )))
        : {};
    },

    expandObjectGroups(expanded) {
      this.objectOverview.expandedGroups = Object.fromEntries(
        this.objectOverview.groups.map((group) => [String(group.id), expanded])
      );
    },

    objectGroupMatches(group, query) {
      return String(group.id).toLocaleLowerCase().includes(query) ||
        String(group.comment ?? '').toLocaleLowerCase().includes(query);
    },

    objectItemMatches(item, query) {
      return this.formatMindmapId(item).toLocaleLowerCase().includes(query) ||
        Object.values(item).some((value) => (
          String(value ?? '').toLocaleLowerCase().includes(query)
        ));
    },

    objectItems(group, type) {
      const query = this.objectOverview.searchTerm.trim().toLocaleLowerCase();
      if (!query || this.objectGroupMatches(group, query)) return group[type];
      return group[type].filter((item) => this.objectItemMatches(item, query));
    },

    isObjectGroupExpanded(group) {
      return !!this.objectOverview.searchTerm.trim() || !!this.objectOverview.expandedGroups[group.id];
    },

    setTableColumnVisible(name, visible) {
      const column = this.schema?.columns.find((item) => item.name === name);
      if (!column || column.isPrimaryKey) return;
      this.hiddenColumns = visible
        ? this.hiddenColumns.filter((hidden) => hidden !== name)
        : [...new Set([...this.hiddenColumns, name])];
    },

    focusDialog(refName, returnFocus = document.activeElement) {
      dialogReturnFocus = returnFocus;
      nextTick(() => {
        const dialog = this.$refs[refName];
        if (!dialog) return;
        const firstFocusable = dialog.querySelector(
          'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]):not(.modal-close)'
        );
        (firstFocusable || dialog).focus();
      });
    },

    trapDialogFocus(event) {
      if (event.key !== 'Tab') return;
      const dialog = event.currentTarget;
      const focusable = [...dialog.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )].filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },

    restoreDialogFocus() {
      const target = dialogReturnFocus;
      dialogReturnFocus = null;
      nextTick(() => {
        if (target?.isConnected) target.focus();
      });
    },

    isNumeric(t) {
      return NUMERIC_TYPES.includes(t);
    },

    editorFieldId(field) {
      return `editor-field-${encodeURIComponent(field.name)}`;
    },

    rowIdentity(row) {
      const primaryKey = this.schema?.primaryKey || [];
      return primaryKey.length
        ? primaryKey.map((column) => `${column}=${row[column]}`).join(', ')
        : `row ${this.rows.indexOf(row) + 1}`;
    },

    editorClassType() {
      const f = this.editor.fields.find((x) => x.name === 'class_type');
      return f ? String(f.value).trim() : '';
    },

    isFieldVisible(field) {
      return !field.classType || field.classType === this.editorClassType();
    },

    isPkLocked(field) {
      // Primary key values are used to identify the row, so they are read-only
      // while editing - unless the column is explicitly marked editablePk
      // (e.g. value_group_id), in which case saving re-keys the row.
      return this.editor.mode === 'edit' && field.isPrimaryKey && !field.editablePk;
    },

    async loadTables() {
      try {
        const data = await api('/api/tables');
        this.mainTables = data.tables.filter((t) => t.main);
        this.otherTables = data.tables.filter((t) => !t.main);
        this.missingMain = data.missingMain || [];
        if (!this.currentTable) {
          this.showSystemOverview();
        }
      } catch (err) {
        this.error = `Failed to load table list: ${err.message}`;
      }
    },

    async selectTable(name) {
      this.closeMobileNav();
      this.closeSystemOverviewValues();
      this.closeStatusOverview();
      this.closeWarningLog();
      this.currentView = 'table';
      this.currentTable = name;
      this.schema = null;
      this.rows = [];
      this.processorVariableIds = [];
      this.total = 0;
      this.offset = 0;
      this.search = '';
      this.searchInput = '';
      this.filters = {};
      this.hiddenColumns = [];
      this.filterOptions = {};
      this.lookupOptions = {};
      this.dir = 'asc';
      try {
        this.schema = await api(`/api/tables/${encodeURIComponent(name)}/schema`);
        this.orderBy = this.schema.primaryKey[0] || this.schema.columns[0].name;
        this.loadFilterOptions();
        if (name === 'dm_processor_tasks') {
          try {
            await this.loadProcessorVariableIds();
          } catch (err) {
            this.error = `Failed to load processor variable IDs: ${err.message}`;
          }
        }
        await this.loadRows();
      } catch (err) {
        this.error = `Failed to load ${name}: ${err.message}`;
      }
    },

    async loadProcessorVariableIds() {
      const ids = [];
      let offset = 0;
      let total = 0;
      do {
        const params = new URLSearchParams({
          limit: '500',
          offset: String(offset),
          order: 'id',
        });
        const data = await api(
          `/api/tables/dm_processor_variables/rows?${params}`
        );
        ids.push(...data.rows
          .map((row) => row.id)
          .filter((id) => id !== null && id !== undefined && String(id) !== '')
          .map(String));
        total = data.total;
        if (offset < total && data.rows.length === 0) {
          throw new Error('No rows returned while loading processor variable IDs.');
        }
        offset += data.rows.length;
      } while (offset < total);

      if (this.currentTable === 'dm_processor_tasks') {
        this.processorVariableIds = ids;
      }
    },

    async showSystemOverview() {
      this.closeMobileNav();
      this.closeSystemOverviewValues();
      this.closeStatusOverview();
      this.closeWarningLog();
      this.closeWatch();
      this.currentView = 'system-overview';
      this.currentTable = null;
      this.systemOverview = {
        areas: [],
        loading: true,
        error: null,
        expandedAreas: {},
        expandedRooms: {},
      };
      try {
        const data = await api('/api/system-overview');
        this.systemOverview.areas = data.areas;
        this.systemOverview.expandedAreas = Object.fromEntries(
          data.areas.map((area) => [String(area.id), false])
        );
        const source = markRaw(new EventSource('/api/system-overview/values-events'));
        this.systemOverviewValueSource = source;
        source.addEventListener('value', (event) => {
          const update = JSON.parse(event.data);
          for (const area of this.systemOverview.areas) {
            for (const room of area.rooms) {
              for (const item of room.actors.concat(room.values)) {
                if (String(item.value_group_id) === String(update.value_group_id) && String(item.id) === String(update.id)) {
                  item.latestValue = update.value;
                  item.valueRevision = (item.valueRevision || 0) + 1;
                }
              }
            }
          }
          for (const group of this.objectOverview.groups) {
            for (const item of group.actors.concat(group.values)) {
              if (String(item.value_group_id) === String(update.value_group_id) && String(item.id) === String(update.id)) {
                item.latestValue = update.value;
                item.valueRevision = (item.valueRevision || 0) + 1;
              }
            }
          }
        });
        source.addEventListener('error', (event) => {
          if (event.data) {
            const error = JSON.parse(event.data);
            this.systemOverview.error = `MQTT value stream failed: ${error.message}`;
            source.close();
            this.systemOverviewValueSource = null;
          }
        });
      } catch (err) {
        this.systemOverview.error = `Failed to load system hierarchy: ${err.message}`;
      } finally {
        this.systemOverview.loading = false;
      }
    },

    closeSystemOverviewValues() {
      if (this.systemOverviewValueSource) this.systemOverviewValueSource.close();
      this.systemOverviewValueSource = null;
    },

    async showObjectOverview() {
      this.closeMobileNav();
      this.closeSystemOverviewValues();
      this.closeStatusOverview();
      this.closeWarningLog();
      this.closeWatch();
      this.currentView = 'object-overview';
      this.currentTable = null;
      this.objectOverview = {
        groups: [],
        loading: true,
        error: null,
        expandedGroups: {},
        searchTerm: '',
      };
      try {
        const data = await api('/api/object-overview');
        this.objectOverview.groups = data.groups;
        this.objectOverview.expandedGroups = Object.fromEntries(
          data.groups.map((group) => [String(group.id), false])
        );
        const source = markRaw(new EventSource('/api/system-overview/values-events'));
        this.systemOverviewValueSource = source;
        source.addEventListener('value', (event) => {
          const update = JSON.parse(event.data);
          for (const group of this.objectOverview.groups) {
            for (const item of group.actors.concat(group.values)) {
              if (String(item.value_group_id) === String(update.value_group_id) && String(item.id) === String(update.id)) {
                item.latestValue = update.value;
                item.valueRevision = (item.valueRevision || 0) + 1;
              }
            }
          }
        });
        source.addEventListener('error', (event) => {
          if (event.data) {
            const error = JSON.parse(event.data);
            this.objectOverview.error = `MQTT value stream failed: ${error.message}`;
            source.close();
            this.systemOverviewValueSource = null;
          }
        });
      } catch (err) {
        this.objectOverview.error = `Failed to load object hierarchy: ${err.message}`;
      } finally {
        this.objectOverview.loading = false;
      }
    },

    toggleObjectGroup(groupId) {
      const key = String(groupId);
      this.objectOverview.expandedGroups[key] = !this.objectOverview.expandedGroups[key];
    },

    toggleSystemArea(areaId) {
      const key = String(areaId);
      this.systemOverview.expandedAreas[key] = !this.systemOverview.expandedAreas[key];
    },

    toggleSystemRoom(areaId, roomId) {
      const key = `${areaId}:${roomId}`;
      this.systemOverview.expandedRooms[key] = !this.systemOverview.expandedRooms[key];
    },

    formatMindmapId(item) {
      const groupId = item.value_group_id;
      return groupId === null || groupId === undefined || groupId === ''
        ? String(item.id)
        : `${groupId}.${item.id}`;
    },

    async openMindmapItem(item, tableName) {
      await this.selectTable(tableName);
      if (!this.schema) return;
      const pk = {};
      for (const column of this.schema.primaryKey) {
        if (!Object.prototype.hasOwnProperty.call(item, column)) {
          this.error = `Cannot open ${tableName}: missing key column ${column}.`;
          return;
        }
        pk[column] = item[column];
      }
      try {
        const params = new URLSearchParams({ pk: JSON.stringify(pk) });
        const data = await api(`/api/tables/${encodeURIComponent(tableName)}/row?${params}`);
        this.openEdit(data.row);
      } catch (err) {
        this.error = `Failed to open ${tableName} row: ${err.message}`;
      }
    },

    async loadFilterOptions() {
      if (!this.schema) return;
      for (const col of this.schema.columns) {
        if (col.quickfilter) {
          try {
            const data = await api(
              `/api/tables/${encodeURIComponent(this.currentTable)}/column-values/${encodeURIComponent(col.name)}`
            );
            this.filterOptions[col.name] = data.values;
          } catch (err) {
            // Non-fatal: the dropdown just stays empty.
          }
        }
        if (col.lookup) {
          try {
            const data = await api(
              `/api/tables/${encodeURIComponent(this.currentTable)}/lookup/${encodeURIComponent(col.name)}`
            );
            this.lookupOptions[col.name] = data.options;
          } catch (err) {
            // Non-fatal: the editor falls back to a plain text input.
          }
        }
      }
    },

    hasFilter(colName) {
      return Object.prototype.hasOwnProperty.call(this.filters, colName);
    },

    filterValue(colName) {
      return this.hasFilter(colName) ? this.filters[colName] : '';
    },

    setFilter(colName, rawValue) {
      const filters = { ...this.filters };
      if (rawValue === '' || rawValue === undefined) {
        delete filters[colName];
      } else {
        filters[colName] = rawValue;
      }
      this.filters = filters;
      this.offset = 0;
      this.loadRows();
    },

    async loadRows() {
      if (!this.currentTable) return;
      this.loading = true;
      try {
        const params = new URLSearchParams({ limit: this.limit, offset: this.offset });
        if (this.orderBy) {
          params.set('order', this.orderBy);
          params.set('dir', this.dir);
        }
        if (this.search) params.set('q', this.search);
        for (const [col, val] of Object.entries(this.filters)) {
          params.set(`f_${col}`, val);
        }
        const data = await api(`/api/tables/${encodeURIComponent(this.currentTable)}/rows?${params}`);
        this.rows = data.rows;
        this.total = data.total;
      } catch (err) {
        this.error = `Failed to load rows: ${err.message}`;
      } finally {
        this.loading = false;
      }
    },

    applySearch() {
      this.search = this.searchInput.trim();
      this.offset = 0;
      this.loadRows();
    },

    sortBy(col) {
      if (this.orderBy === col) {
        this.dir = this.dir === 'asc' ? 'desc' : 'asc';
      } else {
        this.orderBy = col;
        this.dir = 'asc';
      }
      this.offset = 0;
      this.loadRows();
    },

    prevPage() {
      this.offset = Math.max(0, this.offset - this.limit);
      this.loadRows();
    },

    nextPage() {
      this.offset += this.limit;
      this.loadRows();
    },

    changePageSize() {
      this.offset = 0;
      this.loadRows();
    },

    toInputValue(value) {
      if (value === null || value === undefined) return '';
      if (typeof value === 'object') return JSON.stringify(value);
      return String(value);
    },

    buildFields(row) {
      return this.schema.columns.map((c) => ({
        name: c.name,
        type: c.type,
        nullable: c.nullable,
        isPrimaryKey: c.isPrimaryKey,
        editablePk: !!c.editablePk,
        lookup: c.lookup || null,
        // Joined columns come from subtype tables (e.g. dm_actors_shutter) and
        // are editable only when the actor's class_type matches the subtype.
        classType: c.classType || null,
        source: c.source || null,
        hasDefault: c.default !== null && c.default !== undefined,
        default: c.default,
        value: row ? this.toInputValue(row[c.name]) : '',
        isNull: row ? row[c.name] === null : false,
      }));
    },

    lookupOptionsFor(field) {
      return this.lookupOptions[field.name] || [];
    },

    // True when the current value is not part of the lookup options, so it is
    // shown explicitly instead of being silently hidden by the combobox.
    lookupValueMissing(field) {
      return (
        field.value !== '' &&
        !this.lookupOptionsFor(field).some((o) => String(o.value) === String(field.value))
      );
    },

    valueTypeMissing(field) {
      return field.value !== '' && !this.valueTypeOptions.some((option) => option.value === field.value);
    },

    nativeFunctionTypeMissing(field) {
      return field.value !== '' && !this.nativeFunctionTypeOptions.some(
        (option) => String(option.value) === String(field.value)
      );
    },

    processorTaskTriggerTypeMissing(field) {
      return field.value !== '' && !this.processorTaskTriggerTypeOptions.some(
        (option) => String(option.value) === String(field.value)
      );
    },

    processorTaskTypeMissing(field) {
      return field.value !== '' && !this.processorTaskTypeOptions.some(
        (option) => String(option.value) === String(field.value)
      );
    },

    openCreate() {
      this.editor = {
        show: true,
        mode: 'create',
        duplicate: false,
        fields: this.buildFields(null),
        pk: {},
        saving: false,
        error: null,
      };
      this.focusDialog('editorDialog');
    },

    openEdit(row, returnFocus = document.activeElement) {
      const pk = {};
      for (const k of this.schema.primaryKey) pk[k] = row[k];
      this.editor = {
        show: true,
        mode: 'edit',
        duplicate: false,
        fields: this.buildFields(row),
        pk,
        saving: false,
        error: null,
        roomAssignments: {
          enabled: ['dm_actors', 'dm_values'].includes(this.currentTable),
          loading: false,
          rooms: [],
          assignedRoomIds: [],
          selectedRoomId: '',
          adding: false,
          removingRoomIds: [],
          error: null,
        },
      };
      this.focusDialog('editorDialog', returnFocus);
      if (this.editor.roomAssignments.enabled) this.loadRoomAssignments();
    },

    async loadRoomAssignments() {
      const roomAssignments = this.editor.roomAssignments;
      roomAssignments.loading = true;
      roomAssignments.error = null;
      try {
        const params = new URLSearchParams({
          id: this.editor.pk.id,
          value_group_id: this.editor.pk.value_group_id,
        });
        const data = await api(
          `/api/tables/${encodeURIComponent(this.currentTable)}/room-assignments?${params}`
        );
        roomAssignments.rooms = data.rooms;
        roomAssignments.assignedRoomIds = data.assignedRoomIds.map(String);
      } catch (err) {
        roomAssignments.error = `Failed to load assigned rooms: ${err.message}`;
      } finally {
        roomAssignments.loading = false;
      }
    },

    isRoomAssigned(roomId) {
      return this.editor.roomAssignments.assignedRoomIds.includes(String(roomId));
    },

    async addRoomAssignment() {
      const roomAssignments = this.editor.roomAssignments;
      if (!roomAssignments.selectedRoomId || roomAssignments.adding) return;
      roomAssignments.adding = true;
      roomAssignments.error = null;
      try {
        await api(`/api/tables/${encodeURIComponent(this.currentTable)}/room-assignments`, {
          method: 'POST',
          body: {
            id: this.editor.pk.id,
            value_group_id: this.editor.pk.value_group_id,
            room_id: roomAssignments.selectedRoomId,
          },
        });
        roomAssignments.selectedRoomId = '';
        await this.loadRoomAssignments();
      } catch (err) {
        roomAssignments.error = `Failed to assign room: ${err.message}`;
      } finally {
        roomAssignments.adding = false;
      }
    },

    async removeRoomAssignment(roomId) {
      const roomAssignments = this.editor.roomAssignments;
      const key = String(roomId);
      if (roomAssignments.removingRoomIds.includes(key)) return;
      roomAssignments.removingRoomIds.push(key);
      roomAssignments.error = null;
      try {
        await api(`/api/tables/${encodeURIComponent(this.currentTable)}/room-assignments`, {
          method: 'DELETE',
          body: {
            id: this.editor.pk.id,
            value_group_id: this.editor.pk.value_group_id,
            room_id: roomId,
          },
        });
        await this.loadRoomAssignments();
      } catch (err) {
        roomAssignments.error = `Failed to remove room assignment: ${err.message}`;
      } finally {
        roomAssignments.removingRoomIds = roomAssignments.removingRoomIds.filter((id) => id !== key);
      }
    },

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

    showAudioSetup() {
      this.closeMobileNav();
      this.closeSystemOverviewValues();
      this.closeStatusOverview();
      this.closeWarningLog();
      this.closeWatch();
      this.currentView = 'audio-setup';
      this.currentTable = null;
      this.audioSetup = { actors: [], loading: false, creating: false, error: null, activeTab: 'playback-actors' };
      this.loadAudioPlaybackActors();
    },

    async loadAudioPlaybackActors() {
      this.audioSetup.loading = true;
      this.audioSetup.error = null;
      try {
        const data = await api('/api/audio-setup/playback-actors');
        this.audioSetup.actors = data.actors;
      } catch (err) {
        this.audioSetup.error = `Failed to load playback actors: ${err.message}`;
      } finally {
        this.audioSetup.loading = false;
      }
    },

    async openAudioActorEdit(actor) {
      const returnFocus = document.activeElement;
      try {
        const schema = await api('/api/tables/dm_actors/schema');
        this.schema = schema;
        this.currentTable = 'dm_actors';
        const fields = this.buildFields(actor);
        await this.prepareAudioReferenceFields(fields, actor);
        const pk = {};
        for (const key of schema.primaryKey) pk[key] = actor[key];
        this.editor = {
          show: true,
          mode: 'edit',
          duplicate: false,
          fields,
          pk,
          saving: false,
          error: null,
          returnToAudioSetup: true,
          roomAssignments: { enabled: false },
        };
        this.focusDialog('editorDialog', returnFocus);
      } catch (err) {
        this.audioSetup.error = `Failed to open playback actor: ${err.message}`;
      }
    },

    async openAudioActorCreate() {
      if (this.audioSetup.creating) return;
      const returnFocus = document.activeElement;
      this.audioSetup.creating = true;
      this.audioSetup.error = null;
      try {
        const schema = await api('/api/tables/dm_actors/schema');
        this.schema = schema;
        this.currentTable = 'dm_actors';
        const fields = this.buildFields(null);
        const initialValues = {
          class_type: 'AudioPlaybackActor',
          value_type: '60',
          value_timeout: '0',
        };
        for (const field of fields) {
          if (Object.prototype.hasOwnProperty.call(initialValues, field.name)) {
            field.value = initialValues[field.name];
          }
          if (field.name === 'class_type') field.audioActorTypeLocked = true;
        }
        await this.prepareAudioReferenceFields(fields, null);
        this.editor = {
          show: true,
          mode: 'create',
          duplicate: false,
          fields,
          pk: {},
          saving: false,
          error: null,
          returnToAudioSetup: true,
          roomAssignments: { enabled: false },
        };
        this.focusDialog('editorDialog', returnFocus);
      } catch (err) {
        this.audioSetup.error = `Failed to prepare playback actor: ${err.message}`;
      } finally {
        this.audioSetup.creating = false;
      }
    },

    async prepareAudioReferenceFields(fields, actor) {
      const referenceTypes = {
        audio_volume_id: { classType: 'DoubleValue', valueType: 61 },
        audio_url_id: { classType: 'StringValue', valueType: 63 },
        audio_current_title_id: { classType: 'StringValue', valueType: 64 },
      };
      const optionsByType = {};
      const [groupData] = await Promise.all([
        api('/api/tables/dm_values/lookup/value_group_id'),
        ...Object.entries(referenceTypes).map(async ([fieldName, reference]) => {
          const params = new URLSearchParams({
            class_type: reference.classType,
            value_type: String(reference.valueType),
          });
          const data = await api(`/api/audio-setup/value-options?${params}`);
          optionsByType[fieldName] = data.options;
        }),
      ]);
      for (const field of fields) {
        if (!Object.prototype.hasOwnProperty.call(referenceTypes, field.name)) continue;
        const reference = referenceTypes[field.name];
        field.audioValueType = reference.classType;
        field.audioValueCode = reference.valueType;
        field.options = optionsByType[field.name];
        field.audioGroupOptions = groupData.options;
        field.isNull = false;
        if (!actor || actor[field.name] === null || actor[field.name] === undefined) field.value = '';
      }
    },

    toggleAudioValueCreation(field) {
      if (this.audioValueCreation.fieldName === field.name) {
        this.audioValueCreation.fieldName = null;
        return;
      }
      const groupField = this.editor.fields.find((item) => item.name === 'value_group_id');
      const groupOptions = field.audioGroupOptions || [];
      this.audioValueCreation = {
        fieldName: field.name,
        id: '',
        valueGroupId: groupField && groupOptions.some((option) => String(option.value) === String(groupField.value))
          ? String(groupField.value)
          : '',
        groupOptions,
        saving: false,
        error: null,
      };
    },

    async createAudioReferenceValue(field) {
      const creation = this.audioValueCreation;
      if (creation.saving) return;
      const id = creation.id.trim();
      if (!id || !creation.valueGroupId) {
        creation.error = 'ID and value_group_id are required.';
        return;
      }
      creation.saving = true;
      creation.error = null;
      try {
        const response = await api('/api/tables/dm_values/rows', {
          method: 'POST',
          body: {
            values: {
              id,
              value_group_id: creation.valueGroupId,
              class_type: field.audioValueType,
              value_type: field.audioValueCode,
              value_timeout: 0,
              always_emit: null,
              persist: true,
            },
          },
        });
        const created = response.row;
        const compositeId = `${created.value_group_id}.${created.id}`;
        field.options.push({ value: compositeId, label: compositeId });
        field.value = compositeId;
        creation.fieldName = null;
      } catch (err) {
        creation.error = `Failed to create value: ${err.message}`;
      } finally {
        creation.saving = false;
      }
    },

    showStatusOverview() {
      this.closeMobileNav();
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

    openDuplicate(row) {
      const fields = this.buildFields(row);
      for (const field of fields) {
        if (field.isPrimaryKey && field.hasDefault) {
          field.value = '';
          field.isNull = false;
        }
      }
      this.editor = {
        show: true,
        mode: 'create',
        duplicate: true,
        fields,
        pk: {},
        saving: false,
        error: null,
      };
      this.focusDialog('editorDialog');
    },

    closeEditor() {
      if (this.editor.saving) return;
      this.editor.show = false;
      this.restoreDialogFocus();
    },

    collectValues() {
      const values = {};
      for (const f of this.editor.fields) {
        // Subtype fields are only submitted when the actor's class_type matches.
        if (f.classType && f.classType !== this.editorClassType()) continue;

        // While editing, PK columns are locked and excluded from the SET clause,
        // except editablePk columns which re-key the row when changed.
        if (this.editor.mode === 'edit' && f.isPrimaryKey && !f.editablePk) continue;

        // On create: leave untouched fields with a DB default out, so the default applies.
        if (this.editor.mode === 'create' && !f.isNull && f.hasDefault && f.value === '') continue;

        if (f.isNull) {
          values[f.name] = null;
        } else if (f.type === 'boolean') {
          values[f.name] = f.value === true || f.value === 'true';
        } else if (this.isNumeric(f.type)) {
          values[f.name] = f.value === '' ? null : f.value;
        } else {
          values[f.name] = f.value;
        }
      }
      return values;
    },

    async saveRow() {
      this.editor.saving = true;
      this.editor.error = null;
      try {
        if (this.editor.mode === 'create') {
          await api(`/api/tables/${encodeURIComponent(this.currentTable)}/rows`, {
            method: 'POST',
            body: { values: this.collectValues() },
          });
        } else {
          await api(`/api/tables/${encodeURIComponent(this.currentTable)}/rows`, {
            method: 'PUT',
            body: { pk: this.editor.pk, values: this.collectValues() },
          });
        }
        this.editor.saving = false;
        this.closeEditor();
        if (this.editor.returnToAudioSetup) {
          await this.loadAudioPlaybackActors();
        } else if (this.editor.returnToOverview) {
          this.showStatusOverview();
        } else {
          await this.loadRows();
        }
      } catch (err) {
        this.editor.error = err.message;
        await nextTick();
        const error = this.$refs.editorError;
        if (error) {
          this.$refs.editorDialog.scrollTop = 0;
          error.focus();
        }
      } finally {
        this.editor.saving = false;
      }
    },

    async deleteRow(row) {
      const pk = {};
      for (const k of this.schema.primaryKey) pk[k] = row[k];
      const pkText = Object.entries(pk).map(([k, v]) => `${k}=${v}`).join(', ');
      const subtypeTables = [...new Set(this.schema.columns.filter((c) => c.source).map((c) => c.source))];
      const extra = subtypeTables.length
        ? `\nThis also deletes the matching rows from: ${subtypeTables.join(', ')}.`
        : '';
      if (!window.confirm(`Delete row (${pkText}) from ${this.currentTable}?${extra}`)) return;
      try {
        await api(`/api/tables/${encodeURIComponent(this.currentTable)}/rows`, {
          method: 'DELETE',
          body: { pk },
        });
        await this.loadRows();
      } catch (err) {
        this.error = `Failed to delete row: ${err.message}`;
      }
    },

    formatValue(v) {
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return s.length > 120 ? s.slice(0, 120) + '…' : s;
    },

    formatCellValue(tableName, columnName, value) {
      if (columnName === 'value_type' && ['dm_actors', 'dm_values'].includes(tableName)) {
        const label = VALUE_TYPES[Number(value)];
        if (label) return `${label} (${value})`;
      }
      if (tableName === 'dm_processor_tasks') {
        const enumOptions = {
          function_code: NATIVE_FUNCTION_TYPES,
          task_trigger_type: PROCESSOR_TASK_TRIGGER_TYPES,
          task_type: PROCESSOR_TASK_TYPES,
        }[columnName];
        const option = enumOptions?.find((item) => String(item.value) === String(value));
        if (option) return `${option.label} (${value})`;
      }
      return this.formatValue(value);
    },

    quickfilterLabel(columnName, value) {
      if (this.currentTable === 'dm_processor_tasks' && columnName === 'function_code') {
        return this.formatCellValue(this.currentTable, columnName, value);
      }
      return value === null ? 'NULL' : String(value);
    },

    isProcessorTaskParameterColumn(columnName) {
      return PROCESSOR_TASK_PARAMETER_COLUMNS.has(columnName);
    },

    processorVariableSegments(value) {
      const text = this.formatValue(value);
      if (!this.processorVariableMatcher) return [{ text, isVariable: false }];
      const segments = [];
      let cursor = 0;
      for (const match of text.matchAll(this.processorVariableMatcher)) {
        if (match.index > cursor) {
          segments.push({ text: text.slice(cursor, match.index), isVariable: false });
        }
        segments.push({
          text: match[0],
          id: match[0].slice(1),
          isVariable: true,
        });
        cursor = match.index + match[0].length;
      }
      if (cursor < text.length) {
        segments.push({ text: text.slice(cursor), isVariable: false });
      }
      return segments.length ? segments : [{ text, isVariable: false }];
    },

    formatTitle(v) {
      if (v === null || v === undefined) return 'NULL';
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    },
  },
}).mount('#app');
