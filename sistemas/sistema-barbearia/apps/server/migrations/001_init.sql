-- Fundação: configurações, operadores, auditoria, idempotência e registro de backups.
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY) STRICT;

CREATE TABLE shop_settings (
  id TEXT PRIMARY KEY CHECK (id = 'local'),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 80),
  phone TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  slot_minutes INTEGER NOT NULL DEFAULT 15 CHECK (slot_minutes IN (5,10,15,20,30)),
  buffer_minutes INTEGER NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 60),
  max_discount_pct INTEGER NOT NULL DEFAULT 10 CHECK (max_discount_pct BETWEEN 0 AND 100),
  backup_keep_daily INTEGER NOT NULL DEFAULT 30 CHECK (backup_keep_daily BETWEEN 3 AND 365),
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE operator_account (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(username)) BETWEEN 3 AND 40),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 80),
  role TEXT NOT NULL CHECK (role IN ('admin','reception','barber')),
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  aggregate_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_aggregate ON audit_log(aggregate_id, created_at);

CREATE TABLE command_receipt (
  command_id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE backup_log (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('daily','manual','pre-migration')),
  file_name TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_backup_created ON backup_log(created_at);

INSERT INTO schema_migrations(version) VALUES (1);
