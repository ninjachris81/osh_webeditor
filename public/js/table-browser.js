import { api } from './api.js';
import {
  NATIVE_FUNCTION_TYPES,
  PROCESSOR_TASK_PARAMETER_COLUMNS,
  PROCESSOR_TASK_TRIGGER_TYPES,
  PROCESSOR_TASK_TYPES,
  VALUE_TYPES,
} from './constants.js';

export const methods = {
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
    this.closeMqttInspector();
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
};
