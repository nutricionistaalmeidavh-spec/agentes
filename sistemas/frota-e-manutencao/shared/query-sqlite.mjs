import { assertCollection, assertField, assertWhere } from './query.mjs';
import { RECORD_INDEXES } from './record-indexes.mjs';

const TABLE = '__artisys_records';
const HISTORY = '__artisys_record_history';
// O texto precisa ser idêntico ao do índice para o SQLite usá-lo. Campos passam por assertField.
const expression = (field) => {
  assertField(field);
  if (field === '$id') return 'id';
  if (field === '$version') return 'version';
  return `json_extract(payload_json,'$.${field}')`;
};
const scope = (collection) => `collection='${assertCollection(collection)}' AND deleted_at IS NULL`;
/**
 * Escolhe o índice pela forma da consulta. O planejador depende de estatísticas que, num banco criado
 * vazio, ficam desatualizadas e o levam a abrir todos os documentos da coleção.
 */
function chooseIndex(collection, { where = [], orderBy, groupBy = [], read = [] }) {
  const operators = new Map();
  for (const [field, operator] of where) operators.set(field, operators.get(field) ?? operator);
  const score = ({ fields, covering }) => {
    let points = 0,
      position = 0;
    while (['eq', 'in', 'empty'].includes(operators.get(fields[position]))) {
      position++;
      points += 2;
    }
    const next = fields[position];
    if (next && operators.has(next)) points++;
    else if (next && (next === orderBy || next === groupBy[0])) points++;
    else if (covering && !where.length && read.length && read.every((f) => fields.includes(f))) points++;
    return points;
  };
  let best = null,
    most = 0;
  for (const index of RECORD_INDEXES) {
    if (index.collection !== collection) continue;
    const points = score(index);
    if (points > most) [best, most] = [index, points];
  }
  return best ? `${TABLE} INDEXED BY idx_artisys_q_${best.name}` : TABLE;
}
const SQL_OPERATORS = { eq: '=', gte: '>=', lte: '<=', gt: '>' };

