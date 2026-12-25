import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseOpenError, SqliteUnavailableError } from "./errors.mjs";
import { runMigrations } from "./migration-runner.mjs";
const IN_MEMORY = ":memory:";
const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");
const PRAGMAS = [
    "PRAGMA journal_mode = WAL",
    "PRAGMA foreign_keys = ON",
    "PRAGMA busy_timeout = 5000",
    "PRAGMA synchronous = NORMAL"
];
function loadSqlite() {
    const mod = process.getBuiltinModule("node:sqlite");
    if (!mod) {
        throw new SqliteUnavailableError("O runtime não disponibiliza `node:sqlite`. Use Node 24.x (ou 22.13+/23.4+); " + "em versões anteriores era necessária a flag `--experimental-sqlite`.");
    }
    return mod;
}
export function openDatabase(path) {
    const { DatabaseSync } = loadSqlite();
    if (path !== IN_MEMORY) {
        try {
            mkdirSync(dirname(path), {
                recursive: true
            });
        } catch (cause) {
            throw new DatabaseOpenError(`Não foi possível preparar o diretório do banco para "${path}": ${cause instanceof Error ? cause.message : String(cause)}`, {
                cause
            });
        }
    }
    let db;
    try {
        db = new DatabaseSync(path);
    } catch (cause) {
        throw new DatabaseOpenError(`Não foi possível abrir o banco SQLite em "${path}": ${cause instanceof Error ? cause.message : String(cause)}`, {
            cause
        });
    }
    for (const pragma of PRAGMAS){
        db.exec(pragma);
    }
    const applied = runMigrations(db, MIGRATIONS_DIR);
    if (applied.length > 0) {
        console.info(`SQLite (${path}): migration(s) aplicada(s) — ${applied.join(", ")}`);
    }
    return db;
}
