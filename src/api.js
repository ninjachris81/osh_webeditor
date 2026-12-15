'use strict';

const express = require('express');
const { spawn } = require('child_process');

// The main OSH datamodel tables, in the order they should appear in the UI.
const MAIN_TABLES = [
  'dm_actors',
  'dm_known_areas',
  'dm_known_devices',
  'dm_known_rooms',
  'dm_known_rooms_actors',
  'dm_known_rooms_values',
  'dm_processor_tasks',
  'dm_processor_variables',
  'dm_users',
  'dm_value_groups',
  'dm_values',
  'dm_version',
];

// Columns that get a per-value quickfilter dropdown in the table header
// (any boolean column gets one too - see isQuickfilterColumn).
const QUICKFILTER_COLUMNS = new Set(['value_group_id', 'group_id', 'known_area_id', 'class_type', 'value_type', 'function_code']);

// Columns that are edited via a combobox of values looked up from another
// table. The stored value is <refColumn>, the dropdown label is <labelColumn>.
const LOOKUP_COLUMNS = {
  dm_known_rooms: {
    known_area_id: { refTable: 'dm_known_areas', refColumn: 'id', labelColumn: 'name' },
  },
  dm_actors: {
    value_group_id: { refTable: 'dm_value_groups', refColumn: 'id', labelColumn: 'id' },
  },
  dm_values: {
    value_group_id: { refTable: 'dm_value_groups', refColumn: 'id', labelColumn: 'id' },
  },
};

// Primary key columns that stay editable in edit mode (instead of being
// locked). Changing them re-keys the row; on combined views the key change is
// propagated to the subtype tables in the same transaction.
const EDITABLE_PK_COLUMNS = {
  dm_actors: ['value_group_id'],
  dm_values: ['value_group_id'],
};

const ROOM_ASSIGNMENTS = {
  dm_actors: { table: 'dm_known_rooms_actors', itemColumn: 'actor_id' },
  dm_values: { table: 'dm_known_rooms_values', itemColumn: 'value_id' },
};

const AUDIO_REFERENCE_TYPES = {
  audio_volume_id: { classType: 'DoubleValue', valueType: 61 },
  audio_url_id: { classType: 'StringValue', valueType: 63 },
  audio_current_title_id: { classType: 'StringValue', valueType: 64 },
};

// Sentinel used by the UI to filter for NULL values via quickfilters.
const NULL_FILTER = '__NULL__';

// Subtype tables that are merged into their base table instead of being shown
// separately. Base and subtype rows share the same composite key (joinKeys),
// and a subtype row is only joined in when the base row has the matching class_type.
const COMBINED_VIEWS = {
  dm_actors: {
    joinKeys: ['id', 'value_group_id'],
    joins: [
      { table: 'dm_actors_shutter', alias: 'acs', classType: 'ShutterActor' },
      { table: 'dm_actors_audio', alias: 'aca', classType: 'AudioPlaybackActor' },
    ],
  },
};

