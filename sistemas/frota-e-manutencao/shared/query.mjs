// Consultas sobre coleções de documentos.
//
// O SQLite resolve tudo com índices por expressão (ver record-indexes.mjs). Persistências sem
// suporte nativo, como o IndexedDB do navegador, usam a implementação equivalente em memória.
//
// Campos: caminho simples no documento ("metadata.occurredAt") ou as colunas "$id" e "$version".
// Condições: [campo, operador, valor], combinadas com E. Nulo nunca satisfaz uma comparação.

const FIELD = /^(?:\$id|\$version|[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*)$/;
const COLLECTION = /^[a-z][a-z0-9:.-]*$/;
const OPERATORS = new Set(['eq', 'in', 'gte', 'lte', 'gt', 'empty']);

export function assertField(field) {
  if (typeof field !== 'string' || !FIELD.test(field)) throw new TypeError('Campo de consulta inválido.');
  return field;
}
export function assertCollection(collection) {
  if (typeof collection !== 'string' || !COLLECTION.test(collection)) throw new TypeError('Coleção inválida.');
  return collection;
}
export function assertWhere(where = []) {
  for (const [field, operator, value] of where) {
    assertField(field);
    if (!OPERATORS.has(operator)) throw new TypeError('Operador de consulta inválido.');
    if (operator === 'in' && !Array.isArray(value)) throw new TypeError('Lista de valores obrigatória.');
  }
  return where;
}

const valueOf = (record, field) => {
  if (field === '$id') return record.id;
  if (field === '$version') return record.version;
  return field.split('.').reduce((value, key) => value?.[key], record.payload) ?? null;
};
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const comparable = (a, b) => a !== null && typeof a === typeof b;
const tests = {
  eq: (a, b) => a === b,
  in: (a, list) => a !== null && list.includes(a),
  gte: (a, b) => comparable(a, b) && a >= b,
  lte: (a, b) => comparable(a, b) && a <= b,
  gt: (a, b) => comparable(a, b) && a > b,
  empty: (a) => a === null,
};
const matches = (record, where) => where.every(([field, op, value]) => tests[op](valueOf(record, field), value));
const keyOf = (record, fields) => JSON.stringify(fields.map((field) => valueOf(record, field)));

function memoryQueries(persistence) {
  const find = async (collection, where) =>
    (await persistence.listRecords(assertCollection(collection))).filter((r) => matches(r, assertWhere(where)));
  return {
    async select(collection, { fields, omit = [], where, orderBy, desc = false, limit } = {}) {
      let found = await find(collection, where);
      if (orderBy) {
        const sign = desc ? -1 : 1;
        found = [...found].sort((a, b) => sign * compare(valueOf(a, orderBy), valueOf(b, orderBy)));
      }
      if (limit != null) found = found.slice(0, limit);
      if (fields) return found.map((r) => Object.fromEntries(fields.map((f) => [assertField(f), valueOf(r, f)])));
      if (!omit.length) return found;
      return found.map((r) => {
        const payload = { ...r.payload };
        for (const f of omit) delete payload[f];
        return { ...r, payload };
      });
    },
    async aggregate(collection, { groupBy = [], sum = [], max = [], where } = {}) {
      const groups = new Map();
      for (const record of await find(collection, where)) {
        const key = keyOf(record, groupBy);
        let group = groups.get(key);
        if (!group) {
          group = { count: 0, sum: {}, max: {} };
          for (const f of groupBy) group[f] = valueOf(record, f);
          for (const f of sum) group.sum[f] = 0;
          for (const f of max) group.max[f] = null;
          groups.set(key, group);
        }
        group.count++;
        for (const f of sum) group.sum[f] += Number(valueOf(record, f) ?? 0);
        for (const f of max) {
          const value = valueOf(record, f);
          if (value !== null && (group.max[f] === null || value > group.max[f])) group.max[f] = value;
        }
      }
      if (!groupBy.length && !groups.size) {
        const zero = (list, value) => Object.fromEntries(list.map((f) => [f, value]));
        return [{ count: 0, sum: zero(sum, 0), max: zero(max, null) }];
      }
      return [...groups.values()];
    },
    async latest(collection, { partition, by, where } = {}) {
      const newest = new Map();
      for (const record of await find(collection, where)) {
        const value = valueOf(record, by);
        if (value === null) continue;
        const key = keyOf(record, partition),
          current = newest.get(key);
        if (!current || value > current.value) newest.set(key, { value, records: [record] });
        else if (value === current.value) current.records.push(record);
      }
      return [...newest.values()].flatMap((x) => x.records).sort((a, b) => compare(a.id, b.id));
    },
    async selectHistory(collection, { fields }) {
      const result = [];
      for (const { id } of await persistence.listRecords(assertCollection(collection)))
        for (const entry of await persistence.recordHistory(collection, id))
          result.push({ $id: id, ...Object.fromEntries(fields.map((f) => [f, valueOf(entry, assertField(f))])) });
      return result;
    },
    async putMany(collection, items) {
      for (const { id, payload } of items) {
        const expectedVersion = (await persistence.getRecord(collection, id))?.version ?? 0;
        await persistence.putRecord(collection, id, payload, { expectedVersion });
      }
    },
  };
}

/** Consultas nativas quando existem; caso contrário, o equivalente em memória. */
export function createQueries(persistence) {
  const fallback = memoryQueries(persistence);
  return Object.freeze(
    Object.fromEntries(
      Object.keys(fallback).map((name) => [
        name,
        typeof persistence[name] === 'function' ? (...args) => persistence[name](...args) : fallback[name],
      ]),
    ),
  );
}
