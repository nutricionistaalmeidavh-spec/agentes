import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MigrationError } from "./errors.mjs";
const SCHEMA_MIGRATIONS_DDL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )
`;
function versionOf(fileName) {
    return fileName.replace(/\.sql$/, "");
}
function listMigrationFiles(migrationsDir) {
    let entries;
    try {
        entries = readdirSync(migrationsDir);
    } catch (cause) {
        throw new MigrationError(`Não foi possível ler o diretório de migrations "${migrationsDir}": ${cause instanceof Error ? cause.message : String(cause)}`, {
            cause
        });
    }
    return entries.filter((name)=>name.endsWith(".sql")).sort();
}
export function runMigrations(db, migrationsDir) {
    db.exec(SCHEMA_MIGRATIONS_DDL);
    const alreadyApplied = new Set(db.prepare("SELECT version FROM schema_migrations").all().map((row)=>row.version));
    const applied = [];
    for (const fileName of listMigrationFiles(migrationsDir)){
        const version = versionOf(fileName);
        if (alreadyApplied.has(version)) continue;
        const sql = readFileSync(join(migrationsDir, fileName), "utf8");
        try {
            db.exec("BEGIN");
            db.exec(sql);
            db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, new Date().toISOString());
            db.exec("COMMIT");
        } catch (cause) {
            db.exec("ROLLBACK");
            throw new MigrationError(`Falha ao aplicar a migration "${version}": ${cause instanceof Error ? cause.message : String(cause)}`, {
                cause
            });
        }
        applied.push(version);
    }
    return applied;
}
