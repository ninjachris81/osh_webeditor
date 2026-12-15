import { api } from './api.js';

const { nextTick } = Vue;

export const methods = {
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

};
