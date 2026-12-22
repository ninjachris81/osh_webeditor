import { NUMERIC_TYPES } from './constants.js';

const { nextTick } = Vue;
let dialogReturnFocus = null;

export const methods = {
  toggleTheme() {
    const mode = this.theme === 'dark' ? 'light' : 'dark';
    this.theme = mode;
    document.documentElement.dataset.theme = mode;
    try {
      window.localStorage.setItem('osh-theme', mode);
    } catch (error) {
      console.warn('Unable to save the theme:', error);
    }
    const url = new URL(window.location.href);
    url.searchParams.set('mode', mode);
    window.history.replaceState({}, '', url);
  },

  closeMobileNav() {
    const wasOpen = this.mobileNavOpen;
    this.mobileNavOpen = false;
    if (wasOpen) nextTick(() => this.$refs.mobileNavToggle?.focus());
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

};
