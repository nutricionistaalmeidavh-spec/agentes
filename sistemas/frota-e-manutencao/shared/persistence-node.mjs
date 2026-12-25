import { pageOptions, searchRows } from '../src/ux-performance.js';
import { ensureRecordIndexes, sqliteQueries } from './query-sqlite.mjs';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const now = () => new Date().toISOString(),
  sha = (s) => createHash('sha256').update(s).digest('hex'),
  schema = `CREATE TABLE IF NOT EXISTS __artisys_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE IF NOT EXISTS __artisys_migrations(id TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS __artisys_records(collection TEXT NOT NULL,id TEXT NOT NULL,payload_json TEXT NOT NULL,version INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,deleted_at TEXT,PRIMARY KEY(collection,id));CREATE TABLE IF NOT EXISTS __artisys_record_history(sequence INTEGER PRIMARY KEY AUTOINCREMENT,collection TEXT NOT NULL,id TEXT NOT NULL,operation TEXT NOT NULL,version INTEGER NOT NULL,payload_json TEXT NOT NULL,occurred_at TEXT NOT NULL);`;
export async function loadSqlMigrations(sources = []) {
  const out = [];
  for (const s of sources)
    for (const n of (await readdir(s.dir)).filter((x) => x.endsWith('.sql')).sort())
      out.push({ id: `${s.namespace}/${n}`, sql: await readFile(join(s.dir, n), 'utf8') });
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
const row = (r) =>
  r
    ? {
        collection: r.collection,
        id: r.id,
        payload: JSON.parse(r.payload_json),
        version: Number(r.version),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        deletedAt: r.deleted_at ?? null,
      }
    : null;
export async function openProductPersistence({ dbPath, productId, migrations = [], getActor = () => null }) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(schema);
  if (
    !db
      .prepare('PRAGMA table_info(__artisys_record_history)')
      .all()
      .some((c) => c.name === 'actor_json')
  )
    db.exec('ALTER TABLE __artisys_record_history ADD COLUMN actor_json TEXT');
  const author = () => JSON.stringify(getActor() ?? { username: 'system', roles: [], origin: 'system' });
  db.exec(
    'CREATE TABLE IF NOT EXISTS __artisys_audit(sequence INTEGER PRIMARY KEY AUTOINCREMENT,collection TEXT NOT NULL,id TEXT NOT NULL,operation TEXT NOT NULL,version INTEGER NOT NULL,actor_json TEXT NOT NULL,occurred_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_artisys_audit_collection ON __artisys_audit(collection,sequence);',
  );
  const audit = (c, id, op, v, at) =>
    db
      .prepare(
        'INSERT INTO __artisys_audit(collection,id,operation,version,actor_json,occurred_at) VALUES(?,?,?,?,?,?)',
      )
      .run(c, id, op, v, author(), at);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_artisys_records_active ON __artisys_records(collection,id) WHERE deleted_at IS NULL; CREATE INDEX IF NOT EXISTS idx_artisys_history_record ON __artisys_record_history(collection,id,sequence);',
  );
  db.function('artisys_search', { deterministic: true }, (json, query) => {
    try {
      return searchRows([{ payload: JSON.parse(json) }], query).length;
    } catch {
      return 0;
    }
  });
  const pr = db.prepare("SELECT value FROM __artisys_meta WHERE key='product_id'").get();
  if (pr && pr.value !== productId) throw new Error(`Database belongs to product ${pr.value}, not ${productId}.`);
  if (!pr) db.prepare("INSERT INTO __artisys_meta(key,value) VALUES('product_id',?)").run(productId);
  for (const m of migrations) {
    const d = sha(m.sql),
      a = db.prepare('SELECT checksum FROM __artisys_migrations WHERE id=?').get(m.id);
    if (a) {
      if (a.checksum !== d) throw new Error(`Migration checksum mismatch for ${m.id}.`);
      continue;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO __artisys_migrations VALUES(?,?,?)').run(m.id, d, now());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  ensureRecordIndexes(db);
  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };
  const api = {
    ...sqliteQueries(db, { toRecord: row, transaction, now }),
    async putRecord(c, id, p, { expectedVersion } = {}) {
      return transaction(() => {
        const cur = db.prepare('SELECT * FROM __artisys_records WHERE collection=? AND id=?').get(c, id),
          v = cur ? Number(cur.version) : 0;
        if (expectedVersion !== undefined && expectedVersion !== v) throw new Error('Version conflict.');
        const at = now(),
          nv = v + 1,
          j = JSON.stringify(p);
        if (cur)
          db.prepare(
            'UPDATE __artisys_records SET payload_json=?,version=?,updated_at=?,deleted_at=NULL WHERE collection=? AND id=?',
          ).run(j, nv, at, c, id);
        else db.prepare('INSERT INTO __artisys_records VALUES(?,?,?,?,?,?,NULL)').run(c, id, j, nv, at, at);
        db.prepare(
          'INSERT INTO __artisys_record_history(collection,id,operation,version,payload_json,occurred_at,actor_json) VALUES(?,?,?,?,?,?,?)',
        ).run(c, id, cur ? 'update' : 'create', nv, j, at, author());
        audit(c, id, cur ? 'update' : 'create', nv, at);
        return row(db.prepare('SELECT * FROM __artisys_records WHERE collection=? AND id=?').get(c, id));
      });
    },
    async getRecord(c, id, { includeDeleted = false } = {}) {
      const r = row(db.prepare('SELECT * FROM __artisys_records WHERE collection=? AND id=?').get(c, id));
      return !r || (!includeDeleted && r.deletedAt) ? null : r;
    },
    async listRecords(c, { includeDeleted = false } = {}) {
      return db
        .prepare(
          includeDeleted
            ? 'SELECT * FROM __artisys_records WHERE collection=? ORDER BY id'
            : 'SELECT * FROM __artisys_records WHERE collection=? AND deleted_at IS NULL ORDER BY id',
        )
        .all(c)
        .map(row);
    },
    async pageRecords(c, options = {}) {
      const { limit, offset, search } = pageOptions(options),
        where = 'collection=? AND deleted_at IS NULL' + (search ? ' AND artisys_search(payload_json,?)=1' : ''),
        args = search ? [c, search] : [c];
      const total = Number(db.prepare('SELECT COUNT(*) AS n FROM __artisys_records WHERE ' + where).get(...args).n),
        effectiveOffset = Math.min(offset, Math.max(0, Math.floor((total - 1) / limit) * limit));
      return {
        rows: db
          .prepare('SELECT * FROM __artisys_records WHERE ' + where + ' ORDER BY id LIMIT ? OFFSET ?')
          .all(...args, limit, effectiveOffset)
          .map(row),
        total,
        offset: effectiveOffset,
        limit,
      };
    },
    async listCollections({ includeDeleted = false } = {}) {
      return db
        .prepare(
          includeDeleted
            ? 'SELECT DISTINCT collection FROM __artisys_records ORDER BY collection'
            : 'SELECT DISTINCT collection FROM __artisys_records WHERE deleted_at IS NULL ORDER BY collection',
        )
        .all()
        .map((r) => r.collection);
    },
    async softDeleteRecord(c, id, { expectedVersion } = {}) {
      return transaction(() => {
        const r = row(
          db.prepare('SELECT * FROM __artisys_records WHERE collection=? AND id=? AND deleted_at IS NULL').get(c, id),
        );
        if (!r) throw new Error('not found');
        if (expectedVersion !== undefined && expectedVersion !== r.version) throw new Error('Version conflict.');
        const at = now(),
          nv = r.version + 1;
        db.prepare('UPDATE __artisys_records SET version=?,updated_at=?,deleted_at=? WHERE collection=? AND id=?').run(
          nv,
          at,
          at,
          c,
          id,
        );
        db.prepare(
          "INSERT INTO __artisys_record_history(collection,id,operation,version,payload_json,occurred_at,actor_json) VALUES(?,?,'delete',?,?,?,?)",
        ).run(c, id, nv, JSON.stringify(r.payload), at, author());
        audit(c, id, 'delete', nv, at);
        return row(db.prepare('SELECT * FROM __artisys_records WHERE collection=? AND id=?').get(c, id));
      });
    },
    async purgeRecord(c, id, { expectedVersion } = {}) {
      return transaction(() => {
        const r = db.prepare('SELECT version FROM __artisys_records WHERE collection=? AND id=?').get(c, id);
        if (!r) throw Error('not found');
        if (expectedVersion !== undefined && expectedVersion !== r.version) throw Error('Version conflict.');
        db.prepare('DELETE FROM __artisys_record_history WHERE collection=? AND id=?').run(c, id);
        db.prepare('DELETE FROM __artisys_records WHERE collection=? AND id=?').run(c, id);
        audit(c, id, 'purge', Number(r.version), now());
        return { purged: true, id };
      });
    },
    async recordHistory(c, id) {
      return db
        .prepare('SELECT * FROM __artisys_record_history WHERE collection=? AND id=? ORDER BY sequence')
        .all(c, id)
        .map((r) => ({
          sequence: Number(r.sequence),
          operation: r.operation,
          version: Number(r.version),
          payload: JSON.parse(r.payload_json),
          occurredAt: r.occurred_at,
          actor: r.actor_json ? JSON.parse(r.actor_json) : null,
        }));
    },
    async auditRecords({ offset = 0, limit = 50, collection } = {}) {
      limit = Math.max(1, Math.min(100, Math.trunc(Number(limit)) || 50));
      offset = Math.max(0, Math.trunc(Number(offset)) || 0);
      const where = collection ? ' WHERE collection=?' : '',
        args = collection ? [String(collection)] : [];
      const total = Number(db.prepare('SELECT COUNT(*) AS n FROM __artisys_audit' + where).get(...args).n);
      return {
        total,
        offset,
        limit,
        rows: db
          .prepare('SELECT * FROM __artisys_audit' + where + ' ORDER BY sequence DESC LIMIT ? OFFSET ?')
          .all(...args, limit, offset)
          .map((r) => ({
            sequence: Number(r.sequence),
            collection: r.collection,
            id: r.id,
            operation: r.operation,
            version: Number(r.version),
            at: r.occurred_at,
            actor: JSON.parse(r.actor_json),
          })),
      };
    },
    async schemaState() {
      return {
        productId,
        migrations: db
          .prepare('SELECT id FROM __artisys_migrations ORDER BY id')
          .all()
          .map((r) => r.id),
      };
    },
    async health() {
      return { ok: db.prepare('SELECT 1 ok').get().ok === 1, productId };
    },
    async close() {
      db.close();
    },
  };
  return Object.freeze(api);
}