// Tables hidden from the table list because they are merged into a combined view.
const HIDDEN_TABLES = new Set(
  [].concat(...Object.values(COMBINED_VIEWS).map((v) => v.joins.map((j) => j.table)))
);

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const TEXT_TYPES = new Set([
  'text', 'character varying', 'character', 'varchar', 'char', 'uuid',
  'json', 'jsonb', 'inet', 'cidr', 'macaddr', 'name',
]);
const BOOL_TYPES = new Set(['boolean']);
const NUMERIC_TYPES = new Set([
  'smallint', 'integer', 'bigint', 'numeric', 'decimal',
  'real', 'double precision', 'serial', 'bigserial',
]);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function quoteIdent(id) {
  return '"' + String(id).replace(/"/g, '""') + '"';
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

/** Convert a JSON value coming from the UI into something pg can bind. */
function coerceValue(column, value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value === '' && !TEXT_TYPES.has(column.type)) return null;

  if (BOOL_TYPES.has(column.type)) {
    if (typeof value === 'boolean') return value;
    const s = String(value).trim().toLowerCase();
    if (['true', 't', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', 'f', '0', 'no', 'off'].includes(s)) return false;
    throw httpError(400, `Invalid boolean value for column "${column.name}": ${value}`);
  }

  if (NUMERIC_TYPES.has(column.type)) {
    const n = Number(value);
    if (Number.isNaN(n)) {
      throw httpError(400, `Invalid numeric value for column "${column.name}": ${value}`);
    }
    return n;
  }

  return value;
}

function valuesEqual(left, right) {
  if (left === right) return true;
  if (left === null || left === undefined || right === null || right === undefined) {
    return left === right;
  }
  if (typeof left === 'object' && typeof right === 'object') {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return String(left) === String(right);
}

function createApiRouter({ pool, schemaCache, mqttConfig = {}, generalConfig = {} }) {
  const router = express.Router();

  async function incrementDbVersion(client) {
    const result = await client.query(
      `UPDATE ${quoteIdent('dm_version')}
          SET ${quoteIdent('version')} = ${quoteIdent('version')} + 1`
    );
    if (result.rowCount === 0) {
      throw httpError(500, 'Cannot increment dm_version: no version row exists.');
    }
  }

  async function withVersionedTransaction(work) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { value, changed } = await work(client);
      if (changed) await incrementDbVersion(client);
      await client.query('COMMIT');
      return value;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Failed to roll back database edit:', rollbackError);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  function isQuickfilterColumn(name, type) {
    return QUICKFILTER_COLUMNS.has(name) || BOOL_TYPES.has(type);
  }

  function lookupFor(tableName, columnName) {
    const forTable = LOOKUP_COLUMNS[tableName];
    return forTable ? forTable[columnName] : undefined;
  }

  function isEditablePk(tableName, columnName) {
    const forTable = EDITABLE_PK_COLUMNS[tableName];
    return forTable ? forTable.includes(columnName) : false;
  }

  async function getTableMeta(tableName) {
    if (!IDENT_RE.test(tableName)) {
      throw httpError(400, `Invalid table name: ${tableName}`);
    }
    const tables = await schemaCache.tables();
    if (!tables.some((t) => t.name === tableName)) {
      throw httpError(404, `Unknown table: ${tableName}`);
    }
    const rawColumns = [...await schemaCache.columns(tableName)];
    if (tableName === 'dm_processor_tasks') {
      const functionCodeIndex = rawColumns.findIndex((column) => column.name === 'function_code');
      const parameterIndex = rawColumns.findIndex((column) => column.name === 'param_0');
      if (functionCodeIndex !== -1 && parameterIndex !== -1 && functionCodeIndex > parameterIndex) {
        const [functionCodeColumn] = rawColumns.splice(functionCodeIndex, 1);
        rawColumns.splice(parameterIndex, 0, functionCodeColumn);
      }
    }
    const primaryKey = rawColumns.filter((c) => c.isPrimaryKey).map((c) => c.name);

    // Base columns are qualified with the "base" alias so queries stay valid
    // once subtype tables are joined in.
    const columns = rawColumns.map((c) => ({
      ...c,
      quickfilter: isQuickfilterColumn(c.name, c.type),
      lookup: lookupFor(tableName, c.name),
      // Configured PK columns stay editable in edit mode (they re-key the row).
      editablePk: c.isPrimaryKey && isEditablePk(tableName, c.name),
      selectExpr: `base.${quoteIdent(c.name)}`,
      whereExpr: `base.${quoteIdent(c.name)}`,
    }));

    const meta = { table: tableName, columns, primaryKey, joinedColumns: [], joins: [] };

    const combined = COMBINED_VIEWS[tableName];
    if (combined) {
      const usedNames = new Set(columns.map((c) => c.name));
      for (const join of combined.joins) {
        let joinColumns;
        try {
          joinColumns = await schemaCache.columns(join.table);
        } catch (err) {
          continue; // subtype table does not exist - skip it
        }
        meta.joins.push({ ...join, joinKeys: combined.joinKeys });
        for (const jc of joinColumns) {
          if (combined.joinKeys.includes(jc.name)) continue;
          // Avoid output column name clashes (e.g. "comment" exists in dm_actors
          // and dm_actors_shutter): prefix with the subtype suffix if needed.
          let outName = jc.name;
          if (usedNames.has(outName)) {
            outName = `${join.table.slice(tableName.length + 1)}_${jc.name}`;
          }
          usedNames.add(outName);
          meta.joinedColumns.push({
            name: outName,
            sourceName: jc.name,
            type: jc.type,
            nullable: true,
            default: null,
            isPrimaryKey: false,
            quickfilter: isQuickfilterColumn(outName, jc.type),
            joined: true,
            source: join.table,
            classType: join.classType,
            selectExpr:
              `${join.alias}.${quoteIdent(jc.name)}` +
              (outName === jc.name ? '' : ` AS ${quoteIdent(outName)}`),
            whereExpr: `${join.alias}.${quoteIdent(jc.name)}`,
          });
        }
      }
    }

    return meta;
  }

  // FROM clause for reading: base table plus LEFT JOINs for combined views.
  function buildFromClause(meta) {
    let from = `${quoteIdent(meta.table)} base`;
    const hasClassType = meta.columns.some((c) => c.name === 'class_type');
    for (const join of meta.joins) {
      const conditions = join.joinKeys.map(
        (k) => `${join.alias}.${quoteIdent(k)} = base.${quoteIdent(k)}`
      );
      if (hasClassType && join.classType) {
        conditions.push(
          `base.${quoteIdent('class_type')} = '${String(join.classType).replace(/'/g, "''")}'`
        );
      }
      from += ` LEFT JOIN ${quoteIdent(join.table)} ${join.alias} ON ${conditions.join(' AND ')}`;
    }
    return from;
  }

  // Column shape exposed to the UI (internal SQL expressions stripped).
  function publicColumn(c) {
    const pub = { ...c };
    delete pub.selectExpr;
    delete pub.whereExpr;
    return pub;
  }

  // Extract values that belong to subtype tables of a combined view,
  // grouped by subtype table and keyed by the real column name there.
  function splitSubtypeValues(meta, values) {
    const result = {};
    if (!values) return result;
    for (const jc of meta.joinedColumns) {
      if (Object.prototype.hasOwnProperty.call(values, jc.name)) {
        const col = { name: jc.sourceName, type: jc.type };
        (result[jc.source] = result[jc.source] || {})[jc.sourceName] = coerceValue(col, values[jc.name]);
      }
    }
    return result;
  }

  function shiftPlaceholders(clause, offset) {
    return clause.replace(/\$(\d+)/g, (m, n) => `$${Number(n) + offset}`);
  }

  // Insert (or update) a row in a subtype table of a combined view.
  // keySource provides the join key values (a row object or a pk object).
  // With upsert=true an UPDATE is attempted first and an INSERT is only made
  // when no subtype row exists yet (ON CONFLICT is not usable here because it
  // pre-validates NOT NULL columns on the partial insert row).
  async function writeSubtypeRow(client, meta, join, keySource, subVals, classType, upsert) {
    if (join.classType && classType !== undefined && classType !== join.classType) {
      throw httpError(
        400,
        `Columns of ${join.table} can only be written when class_type is "${join.classType}" (got "${classType}").`
      );
    }
    const keyNames = [];
    const keyVals = [];
    for (const k of join.joinKeys) {
      const baseCol = meta.columns.find((c) => c.name === k);
      keyNames.push(k);
      keyVals.push(coerceValue(baseCol, keySource[k]));
    }
    const subNames = Object.keys(subVals);
    try {
      if (upsert) {
        const setClause = subNames.map((n, i) => `${quoteIdent(n)} = $${i + 1}`).join(', ');
        const whereClause = keyNames
          .map((k, i) => `${quoteIdent(k)} = $${subNames.length + i + 1}`)
          .join(' AND ');
        const updated = await client.query(
          `UPDATE ${quoteIdent(join.table)} SET ${setClause} WHERE ${whereClause}`,
          subNames.map((n) => subVals[n]).concat(keyVals)
        );
        if (updated.rowCount > 0) return true;
      }
      const names = keyNames.concat(subNames);
      const allVals = keyVals.concat(subNames.map((n) => subVals[n]));
      const placeholders = names.map((_, i) => `$${i + 1}`);
      await client.query(
        `INSERT INTO ${quoteIdent(join.table)} (${names.map(quoteIdent).join(', ')}) ` +
          `VALUES (${placeholders.join(', ')})`,
        allVals
      );
      return true;
    } catch (err) {
      if (err.code === '23505') {
        throw httpError(409, `Row already exists in ${join.table}: ${err.detail || err.message}`);
      }
      if (err.code === '23502') {
        throw httpError(400, `Missing required column in ${join.table}: ${err.message}`);
      }
      throw err;
    }
  }

  async function validateAudioReferences(client, actor, audioValues, fieldsToValidate = Object.keys(AUDIO_REFERENCE_TYPES)) {
    if (actor.class_type !== 'AudioPlaybackActor') return;

    const audioColumns = await schemaCache.columns('dm_actors_audio');
    const valueColumns = await schemaCache.columns('dm_values');
    for (const field of fieldsToValidate) {
      const reference = AUDIO_REFERENCE_TYPES[field];
      const audioColumn = audioColumns.find((column) => column.name === field);
      if (!audioColumn) throw httpError(500, `Required column missing from dm_actors_audio: ${field}`);
      const value = audioValues[field];
      if (value === null || value === undefined || value === '') {
        throw httpError(400, `${field} is required for AudioPlaybackActor.`);
      }
      const separator = String(value).indexOf('.');
      if (separator <= 0 || separator === String(value).length - 1) {
        throw httpError(400, `${field} must use the value_group_id.id format.`);
      }
      const valueGroupId = String(value).slice(0, separator);
      const valueId = String(value).slice(separator + 1);
      const groupColumn = valueColumns.find((column) => column.name === 'value_group_id');
      const idColumn = valueColumns.find((column) => column.name === 'id');
      const valueTypeColumn = valueColumns.find((column) => column.name === 'value_type');
      if (!groupColumn || !idColumn || !valueTypeColumn ||
          !valueColumns.some((column) => column.name === 'class_type')) {
        throw httpError(500, 'dm_values must contain id, value_group_id, class_type, and value_type columns.');
      }
      const matchingValue = await client.query(
        `SELECT 1 FROM ${quoteIdent('dm_values')}
          WHERE ${quoteIdent('id')} = $1
            AND ${quoteIdent('value_group_id')} = $2
            AND ${quoteIdent('class_type')} = $3
            AND ${quoteIdent('value_type')} = $4
          LIMIT 1`,
        [
          coerceValue(idColumn, valueId),
          coerceValue(groupColumn, valueGroupId),
          reference.classType,
          coerceValue(valueTypeColumn, reference.valueType),
        ]
      );
      if (matchingValue.rowCount === 0) {
        throw httpError(
          400,
          `${field} must reference a ${reference.classType} with value_type ${reference.valueType} using value_group_id.id.`
        );
      }
    }
  }

  function buildPkWhere(primaryKey, columns, pk) {
    if (primaryKey.length === 0) {
      throw httpError(400, 'This table has no primary key - row updates/deletes are not supported.');
    }
    const clauses = [];
    const vals = [];
    for (const pkCol of primaryKey) {
      if (!pk || !Object.prototype.hasOwnProperty.call(pk, pkCol)) {
        throw httpError(400, `Missing primary key column in request: ${pkCol}`);
      }
      const column = columns.find((c) => c.name === pkCol);
      vals.push(coerceValue(column, pk[pkCol]));
      clauses.push(`${quoteIdent(pkCol)} = $${vals.length}`);
    }
    return { where: clauses.join(' AND '), vals };
  }

  router.get('/health', asyncHandler(async (req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  }));

  router.get('/object-overview', asyncHandler(async (req, res) => {
    const tableNames = new Set((await schemaCache.tables()).map((table) => table.name));
    const requiredTables = ['dm_value_groups', 'dm_actors', 'dm_values'];
    const missingTable = requiredTables.find((table) => !tableNames.has(table));
    if (missingTable) throw httpError(404, `Required table not found: ${missingTable}`);

    const [groupColumns, actorMeta, valueMeta] = await Promise.all([
      schemaCache.columns('dm_value_groups'),
      getTableMeta('dm_actors'),
      getTableMeta('dm_values'),
    ]);
    const groupHasComment = groupColumns.some((column) => column.name === 'comment');
    const [groupsResult, actorsResult, valuesResult] = await Promise.all([
      pool.query(
        `SELECT id${groupHasComment ? ', comment' : ''} FROM ${quoteIdent('dm_value_groups')} ORDER BY id`
      ),
      pool.query(
        `SELECT ${['base.*'].concat(actorMeta.joinedColumns.map((column) => column.selectExpr)).join(', ')}
           FROM ${buildFromClause(actorMeta)}
          ORDER BY base.${quoteIdent('value_group_id')}, base.${quoteIdent('id')}`
      ),
      pool.query(
        `SELECT ${['base.*'].concat(valueMeta.joinedColumns.map((column) => column.selectExpr)).join(', ')}
           FROM ${buildFromClause(valueMeta)}
          ORDER BY base.${quoteIdent('value_group_id')}, base.${quoteIdent('id')}`
      ),
    ]);

    const groups = groupsResult.rows.map((row) => ({
      id: row.id,
      comment: groupHasComment ? row.comment : null,
      actors: [],
      values: [],
    }));
    const groupsById = new Map(groups.map((group) => [String(group.id), group]));
    for (const actor of actorsResult.rows) {
      groupsById.get(String(actor.value_group_id))?.actors.push(actor);
    }
    for (const value of valuesResult.rows) {
      groupsById.get(String(value.value_group_id))?.values.push(value);
    }

    res.json({ groups });
  }));

  router.get('/audio-setup/playback-actors', asyncHandler(async (req, res) => {
    const meta = await getTableMeta('dm_actors');
    const audioJoin = meta.joins.find((join) => join.table === 'dm_actors_audio');
    if (!audioJoin) throw httpError(404, 'Required table not found: dm_actors_audio');
    if (!meta.columns.some((column) => column.name === 'class_type')) {
      throw httpError(500, 'Required column missing from dm_actors: class_type');
    }
    const audioName = meta.joinedColumns.find(
      (column) => column.source === 'dm_actors_audio' && column.sourceName === 'audio_name'
    );
    if (!audioName) throw httpError(500, 'Required column missing from dm_actors_audio: audio_name');

    const selectList = ['base.*'].concat(meta.joinedColumns.map((column) => column.selectExpr)).join(', ');
    const result = await pool.query(
      `SELECT ${selectList}
         FROM ${buildFromClause(meta)}
        WHERE base.${quoteIdent('class_type')} = $1
          AND ${audioJoin.alias}.${quoteIdent('id')} IS NOT NULL
          AND NULLIF(BTRIM(${audioJoin.alias}.${quoteIdent('audio_name')}::text), '') IS NOT NULL
        ORDER BY base.${quoteIdent('value_group_id')}, base.${quoteIdent('id')}`,
      ['AudioPlaybackActor']
    );
    res.json({ actors: result.rows });
  }));

  router.get('/audio-setup/value-options', asyncHandler(async (req, res) => {
    const classType = req.query.class_type;
    const valueType = Number(req.query.value_type);
    if (!Object.values(AUDIO_REFERENCE_TYPES).some((reference) => (
      reference.classType === classType && reference.valueType === valueType
    ))) {
      throw httpError(400, 'Unsupported audio reference class_type and value_type.');
    }

    const columns = await schemaCache.columns('dm_values');
    for (const required of ['id', 'value_group_id', 'class_type', 'value_type']) {
      if (!columns.some((column) => column.name === required)) {
        throw httpError(500, `Required column missing from dm_values: ${required}`);
      }
    }
    const commentColumn = columns.find((column) => column.name === 'comment');
    const compositeId = `${quoteIdent('value_group_id')}::text || '.' || ${quoteIdent('id')}::text`;
    const label = commentColumn
      ? `${compositeId} || CASE WHEN ${quoteIdent('comment')} IS NULL THEN '' ELSE ' — ' || ${quoteIdent('comment')}::text END`
      : compositeId;
    const result = await pool.query(
      `SELECT ${compositeId} AS value, ${label} AS label
         FROM ${quoteIdent('dm_values')}
        WHERE ${quoteIdent('class_type')} = $1
          AND ${quoteIdent('value_type')} = $2
        ORDER BY ${quoteIdent('value_group_id')}, ${quoteIdent('id')}`,
      [classType, valueType]
    );
    res.json({ options: result.rows });
  }));

  router.get('/system-overview', asyncHandler(async (req, res) => {
    const tableNames = new Set((await schemaCache.tables()).map((table) => table.name));
    const requiredTables = [
      'dm_known_areas',
      'dm_known_rooms',
      'dm_known_rooms_actors',
      'dm_known_rooms_values',
    ];
    const missingTable = requiredTables.find((table) => !tableNames.has(table));
    if (missingTable) throw httpError(404, `Required table not found: ${missingTable}`);

    const [roomColumns, actorColumns, valueColumns] = await Promise.all([
      schemaCache.columns('dm_known_rooms'),
      schemaCache.columns('dm_actors'),
      schemaCache.columns('dm_values'),
    ]);
    const roomHasFullName = roomColumns.some((column) => column.name === 'full_name');
    const [areasResult, roomsResult, actorsResult, valuesResult] = await Promise.all([
      pool.query(`SELECT id, name FROM ${quoteIdent('dm_known_areas')} ORDER BY display_order DESC NULLS LAST, id`),
      pool.query(
        `SELECT id, known_area_id${roomHasFullName ? ', full_name' : ''} FROM ${quoteIdent('dm_known_rooms')} ORDER BY id`
      ),
      pool.query(`SELECT room_id, actor_id, value_group_id FROM ${quoteIdent('dm_known_rooms_actors')} ORDER BY order_index NULLS LAST, actor_id`),
      pool.query(`SELECT room_id, value_id, value_group_id FROM ${quoteIdent('dm_known_rooms_values')} ORDER BY order_index NULLS LAST, value_id`),
    ]);
    const actorHasComment = actorColumns.some((column) => column.name === 'comment');
    const valueHasComment = valueColumns.some((column) => column.name === 'comment');
    const actorHasClassType = actorColumns.some((column) => column.name === 'class_type');
    const valueHasClassType = valueColumns.some((column) => column.name === 'class_type');
    const [actorDetails, valueDetails] = await Promise.all([
      actorHasComment || actorHasClassType
        ? pool.query(
          `SELECT id, value_group_id${actorHasComment ? ', comment' : ''}${actorHasClassType ? ', class_type' : ''} FROM ${quoteIdent('dm_actors')}`
        )
        : { rows: [] },
      valueHasComment || valueHasClassType
        ? pool.query(
          `SELECT id, value_group_id${valueHasComment ? ', comment' : ''}${valueHasClassType ? ', class_type' : ''} FROM ${quoteIdent('dm_values')}`
        )
        : { rows: [] },
    ]);
    const makeObjectKey = (groupId, id) => `${String(groupId)}\u0000${String(id)}`;
    const actorDetailsByKey = new Map(actorDetails.rows.map((row) => [
      makeObjectKey(row.value_group_id, row.id), row,
    ]));
    const valueDetailsByKey = new Map(valueDetails.rows.map((row) => [
      makeObjectKey(row.value_group_id, row.id), row,
    ]));

    const areas = areasResult.rows.map((area) => ({ id: area.id, name: area.name, rooms: [] }));
    const areaById = new Map(areas.map((area) => [String(area.id), area]));
    const roomById = new Map();
    for (const row of roomsResult.rows) {
      const area = areaById.get(String(row.known_area_id));
      if (!area) continue;
      const room = { id: row.id, full_name: roomHasFullName ? row.full_name : null, actors: [], values: [] };
      area.rooms.push(room);
      roomById.set(String(row.id), room);
    }
    for (const row of actorsResult.rows) {
      const room = roomById.get(String(row.room_id));
      if (room) {
        const actor = { id: row.actor_id, value_group_id: row.value_group_id };
        const details = actorDetailsByKey.get(makeObjectKey(row.value_group_id, row.actor_id));
        if (actorHasComment) actor.comment = details?.comment ?? null;
        if (actorHasClassType) actor.class_type = details?.class_type ?? null;
        room.actors.push(actor);
      }
    }
    for (const row of valuesResult.rows) {
      const room = roomById.get(String(row.room_id));
      if (room) {
        const value = { id: row.value_id, value_group_id: row.value_group_id };
        const details = valueDetailsByKey.get(makeObjectKey(row.value_group_id, row.value_id));
        if (valueHasComment) value.comment = details?.comment ?? null;
        if (valueHasClassType) value.class_type = details?.class_type ?? null;
        room.values.push(value);
      }
    }

    res.json({ areas });
  }));

  router.get('/system-overview/values-events', asyncHandler(async (req, res) => {
    if (!mqttConfig.host) {
      throw httpError(503, 'MQTT is not configured. Set mqtt.host in config.json.');
    }

    const args = ['-h', String(mqttConfig.host), '-p', String(mqttConfig.port), '-t', 'osh/va/+/+', '-q', '0', '-v', '-d'];
    if (mqttConfig.username) args.push('-u', String(mqttConfig.username));
    if (mqttConfig.password) args.push('-P', String(mqttConfig.password));

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('status', { state: 'connecting' });

    let closed = false;
    let hadError = false;
    const client = spawn('mosquitto_sub', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    client.stdout.setEncoding('utf8');
    client.stdout.on('data', (chunk) => {
      output += chunk;
      const lines = output.split(/\r?\n/);
      output = lines.pop();
      for (const line of lines) {
        const separator = line.indexOf(' ');
        if (separator < 0) continue;
        const topicParts = line.slice(0, separator).split('/');
        if (topicParts.length !== 4 || topicParts[0] !== 'osh' || topicParts[1] !== 'va') continue;
        try {
          const payload = JSON.parse(line.slice(separator + 1));
          if (!Object.prototype.hasOwnProperty.call(payload, 'v')) continue;
          send('value', {
            value_group_id: topicParts[2],
            id: topicParts[3],
            value: payload.v,
            receivedAt: Date.now(),
          });
        } catch (err) {
          send('value-error', { topic: topicParts.join('/'), message: `Invalid value JSON: ${err.message}` });
        }
      }
    });
    client.stderr.setEncoding('utf8');
    let diagnostics = '';
    client.stderr.on('data', (chunk) => {
      diagnostics = (diagnostics + chunk).slice(-512);
      if (/connection lost|sending CONNECT/i.test(chunk)) send('status', { state: 'connecting' });
      const connack = diagnostics.match(/received CONNACK \((\d+)\)/i);
      if (!connack) return;
      diagnostics = '';
      if (Number(connack[1]) === 0) {
        send('status', { state: 'connected' });
      } else {
        hadError = true;
        send('error', { message: `MQTT broker rejected the connection (CONNACK ${connack[1]}).` });
        client.kill('SIGTERM');
      }
    });
    client.on('error', (err) => {
      if (!closed) {
        hadError = true;
        send('error', { message: `Unable to start mosquitto_sub: ${err.message}` });
      }
    });
    client.on('close', (code) => {
      if (!closed && !hadError) {
        hadError = true;
        send('error', { message: `MQTT subscription stopped (exit code ${code}).` });
      }
    });

    const heartbeat = setInterval(() => {
      if (!res.destroyed) res.write(': keep-alive\n\n');
    }, 25000);
    res.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      client.kill('SIGTERM');
    });
  }));

  router.get('/warning-log/events', asyncHandler(async (req, res) => {
    if (!mqttConfig.host) {
      throw httpError(503, 'MQTT is not configured. Set mqtt.host in config.json.');
    }

    const args = ['-h', String(mqttConfig.host), '-p', String(mqttConfig.port), '-t', 'osh/sw/#', '-q', '0', '-v', '-d'];
    if (mqttConfig.username) args.push('-u', String(mqttConfig.username));
    if (mqttConfig.password) args.push('-P', String(mqttConfig.password));

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('status', { state: 'connecting' });

    let closed = false;
    let hadError = false;
    const client = spawn('mosquitto_sub', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    client.stdout.setEncoding('utf8');
    client.stdout.on('data', (chunk) => {
      output += chunk;
      const lines = output.split(/\r?\n/);
      output = lines.pop();
      for (const line of lines) {
        const separator = line.indexOf(' ');
        if (separator < 0) continue;
        const topic = line.slice(0, separator);
        const topicParts = topic.split('/');
        if (topicParts.length !== 3 || topicParts[0] !== 'osh' || topicParts[1] !== 'sw' || !topicParts[2]) continue;
        try {
          const payload = JSON.parse(line.slice(separator + 1));
          send('warning', {
            deviceId: topicParts[2],
            sender: payload.s ?? '',
            message: payload.v === undefined
              ? ''
              : (typeof payload.v === 'object' ? JSON.stringify(payload.v) : String(payload.v)),
            receivedAt: Date.now(),
          });
        } catch (err) {
          send('warning-error', { topic, message: `Invalid warning JSON: ${err.message}` });
        }
      }
    });
    client.stderr.setEncoding('utf8');
    let diagnostics = '';
    client.stderr.on('data', (chunk) => {
      diagnostics = (diagnostics + chunk).slice(-512);
      if (/connection lost|sending CONNECT/i.test(chunk)) send('status', { state: 'connecting' });
      const connack = diagnostics.match(/received CONNACK \((\d+)\)/i);
      if (!connack) return;
      diagnostics = '';
      if (Number(connack[1]) === 0) {
        send('status', { state: 'connected' });
      } else {
        hadError = true;
        send('error', { message: `MQTT broker rejected the connection (CONNACK ${connack[1]}).` });
        client.kill('SIGTERM');
      }
    });
    client.on('error', (err) => {
      if (!closed) {
        hadError = true;
        send('error', { message: `Unable to start mosquitto_sub: ${err.message}` });
      }
    });
    client.on('close', (code) => {
      if (!closed && !hadError) {
        hadError = true;
        send('error', { message: `MQTT subscription stopped (exit code ${code}).` });
      }
    });

    const heartbeat = setInterval(() => {
      if (!res.destroyed) res.write(': keep-alive\n\n');
    }, 25000);
    res.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      client.kill('SIGTERM');
    });
  }));

  router.get('/mqtt-inspector/events', asyncHandler(async (req, res) => {
    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('status', { state: 'connecting' });

    if (!mqttConfig.host) {
      send('error', { message: 'MQTT is not configured. Set mqtt.host in config.json.' });
      res.end();
      return;
    }

    const args = [
      '-h', String(mqttConfig.host),
      '-p', String(mqttConfig.port),
      '-t', 'osh/#',
      '-q', '0',
      '-R',
      '-v',
      '-d',
    ];
    if (mqttConfig.username) args.push('-u', String(mqttConfig.username));
    if (mqttConfig.password) args.push('-P', String(mqttConfig.password));

    let closed = false;
    let hadError = false;
    const client = spawn('mosquitto_sub', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    client.stdout.setEncoding('utf8');
    client.stdout.on('data', (chunk) => {
      output += chunk;
      const lines = output.split(/\r?\n/);
      output = lines.pop();
      for (const line of lines) {
        const separator = line.indexOf(' ');
        const topic = separator < 0 ? line : line.slice(0, separator);
        if (topic !== 'osh' && !topic.startsWith('osh/')) continue;
        let sender = null;
        if (separator >= 0) {
          try {
            const payload = JSON.parse(line.slice(separator + 1));
            const value = payload?.s;
            if (value !== null && value !== undefined && value !== '') {
              sender = typeof value === 'string' ? value : JSON.stringify(value);
            }
          } catch {
            sender = null;
          }
        }
        send('topic', { topic, sender });
      }
    });
    client.stderr.setEncoding('utf8');
    let diagnostics = '';
    client.stderr.on('data', (chunk) => {
      diagnostics = (diagnostics + chunk).slice(-512);
      if (/connection lost|sending CONNECT/i.test(chunk)) send('status', { state: 'connecting' });
      const connack = diagnostics.match(/received CONNACK \((\d+)\)/i);
      if (!connack) return;
      diagnostics = '';
      if (Number(connack[1]) === 0) {
        send('status', { state: 'connected' });
      } else {
        hadError = true;
        send('error', { message: `MQTT broker rejected the connection (CONNACK ${connack[1]}).` });
        client.kill('SIGTERM');
      }
    });
    client.on('error', (err) => {
      if (!closed) {
        hadError = true;
        send('error', { message: `Unable to start mosquitto_sub: ${err.message}` });
      }
    });
    client.on('close', (code) => {
      if (!closed && !hadError) {
        hadError = true;
        send('error', { message: `MQTT subscription stopped (exit code ${code}).` });
      }
    });

    const heartbeat = setInterval(() => {
      if (!res.destroyed) res.write(': keep-alive\n\n');
    }, 25000);
    res.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      client.kill('SIGTERM');
    });
  }));

  router.get('/status-overview/events', asyncHandler(async (req, res) => {
    const tables = await schemaCache.tables();
    if (!tables.some((table) => table.name === 'dm_known_devices')) {
      throw httpError(404, 'Table not found: dm_known_devices');
    }
    const columns = await schemaCache.columns('dm_known_devices');
    if (!columns.some((column) => column.name === 'id')) {
      throw httpError(500, 'Required column missing from dm_known_devices: id');
    }
    const serviceColumn = columns.find((column) => column.name === 'service_id') ||
      columns.find((column) => column.name === 'serviceId');
    if (!serviceColumn) {
      throw httpError(500, 'Required column missing from dm_known_devices: service_id');
    }
    if (!mqttConfig.host) {
      throw httpError(503, 'MQTT is not configured. Set mqtt.host in config.json.');
    }

    const result = await pool.query(
      `SELECT * FROM ${quoteIdent('dm_known_devices')} ORDER BY ${quoteIdent('id')}`
    );
    const devices = result.rows.map((row) => ({
      ...row,
      id: String(row.id),
      serviceId: String(row[serviceColumn.name]),
    }));
    const parsedTimeout = Number(
      generalConfig.onlineTimeoutSeconds ?? mqttConfig.onlineTimeoutSeconds
    );
    const onlineTimeoutSeconds = Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : 60;
    const args = ['-h', String(mqttConfig.host), '-p', String(mqttConfig.port), '-t', 'osh/dd/+/+', '-q', '0', '-v', '-d'];
    if (mqttConfig.username) args.push('-u', String(mqttConfig.username));
    if (mqttConfig.password) args.push('-P', String(mqttConfig.password));

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('devices', { devices, onlineTimeoutSeconds });
    send('status', { state: 'connecting' });

    let closed = false;
    let hadError = false;
    const client = spawn('mosquitto_sub', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    client.stdout.setEncoding('utf8');
    client.stdout.on('data', (chunk) => {
      output += chunk;
      const lines = output.split(/\r?\n/);
      output = lines.pop();
      for (const line of lines) {
        const separator = line.indexOf(' ');
        if (separator < 0) continue;
        const topic = line.slice(0, separator);
        const topicParts = topic.split('/');
        if (topicParts.length !== 4 || topicParts[0] !== 'osh' || topicParts[1] !== 'dd') continue;
        const [deviceId, serviceId] = topicParts.slice(2);
        send('heartbeat', {
          deviceId,
          serviceId,
          payload: line.slice(separator + 1),
          receivedAt: Date.now(),
        });
      }
    });
    client.stderr.setEncoding('utf8');
    let diagnostics = '';
    client.stderr.on('data', (chunk) => {
      diagnostics = (diagnostics + chunk).slice(-512);
      if (/connection lost|sending CONNECT/i.test(chunk)) send('status', { state: 'connecting' });
      const connack = diagnostics.match(/received CONNACK \((\d+)\)/i);
      if (!connack) return;
      diagnostics = '';
      if (Number(connack[1]) === 0) {
        send('status', { state: 'connected' });
      } else {
        hadError = true;
        send('error', { message: `MQTT broker rejected the connection (CONNACK ${connack[1]}).` });
        client.kill('SIGTERM');
      }
    });
    client.on('error', (err) => {
      if (!closed) {
        hadError = true;
        send('error', { message: `Unable to start mosquitto_sub: ${err.message}` });
      }
    });
    client.on('close', (code) => {
      if (!closed && !hadError) {
        hadError = true;
        send('error', { message: `MQTT subscription stopped (exit code ${code}).` });
      }
    });

    const heartbeat = setInterval(() => {
      if (!res.destroyed) res.write(': keep-alive\n\n');
    }, 25000);
    res.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      client.kill('SIGTERM');
    });
  }));

  router.get('/watch/sender-name', asyncHandler(async (req, res) => {
    if (typeof req.query.id !== 'string' || req.query.id === '') {
      throw httpError(400, 'A sender id is required.');
    }

    const tables = await schemaCache.tables();
    if (!tables.some((table) => table.name === 'dm_known_devices')) {
      throw httpError(404, 'Table not found: dm_known_devices');
    }
    const columns = await schemaCache.columns('dm_known_devices');
    const idColumn = columns.find((column) => column.name === 'id');
    if (!idColumn) {
      throw httpError(500, 'Required column missing from dm_known_devices: id');
    }
    const nameColumn = columns.find((column) => column.name === 'name') ||
      columns.find((column) => column.name === 'device_name');
    if (!nameColumn) {
      res.json({ name: null });
      return;
    }

    const result = await pool.query(
      `SELECT ${quoteIdent(nameColumn.name)} AS name
         FROM ${quoteIdent('dm_known_devices')}
        WHERE ${quoteIdent(idColumn.name)} = $1
        LIMIT 1`,
      [coerceValue(idColumn, req.query.id)]
    );
    res.json({ name: result.rows[0]?.name ?? null });
  }));

  router.get('/watch', asyncHandler(async (req, res) => {
    const topicParts = {
      dm_actors: ['ac', req.query.value_group_id, req.query.id],
      dm_values: ['va', req.query.value_group_id, req.query.id],
    }[req.query.table];
    if (!topicParts) {
      throw httpError(400, 'MQTT watch is only available for dm_actors and dm_values.');
    }
    const keyParts = topicParts.slice(1);
    if (keyParts.some((part) => typeof part !== 'string' || part === '' || /[\/# +\u0000]/.test(part))) {
      throw httpError(400, 'A valid value_group_id and id are required.');
    }
    if (!mqttConfig.host) {
      throw httpError(503, 'MQTT is not configured. Set mqtt.host in config.json.');
    }

    const topic = `osh/${topicParts[0]}/${keyParts.join('/')}`;
    const topics = req.query.table === 'dm_actors'
      ? [topic, `osh/va/${keyParts.join('/')}`]
      : [topic];
    const args = ['-h', String(mqttConfig.host), '-p', String(mqttConfig.port)];
    for (const subscription of topics) args.push('-t', subscription);
    args.push('-q', '0', '-F', '%t %r %p', '-d');
    if (mqttConfig.username) args.push('-u', String(mqttConfig.username));
    if (mqttConfig.password) args.push('-P', String(mqttConfig.password));

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send('status', { state: 'connecting', topics });

    let closed = false;
    let hadError = false;
    const client = spawn('mosquitto_sub', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    client.stdout.setEncoding('utf8');
    client.stdout.on('data', (chunk) => {
      output += chunk;
      const lines = output.split(/\r?\n/);
      output = lines.pop();
      for (const line of lines) {
        const firstSeparator = line.indexOf(' ');
        const secondSeparator = line.indexOf(' ', firstSeparator + 1);
        if (firstSeparator < 0 || secondSeparator < 0) continue;
        const messageTopic = line.slice(0, firstSeparator);
        if (!topics.includes(messageTopic)) continue;
        send('message', {
          topic: messageTopic,
          retained: line.slice(firstSeparator + 1, secondSeparator) === '1',
          payload: line.slice(secondSeparator + 1),
          receivedAt: Date.now(),
        });
      }
    });

    client.stderr.setEncoding('utf8');
    let diagnostics = '';
    client.stderr.on('data', (chunk) => {
      diagnostics = (diagnostics + chunk).slice(-512);
      if (/connection lost|sending CONNECT/i.test(chunk)) {
        send('status', { state: 'connecting' });
      }
      const connack = diagnostics.match(/received CONNACK \((\d+)\)/i);
      if (!connack) return;
      diagnostics = '';
      if (Number(connack[1]) === 0) {
        send('status', { state: 'connected' });
      } else {
        hadError = true;
        send('error', { message: `MQTT broker rejected the connection (CONNACK ${connack[1]}).` });
        client.kill('SIGTERM');
      }
    });
    client.on('error', (err) => {
      if (!closed) {
        hadError = true;
        send('error', { message: `Unable to start mosquitto_sub: ${err.message}` });
      }
    });
    client.on('close', (code) => {
      if (!closed && !hadError) {
        hadError = true;
        send('error', { message: `MQTT subscription stopped (exit code ${code}).` });
      }
    });

    const heartbeat = setInterval(() => {
      if (!res.destroyed) res.write(': keep-alive\n\n');
    }, 25000);
    res.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      client.kill('SIGTERM');
    });
  }));

  router.post('/watch/clear-retained', asyncHandler(async (req, res) => {
    const { table, value_group_id: valueGroupId, id } = req.body || {};
    const topicParts = {
      dm_actors: ['ac', valueGroupId, id],
      dm_values: ['va', valueGroupId, id],
    }[table];
    if (!topicParts) {
      throw httpError(400, 'MQTT retained messages can only be cleared for dm_actors and dm_values.');
    }
    const keyParts = topicParts.slice(1);
    if (keyParts.some((part) => (typeof part !== 'string' && typeof part !== 'number') || String(part) === '' || /[\/# +\u0000]/.test(String(part)))) {
      throw httpError(400, 'A valid value_group_id and id are required.');
    }
    if (!mqttConfig.host) {
      throw httpError(503, 'MQTT is not configured. Set mqtt.host in config.json.');
    }

    const topic = `osh/${topicParts[0]}/${keyParts.join('/')}`;
    const args = ['-h', String(mqttConfig.host), '-p', String(mqttConfig.port), '-t', topic, '-q', '0', '-r', '-n'];
    if (mqttConfig.username) args.push('-u', String(mqttConfig.username));
    if (mqttConfig.password) args.push('-P', String(mqttConfig.password));

    await new Promise((resolve, reject) => {
      const client = spawn('mosquitto_pub', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      client.stderr.setEncoding('utf8');
      client.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-2048);
      });
      client.on('error', (err) => reject(httpError(503, `Unable to start mosquitto_pub: ${err.message}`)));
      client.on('close', (code) => {
        if (code === 0) resolve();
        else reject(httpError(502, `Failed to clear retained MQTT message${stderr ? `: ${stderr.trim()}` : ` (exit code ${code})`}`));
      });
    });

    res.json({ ok: true, topic });
  }));

  router.post('/watch/send-command', asyncHandler(async (req, res) => {
    const requestBody = req.body || {};
    const { table, value_group_id: valueGroupId, id, command } = requestBody;
    if (table !== 'dm_actors') {
      throw httpError(400, 'Actor commands can only be sent to dm_actors topics.');
    }
    if ([valueGroupId, id].some((part) => (typeof part !== 'string' && typeof part !== 'number') || String(part) === '' || /[\/# +\u0000]/.test(String(part)))) {
      throw httpError(400, 'A valid value_group_id and id are required.');
    }
    const commandId = Number(command);
    const allowedCommands = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 21, 40, 41, 42, 43, 44, 46, 47]);
    if (!Number.isInteger(commandId) || !allowedCommands.has(commandId)) {
      throw httpError(400, 'Unknown actor command.');
    }
    if (commandId === 9 && !Object.prototype.hasOwnProperty.call(requestBody, 'value')) {
      throw httpError(400, 'A value is required for ACTOR_SET_VALUE.');
    }
    if (!mqttConfig.host) {
      throw httpError(503, 'MQTT is not configured. Set mqtt.host in config.json.');
    }

    const topic = `osh/ac/${valueGroupId}/${id}`;
    const payloadData = { c: commandId, s: 'osh-webeditor', t: Date.now() };
    if (commandId === 9) payloadData.v = requestBody.value;
    const payload = JSON.stringify(payloadData);
    const args = ['-h', String(mqttConfig.host), '-p', String(mqttConfig.port), '-t', topic, '-q', '0', '-m', payload];
    if (mqttConfig.username) args.push('-u', String(mqttConfig.username));
    if (mqttConfig.password) args.push('-P', String(mqttConfig.password));

    await new Promise((resolve, reject) => {
      const client = spawn('mosquitto_pub', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      client.stderr.setEncoding('utf8');
      client.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-2048);
      });
      client.on('error', (err) => reject(httpError(503, `Unable to start mosquitto_pub: ${err.message}`)));
      client.on('close', (code) => {
        if (code === 0) resolve();
        else reject(httpError(502, `Failed to send actor command${stderr ? `: ${stderr.trim()}` : ` (exit code ${code})`}`));
      });
    });

    res.json({ ok: true, topic, command: commandId });
  }));

  router.get('/tables', asyncHandler(async (req, res) => {
    const tables = await schemaCache.tables();
    const names = new Set(tables.map((t) => t.name));

    const main = MAIN_TABLES.filter((n) => names.has(n)).map((name) => ({ name, main: true }));
    const missingMain = MAIN_TABLES.filter((n) => !names.has(n));
    // Tables merged into a combined view (e.g. dm_actors_shutter) are hidden.
    const others = [...names]
      .filter((n) => !MAIN_TABLES.includes(n) && !HIDDEN_TABLES.has(n))
      .sort()
      .map((name) => ({ name, main: false }));

    res.json({ tables: [...main, ...others], missingMain });
  }));

  router.get('/tables/:table/schema', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    res.json({
      table: meta.table,
      primaryKey: meta.primaryKey,
      columns: meta.columns.concat(meta.joinedColumns).map(publicColumn),
    });
  }));

  router.get('/tables/:table/row', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    let pk;
    try {
      pk = JSON.parse(req.query.pk || '');
    } catch (err) {
      throw httpError(400, 'Primary key must be provided as a JSON object.');
    }
    if (!pk || typeof pk !== 'object' || Array.isArray(pk)) {
      throw httpError(400, 'Primary key must be provided as a JSON object.');
    }
    const pkWhere = buildPkWhere(meta.primaryKey, meta.columns, pk);
    const where = meta.primaryKey.map((column, index) =>
      `base.${quoteIdent(column)} = $${index + 1}`
    ).join(' AND ');
    const selectList = ['base.*'].concat(meta.joinedColumns.map((column) => column.selectExpr)).join(', ');
    const result = await pool.query(
      `SELECT ${selectList} FROM ${buildFromClause(meta)} WHERE ${where} LIMIT 1`,
      pkWhere.vals
    );
    if (result.rowCount === 0) throw httpError(404, 'Row not found.');
    res.json({ row: result.rows[0] });
  }));

  router.get('/tables/:table/rows', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    const allColumns = meta.columns.concat(meta.joinedColumns);

    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 500);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    let orderCol = allColumns.find((c) => c.name === (meta.primaryKey[0] || allColumns[0].name));
    if (req.query.order) {
      const requested = allColumns.find((c) => c.name === req.query.order);
      if (requested) orderCol = requested;
    }
    const dir = String(req.query.dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC';

    const fromClause = buildFromClause(meta);
    const params = [];
    const whereParts = [];

    const q = String(req.query.q || '').trim();
    if (q) {
      params.push(`%${q}%`);
      whereParts.push('(' + allColumns.map((c) => `${c.whereExpr}::text ILIKE $1`).join(' OR ') + ')');
    }

    // Per-column quickfilters: f_<column>=<value> (exact match, NULL_FILTER for NULLs).
    for (const c of allColumns) {
      if (!c.quickfilter) continue;
      const raw = req.query[`f_${c.name}`];
      if (typeof raw !== 'string' || raw === '') continue;
      if (raw === NULL_FILTER) {
        whereParts.push(`${c.whereExpr} IS NULL`);
      } else {
        params.push(coerceValue(c, raw));
        whereParts.push(`${c.whereExpr} = $${params.length}`);
      }
    }

    const where = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total FROM ${fromClause} ${where}`,
      params
    );

    const selectList = ['base.*'].concat(meta.joinedColumns.map((c) => c.selectExpr)).join(', ');

    params.push(limit, offset);
    const rowsResult = await pool.query(
      `SELECT ${selectList} FROM ${fromClause} ${where}
        ORDER BY ${orderCol.whereExpr} ${dir}
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    res.json({
      rows: rowsResult.rows,
      total: countResult.rows[0].total,
      limit,
      offset,
      orderBy: orderCol.name,
      dir,
    });
  }));

  // Distinct values of a quickfilter column, used to populate the header dropdowns.
  router.get('/tables/:table/column-values/:column', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    const allColumns = meta.columns.concat(meta.joinedColumns);
    const column = allColumns.find((c) => c.name === req.params.column);
    if (!column) {
      throw httpError(404, `Unknown column: ${req.params.column}`);
    }
    if (!column.quickfilter) {
      throw httpError(400, `Column "${column.name}" does not support quickfilters.`);
    }
    const result = await pool.query(
      `SELECT DISTINCT ${column.whereExpr} AS v FROM ${buildFromClause(meta)} ORDER BY v LIMIT 500`
    );
    res.json({ values: result.rows.map((r) => r.v) });
  }));

  // Value/label pairs for a lookup column, used by the editor combobox.
  router.get('/tables/:table/lookup/:column', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    if (!meta.columns.some((c) => c.name === req.params.column)) {
      throw httpError(404, `Unknown column: ${req.params.column}`);
    }
    const lookup = lookupFor(meta.table, req.params.column);
    if (!lookup) {
      throw httpError(400, `Column "${req.params.column}" has no lookup.`);
    }
    const tables = await schemaCache.tables();
    if (!tables.some((t) => t.name === lookup.refTable)) {
      throw httpError(404, `Lookup table not found: ${lookup.refTable}`);
    }
    const result = await pool.query(
      `SELECT ${quoteIdent(lookup.refColumn)} AS value, ${quoteIdent(lookup.labelColumn)} AS label
         FROM ${quoteIdent(lookup.refTable)}
        ORDER BY ${quoteIdent(lookup.labelColumn)}
        LIMIT 1000`
    );
    res.json({ options: result.rows });
  }));

  router.get('/tables/:table/room-assignments', asyncHandler(async (req, res) => {
    const tableName = req.params.table;
    const assignment = ROOM_ASSIGNMENTS[tableName];
    if (!assignment) throw httpError(400, 'Room assignments are only available for dm_actors and dm_values.');

    const meta = await getTableMeta(tableName);
    const keyColumns = ['id', 'value_group_id'].map((name) => meta.columns.find((column) => column.name === name));
    if (keyColumns.some((column) => !column)) {
      throw httpError(500, `The ${tableName} table is missing required key columns.`);
    }
    const id = coerceValue(keyColumns[0], req.query.id);
    const valueGroupId = coerceValue(keyColumns[1], req.query.value_group_id);
    if (id === null || valueGroupId === null) {
      throw httpError(400, 'Both id and value_group_id are required.');
    }

    const [roomsResult, assignmentsResult] = await Promise.all([
      pool.query(`SELECT id, known_area_id FROM ${quoteIdent('dm_known_rooms')} ORDER BY id`),
      pool.query(
        `SELECT room_id FROM ${quoteIdent(assignment.table)}
          WHERE ${quoteIdent(assignment.itemColumn)} = $1 AND ${quoteIdent('value_group_id')} = $2
          ORDER BY ${quoteIdent('room_id')}`,
        [id, valueGroupId]
      ),
    ]);
    res.json({
      rooms: roomsResult.rows,
      assignedRoomIds: assignmentsResult.rows.map((row) => row.room_id),
    });
  }));

  router.post('/tables/:table/room-assignments', asyncHandler(async (req, res) => {
    const tableName = req.params.table;
    const assignment = ROOM_ASSIGNMENTS[tableName];
    if (!assignment) throw httpError(400, 'Room assignments are only available for dm_actors and dm_values.');

    const meta = await getTableMeta(tableName);
    const keyColumns = ['id', 'value_group_id'].map((name) => meta.columns.find((column) => column.name === name));
    if (keyColumns.some((column) => !column)) {
      throw httpError(500, `The ${tableName} table is missing required key columns.`);
    }
    const { id: rawId, value_group_id: rawValueGroupId, room_id: rawRoomId } = req.body || {};
    const id = coerceValue(keyColumns[0], rawId);
    const valueGroupId = coerceValue(keyColumns[1], rawValueGroupId);
    const roomColumn = (await schemaCache.columns('dm_known_rooms')).find((column) => column.name === 'id');
    if (!roomColumn) throw httpError(500, 'The dm_known_rooms table is missing its id column.');
    const roomId = coerceValue(roomColumn, rawRoomId);
    if (id === null || valueGroupId === null || roomId === null) {
      throw httpError(400, 'id, value_group_id, and room_id are required.');
    }

    const mappingColumns = await schemaCache.columns(assignment.table);
    const orderColumn = mappingColumns.find((column) => column.name === 'order_index');
    const columns = ['room_id', assignment.itemColumn, 'value_group_id'];
    const values = [roomId, id, valueGroupId];
    if (orderColumn && !orderColumn.nullable && orderColumn.default === null) {
      const orderResult = await pool.query(
        `SELECT COALESCE(MAX(${quoteIdent('order_index')}), 0) + 1 AS next_order
           FROM ${quoteIdent(assignment.table)} WHERE ${quoteIdent('room_id')} = $1`,
        [roomId]
      );
      columns.push('order_index');
      values.push(orderResult.rows[0].next_order);
    }

    try {
      const assignmentRow = await withVersionedTransaction(async (client) => {
        const placeholders = values.map((_, index) => `$${index + 1}`);
        const result = await client.query(
          `INSERT INTO ${quoteIdent(assignment.table)} (${columns.map(quoteIdent).join(', ')})
           VALUES (${placeholders.join(', ')}) RETURNING *`,
          values
        );
        return { value: result.rows[0], changed: true };
      });
      res.status(201).json({ assignment: assignmentRow });
    } catch (err) {
      if (err.code === '23505') {
        throw httpError(409, 'This item is already assigned to that room.');
      }
      throw err;
    }
  }));

  router.delete('/tables/:table/room-assignments', asyncHandler(async (req, res) => {
    const tableName = req.params.table;
    const assignment = ROOM_ASSIGNMENTS[tableName];
    if (!assignment) throw httpError(400, 'Room assignments are only available for dm_actors and dm_values.');

    const meta = await getTableMeta(tableName);
    const keyColumns = ['id', 'value_group_id'].map((name) => meta.columns.find((column) => column.name === name));
    if (keyColumns.some((column) => !column)) {
      throw httpError(500, `The ${tableName} table is missing required key columns.`);
    }
    const { id: rawId, value_group_id: rawValueGroupId, room_id: rawRoomId } = req.body || {};
    const id = coerceValue(keyColumns[0], rawId);
    const valueGroupId = coerceValue(keyColumns[1], rawValueGroupId);
    const roomColumn = (await schemaCache.columns('dm_known_rooms')).find((column) => column.name === 'id');
    if (!roomColumn) throw httpError(500, 'The dm_known_rooms table is missing its id column.');
    const roomId = coerceValue(roomColumn, rawRoomId);
    if (id === null || valueGroupId === null || roomId === null) {
      throw httpError(400, 'id, value_group_id, and room_id are required.');
    }

    const removed = await withVersionedTransaction(async (client) => {
      const result = await client.query(
        `DELETE FROM ${quoteIdent(assignment.table)}
          WHERE ${quoteIdent('room_id')} = $1
            AND ${quoteIdent(assignment.itemColumn)} = $2
            AND ${quoteIdent('value_group_id')} = $3`,
        [roomId, id, valueGroupId]
      );
      if (result.rowCount === 0) throw httpError(404, 'Room assignment not found.');
      return { value: result.rowCount, changed: true };
    });
    res.json({ removed });
  }));

  router.post('/tables/:table/rows', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    const { table, columns } = meta;
    const values = (req.body && req.body.values) || {};

    const subtypeValues = splitSubtypeValues(meta, values);

    const cols = [];
    const vals = [];
    const placeholders = [];
    for (const column of columns) {
      if (Object.prototype.hasOwnProperty.call(values, column.name)) {
        cols.push(quoteIdent(column.name));
        vals.push(coerceValue(column, values[column.name]));
        placeholders.push(`$${vals.length}`);
      }
    }
    if (cols.length === 0) {
      throw httpError(400, 'No values provided.');
    }

    if (Object.keys(subtypeValues).length === 0) {
      const row = await withVersionedTransaction(async (client) => {
        const result = await client.query(
          `INSERT INTO ${quoteIdent(table)} (${cols.join(', ')})
           VALUES (${placeholders.join(', ')}) RETURNING *`,
          vals
        );
        if (table === 'dm_actors') {
          await validateAudioReferences(client, result.rows[0], {});
        }
        return { value: result.rows[0], changed: true };
      });
      res.status(201).json({ row });
      return;
    }

    // Combined view: insert the base row and its subtype rows in one transaction.
    const row = await withVersionedTransaction(async (client) => {
      const result = await client.query(
        `INSERT INTO ${quoteIdent(table)} (${cols.join(', ')})
         VALUES (${placeholders.join(', ')}) RETURNING *`,
        vals
      );
      const row = result.rows[0];
      if (table === 'dm_actors') {
        await validateAudioReferences(client, row, subtypeValues.dm_actors_audio || {});
      }
      for (const [joinTable, subVals] of Object.entries(subtypeValues)) {
        const join = meta.joins.find((j) => j.table === joinTable);
        await writeSubtypeRow(client, meta, join, row, subVals, row.class_type, false);
      }
      return { value: row, changed: true };
    });
    res.status(201).json({ row });
  }));

  router.put('/tables/:table/rows', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    const { table, columns, primaryKey } = meta;
    const { pk, values } = req.body || {};

    const set = [];
    const vals = [];
    for (const column of columns) {
      if (primaryKey.includes(column.name) && !column.editablePk) continue; // PK columns are immutable here
      if (values && Object.prototype.hasOwnProperty.call(values, column.name)) {
        vals.push(coerceValue(column, values[column.name]));
        set.push(`${quoteIdent(column.name)} = $${vals.length}`);
      }
    }

    const subtypeValues = splitSubtypeValues(meta, values);
    const pkWhere = buildPkWhere(primaryKey, columns, pk);
    const editableColumns = new Map(
      meta.columns.concat(meta.joinedColumns).map((column) => [column.name, column])
    );
    const currentRowWhere = primaryKey
      .map((column, index) => `base.${quoteIdent(column)} = $${index + 1}`)
      .join(' AND ');

    async function hasVersionedChanges(client) {
      const currentResult = await client.query(
        `SELECT ${meta.columns.concat(meta.joinedColumns).map((column) => column.selectExpr).join(', ')}
           FROM ${buildFromClause(meta)}
          WHERE ${currentRowWhere}`,
        pkWhere.vals
      );
      if (currentResult.rowCount === 0) {
        throw httpError(404, 'Row not found (it may have been deleted or the primary key changed).');
      }
      const currentRow = currentResult.rows[0];
      return Object.entries(values || {}).some(([name, value]) => {
        const column = editableColumns.get(name);
        if (
          !column ||
          (primaryKey.includes(name) && !column.editablePk) ||
          (column.sourceName || column.name) === 'comment'
        ) {
          return false;
        }
        return !valuesEqual(
          coerceValue(column, currentRow[name]),
          coerceValue(column, value)
        );
      });
    }

    // New composite key after applying editablePk values (keySource for subtype writes).
    const newKey = {};
    for (const k of primaryKey) {
      const isSettable = meta.columns.find((c) => c.name === k && c.editablePk);
      newKey[k] = isSettable && values && Object.prototype.hasOwnProperty.call(values, k)
        ? values[k]
        : pk[k];
    }
    const keyChanged = primaryKey.some((k) => String(newKey[k]) !== String(pk[k]));

    if (meta.joins.length === 0) {
      if (set.length === 0) {
        throw httpError(400, 'No values provided.');
      }
      // Shift the $n placeholders of the PK clause behind the SET values.
      const pkClause = shiftPlaceholders(pkWhere.where, vals.length);
      const row = await withVersionedTransaction(async (client) => {
        const versionedChanges = await hasVersionedChanges(client);
        const result = await client.query(
          `UPDATE ${quoteIdent(table)} SET ${set.join(', ')} WHERE ${pkClause} RETURNING *`,
          vals.concat(pkWhere.vals)
        );
        if (result.rowCount === 0) {
          throw httpError(404, 'Row not found (it may have been deleted or the primary key changed).');
        }
        return { value: result.rows[0], changed: versionedChanges };
      });
      res.json({ row });
      return;
    }

    // Combined view: update base row + subtype rows in one transaction.
    const row = await withVersionedTransaction(async (client) => {
      const versionedChanges = await hasVersionedChanges(client);

      if (table === 'dm_actors') {
        const existing = await client.query(
          `SELECT * FROM ${quoteIdent(table)} WHERE ${pkWhere.where}`,
          pkWhere.vals
        );
        if (existing.rowCount === 0) {
          throw httpError(404, 'Row not found (it may have been deleted or the primary key changed).');
        }
        const actor = { ...existing.rows[0] };
        for (const column of columns) {
          if (values && Object.prototype.hasOwnProperty.call(values, column.name)) {
            actor[column.name] = coerceValue(column, values[column.name]);
          }
        }
        if (actor.class_type === 'AudioPlaybackActor') {
          const audioJoin = meta.joins.find((join) => join.table === 'dm_actors_audio');
          if (!audioJoin) throw httpError(404, 'Required table not found: dm_actors_audio');
          const audioRow = await client.query(
            `SELECT * FROM ${quoteIdent('dm_actors_audio')}
              WHERE ${quoteIdent('id')} = $1 AND ${quoteIdent('value_group_id')} = $2`,
            [existing.rows[0].id, existing.rows[0].value_group_id]
          );
          const audioValues = {
            ...(audioRow.rows[0] || {}),
            ...(subtypeValues.dm_actors_audio || {}),
          };
          const changedReferences = Object.keys(AUDIO_REFERENCE_TYPES).filter((field) => {
            const previous = audioRow.rows[0]?.[field];
            const next = audioValues[field];
            if ((previous === null || previous === undefined) &&
                (next === null || next === undefined)) {
              return false;
            }
            if (previous === null || previous === undefined || next === null || next === undefined) {
              return true;
            }
            return String(previous) !== String(next);
          });
          if (changedReferences.length > 0) {
            await validateAudioReferences(client, actor, audioValues, changedReferences);
          }
        }
      }
      let row;
      let changed = false;
      if (set.length > 0) {
        // Update the base row first. Subtype tables reference the base key with
        // ON UPDATE CASCADE, so a key change re-keys their rows automatically
        // (manual child-first re-keying would fail FK validation).
        const pkClause = shiftPlaceholders(pkWhere.where, vals.length);
        const result = await client.query(
          `UPDATE ${quoteIdent(table)} SET ${set.join(', ')} WHERE ${pkClause} RETURNING *`,
          vals.concat(pkWhere.vals)
        );
        if (result.rowCount === 0) {
          throw httpError(404, 'Row not found (it may have been deleted or the primary key changed).');
        }
        row = result.rows[0];
        changed = true;
      } else {
        const result = await client.query(
          `SELECT * FROM ${quoteIdent(table)} WHERE ${pkWhere.where}`,
          pkWhere.vals
        );
        if (result.rowCount === 0) {
          throw httpError(404, 'Row not found (it may have been deleted or the primary key changed).');
        }
        row = result.rows[0];
      }
      // Subtype values are only valid for the matching class_type and are
      // upserted against the (possibly re-keyed) composite key.
      for (const [joinTable, subVals] of Object.entries(subtypeValues)) {
        const join = meta.joins.find((j) => j.table === joinTable);
        changed = await writeSubtypeRow(client, meta, join, newKey, subVals, row.class_type, true) || changed;
      }
      return { value: row, changed: changed && versionedChanges };
    }).catch((err) => {
      if (err.code === '23505') {
        throw httpError(409, `A row with this key already exists: ${err.detail || err.message}`);
      }
      throw err;
    });
    res.json({ row });
  }));

  router.delete('/tables/:table/rows', asyncHandler(async (req, res) => {
    const meta = await getTableMeta(req.params.table);
    const { table, columns, primaryKey } = meta;
    const { pk } = req.body || {};
    const pkWhere = buildPkWhere(primaryKey, columns, pk);

    if (meta.joins.length === 0) {
      const deleted = await withVersionedTransaction(async (client) => {
        const result = await client.query(
          `DELETE FROM ${quoteIdent(table)} WHERE ${pkWhere.where}`,
          pkWhere.vals
        );
        if (result.rowCount === 0) {
          throw httpError(404, 'Row not found.');
        }
        return { value: result.rowCount, changed: true };
      });
      res.json({ deleted });
      return;
    }

    // Combined view: subtype rows hold FK references to the base row,
    // so delete them first in one transaction.
    const deleted = await withVersionedTransaction(async (client) => {
      let deleted = 0;
      for (const join of meta.joins) {
        const where = join.joinKeys.map((k, i) => `${quoteIdent(k)} = $${i + 1}`).join(' AND ');
        const keyVals = join.joinKeys.map((k) => {
          const baseCol = meta.columns.find((c) => c.name === k);
          return coerceValue(baseCol, pk[k]);
        });
        const r = await client.query(
          `DELETE FROM ${quoteIdent(join.table)} WHERE ${where}`,
          keyVals
        );
        deleted += r.rowCount;
      }
      const result = await client.query(
        `DELETE FROM ${quoteIdent(table)} WHERE ${pkWhere.where}`,
        pkWhere.vals
      );
      if (result.rowCount === 0) {
        throw httpError(404, 'Row not found.');
      }
      deleted += result.rowCount;
      return { value: deleted, changed: true };
    });
    res.json({ deleted });
  }));

  router.post('/schema/refresh', asyncHandler(async (req, res) => {
    schemaCache.invalidate();
    res.json({ ok: true });
  }));

  // Error handler for this router.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) {
      console.error(err);
    }
    res.status(status).json({ error: err.message || 'Internal server error' });
  });

  return router;
}

module.exports = { createApiRouter, MAIN_TABLES };