/** Índices parciais por coleção. São dados derivados: apagar e recriar não altera nenhum registro. */
export function ensureRecordIndexes(db) {
  const wanted = new Map(
    RECORD_INDEXES.map(({ name, collection, fields, covering }) => {
      const columns = [...fields.map(expression), ...(covering ? ['deleted_at', 'collection'] : [])].join(',');
      return [
        `idx_artisys_q_${name}`,
        `CREATE INDEX idx_artisys_q_${name} ON ${TABLE}(${columns}) WHERE ${scope(collection)}`,
      ];
    }),
  );
  const existing = new Map(
    db
      .prepare(
        "SELECT name,sql FROM sqlite_master WHERE type='index' AND name LIKE 'idx\\_artisys\\_q\\_%' ESCAPE '\\'",
      )
      .all()
      .map((r) => [r.name, r.sql]),
  );
  const obsolete = [...existing].filter(([name, sql]) => wanted.get(name) !== sql).map(([name]) => name);
  const missing = [...wanted].filter(([name, sql]) => existing.get(name) !== sql).map(([, sql]) => sql);
  if (!obsolete.length && !missing.length) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const name of obsolete) db.exec(`DROP INDEX ${name}`);
    for (const sql of missing) db.exec(sql);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function sqliteQueries(db, { toRecord, transaction, now }) {
  const prepared = new Map();
  const prepare = (sql) => {
    let statement = prepared.get(sql);
    if (!statement) {
      if (prepared.size >= 200) prepared.clear();
      statement = db.prepare(sql);
      prepared.set(sql, statement);
    }
    return statement;
  };
  function filter(collection, where) {
    const parts = [scope(collection)],
      args = [];
    for (const [field, operator, value] of assertWhere(where)) {
      const target = expression(field);
      if (operator === 'empty') parts.push(`${target} IS NULL`);
      else if (operator === 'in') {
        // Listas longas viram um único parâmetro para não estourar o limite de variáveis.
        if (value.length > 20) {
          parts.push(`${target} IN (SELECT value FROM json_each(?))`);
          args.push(JSON.stringify(value));
        } else {
          parts.push(value.length ? `${target} IN (${value.map(() => '?').join(',')})` : '0');
          args.push(...value);
        }
      } else {
        parts.push(`${target}${SQL_OPERATORS[operator]}?`);
        args.push(typeof value === 'boolean' ? Number(value) : value);
      }
    }
    return { sql: parts.join(' AND '), args };
  }
  const columns = (fields) => fields.map((f, i) => `${expression(f)} AS c${i}`).join(',');

  return {
    async select(collection, { fields, omit = [], where, orderBy, desc = false, limit } = {}) {
      const { sql, args } = filter(collection, where);
      const order = orderBy ? `${expression(orderBy)}${desc ? ' DESC' : ''},id` : 'id';
      // Conteúdo volumoso (arquivos em base64) sai no próprio SQL, sem trafegar pelo processo.
      const record = omit.length
        ? `collection,id,json_remove(payload_json,${omit.map((f) => `'$.${assertField(f)}'`).join(',')}) AS payload_json,` +
          'version,created_at,updated_at,deleted_at'
        : '*';
      const query =
        `SELECT ${fields ? columns(fields) : record} FROM ${chooseIndex(collection, { where, orderBy })} WHERE ${sql} ORDER BY ${order}` +
        (limit != null ? ` LIMIT ${Math.max(0, Math.floor(limit))}` : '');
      const found = prepare(query).all(...args);
      if (!fields) return found.map(toRecord);
      return found.map((r) => {
        const result = {};
        for (let i = 0; i < fields.length; i++) result[fields[i]] = r['c' + i];
        return result;
      });
    },
    async aggregate(collection, { groupBy = [], sum = [], max = [], where } = {}) {
      const { sql, args } = filter(collection, where);
      const selected = [
        'COUNT(*) AS n',
        ...groupBy.map((f, i) => `${expression(f)} AS g${i}`),
        ...sum.map((f, i) => `SUM(${expression(f)}) AS s${i}`),
        ...max.map((f, i) => `MAX(${expression(f)}) AS m${i}`),
      ];
      const query =
        `SELECT ${selected.join(',')} FROM ${chooseIndex(collection, { where, groupBy, read: [...sum, ...max, ...groupBy] })} WHERE ${sql}` +
        (groupBy.length ? ` GROUP BY ${groupBy.map(expression).join(',')}` : '');
      return prepare(query)
        .all(...args)
        .map((r) => ({
          count: Number(r.n),
          ...Object.fromEntries(groupBy.map((f, i) => [f, r['g' + i]])),
          sum: Object.fromEntries(sum.map((f, i) => [f, Number(r['s' + i] ?? 0)])),
          max: Object.fromEntries(max.map((f, i) => [f, r['m' + i] ?? null])),
        }));
    },
    async latest(collection, { partition, by, where } = {}) {
      const { sql, args } = filter(collection, where);
      const source = chooseIndex(collection, { where, groupBy: partition });
      const keys = partition.map(expression),
        value = expression(by);
      const query =
        `WITH newest AS MATERIALIZED (SELECT ${keys.map((k, i) => `${k} AS k${i}`).join(',')},MAX(${value}) AS v ` +
        `FROM ${source} WHERE ${sql} GROUP BY ${keys.join(',')}) ` +
        `SELECT r.* FROM newest CROSS JOIN ${source.replace(TABLE, TABLE + ' AS r')} WHERE ${sql} AND ` +
        `${keys.map((k, i) => `${k}=k${i}`).join(' AND ')} AND ${value}=v ORDER BY r.id`;
      return prepare(query)
        .all(...args, ...args)
        .map(toRecord);
    },
    async selectHistory(collection, { fields }) {
      return prepare(
        `SELECT h.id AS rid,${columns(fields).replaceAll('payload_json', 'h.payload_json')} FROM ${HISTORY} AS h ` +
          `JOIN ${TABLE} AS r ON r.collection=h.collection AND r.id=h.id AND r.deleted_at IS NULL ` +
          `WHERE h.collection='${assertCollection(collection)}' ORDER BY h.id,h.sequence`,
      )
        .all()
        .map((r) => ({ $id: r.rid, ...Object.fromEntries(fields.map((f, i) => [f, r['c' + i]])) }));
    },
    /** Estado efêmero de telemetria: grava o lote em uma transação, sem histórico de versões. */
    async putMany(collection, items) {
      if (!items.length) return;
      transaction(() => {
        const at = now(),
          upsert = prepare(
            `INSERT INTO ${TABLE} VALUES(?,?,?,1,?,?,NULL) ON CONFLICT(collection,id) DO UPDATE SET ` +
              'payload_json=excluded.payload_json,version=version+1,updated_at=excluded.updated_at,deleted_at=NULL',
          );
        for (const { id, payload } of items)
          upsert.run(assertCollection(collection), String(id), JSON.stringify(payload), at, at);
      });
    },
    /** Uso em testes e diagnóstico: plano do SQLite para a última forma de cada consulta preparada. */
    async queryPlans() {
      return [...prepared.keys()]
        .filter((sql) => sql.startsWith('SELECT') || sql.startsWith('WITH'))
        .map((sql) => ({
          sql,
          plan: db
            .prepare('EXPLAIN QUERY PLAN ' + sql)
            .all(...Array.from(sql.matchAll(/\?/g), () => null))
            .map((r) => r.detail),
        }));
    },
  };
}
