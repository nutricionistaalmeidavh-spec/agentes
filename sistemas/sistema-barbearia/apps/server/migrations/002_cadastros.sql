-- Cadastros: barbeiros, jornadas, folgas, serviços, combos, exceções por barbeiro, produtos e clientes.
-- Percentuais em pontos-base (4000 = 40%), dinheiro em centavos, horários em minutos desde 00:00.
CREATE TABLE barber (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  phone_e164 TEXT,
  color TEXT NOT NULL CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  commission_bp INTEGER CHECK (commission_bp BETWEEN 0 AND 10000),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE barber_schedule (
  barber_id TEXT NOT NULL REFERENCES barber(id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1435),
  end_min INTEGER NOT NULL CHECK (end_min BETWEEN 5 AND 1440 AND end_min > start_min),
  PRIMARY KEY (barber_id, weekday, start_min)
) STRICT;

CREATE TABLE time_off (
  id TEXT PRIMARY KEY,
  barber_id TEXT REFERENCES barber(id),            -- nulo = barbearia toda fechada
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 120),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_time_off_range ON time_off(starts_at, ends_at);

CREATE TABLE service (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  category TEXT NOT NULL DEFAULT 'Geral',
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  duration_min INTEGER NOT NULL CHECK (duration_min BETWEEN 5 AND 600 AND duration_min % 5 = 0),
  commission_bp INTEGER CHECK (commission_bp BETWEEN 0 AND 10000),
  is_combo INTEGER NOT NULL DEFAULT 0 CHECK (is_combo IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE combo_item (
  combo_id TEXT NOT NULL REFERENCES service(id),
  service_id TEXT NOT NULL REFERENCES service(id),
  PRIMARY KEY (combo_id, service_id),
  CHECK (combo_id <> service_id)
) STRICT;

CREATE TABLE barber_service (
  barber_id TEXT NOT NULL REFERENCES barber(id),
  service_id TEXT NOT NULL REFERENCES service(id),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  price_cents INTEGER CHECK (price_cents >= 0),
  duration_min INTEGER CHECK (duration_min BETWEEN 5 AND 600 AND duration_min % 5 = 0),
  commission_bp INTEGER CHECK (commission_bp BETWEEN 0 AND 10000),
  commission_fixed_cents INTEGER CHECK (commission_fixed_cents >= 0),
  PRIMARY KEY (barber_id, service_id)
) STRICT;

CREATE TABLE product (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  barcode TEXT UNIQUE CHECK (barcode IS NULL OR barcode GLOB '[0-9]*' AND length(barcode) BETWEEN 6 AND 14),
  category TEXT NOT NULL DEFAULT 'Geral',
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  commission_bp INTEGER CHECK (commission_bp BETWEEN 0 AND 10000),
  min_stock INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE client (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  search_key TEXT NOT NULL,
  phone_e164 TEXT,
  phone_display TEXT,
  email TEXT,
  birthdate TEXT,
  notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_client_search ON client(active, search_key);
CREATE INDEX idx_client_phone ON client(phone_e164);

ALTER TABLE shop_settings ADD COLUMN default_commission_bp INTEGER NOT NULL DEFAULT 4000 CHECK (default_commission_bp BETWEEN 0 AND 10000);

INSERT INTO schema_migrations(version) VALUES (2);
