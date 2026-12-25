/**
 * SQLite local (escritor único), migrações versionadas e snapshot antes de migrar.
 * Origem: PDV-Nexus-2.0 apps/server/src/db.mjs (MIT), adaptado.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const migrationDir = fileURLToPath(new URL('../migrations/', import.meta.url));
export const defaultDataPath = () => path.join(os.homedir(), '.nexus-barber', 'barbearia.db');

export function migrationFiles() {
  return fs.readdirSync(migrationDir)
    .filter(f => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map(f => ({ version: Number(f.slice(0, 3)), file: f }));
}

export function openDatabase(dataPath = defaultDataPath()) {
  fs.mkdirSync(path.dirname(dataPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dataPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  try {
    snapshotBeforeMigration(db, dataPath);
    migrate(db);
    seed(db);
  } catch (e) { db.close(); throw e; }
  return db;
}

export function schemaVersion(db) {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
  return has ? (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v ?? 0) : 0;
}

/** Antes de atualizar um banco existente, guarda uma cópia validada. Nunca apaga dados. */
function snapshotBeforeMigration(db, dataPath) {
  const current = schemaVersion(db);
  const latest = Math.max(...migrationFiles().map(m => m.version));
  if (current === 0 || current >= latest) return;
  const dir = path.join(path.dirname(dataPath), 'backups');
  const name = `antes-da-v${latest}-de-v${current}-${Date.now()}.db`;
  try { vacuumInto(db, path.join(dir, name)); }
  catch (e) { throw new Error('Atualização interrompida: não foi possível criar a cópia de segurança: ' + e.message); }
}

function migrate(db) {
  const done = new Set(schemaVersion(db) ? db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version) : []);
  for (const { version, file } of migrationFiles()) {
    if (done.has(version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try { db.exec(fs.readFileSync(path.join(migrationDir, file), 'utf8')); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw new Error(`Falha na migração ${version}: ${e.message}`); }
  }
}

function seed(db) {
  db.prepare('INSERT OR IGNORE INTO shop_settings(id,display_name,updated_at) VALUES(?,?,?)')
    .run('local', 'Minha barbearia', new Date().toISOString());
}

/** Cópia consistente com o app aberto: VACUUM INTO num temporário, checagem de integridade, depois renomeia. */
export function vacuumInto(db, target) {
  target = path.resolve(target);
  if (target === path.resolve(db.location())) throw new Error('O backup precisa ter outro nome');
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  if (fs.existsSync(target)) throw new Error('Já existe um backup com este nome');
  const temp = path.join(path.dirname(target), '.tmp-' + randomUUID() + '.db');
  try {
    db.prepare('VACUUM INTO ?').run(temp);
    const check = new DatabaseSync(temp, { readOnly: true });
    try {
      if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Backup inconsistente');
      if (check.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Backup com referências inválidas');
    } finally { check.close(); }
    fs.renameSync(temp, target);
    return { path: target, bytes: fs.statSync(target).size };
  } finally { fs.rmSync(temp, { force: true }); }
}
