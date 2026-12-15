import { api } from './api.js';

const { markRaw } = Vue;

export const methods = {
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

  async showSystemOverview() {
    this.closeMobileNav();
    this.closeMqttInspector();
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
    this.closeMqttInspector();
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

};
