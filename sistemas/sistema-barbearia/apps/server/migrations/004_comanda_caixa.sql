-- Comanda e caixa (RN-08 a RN-23). Dinheiro em centavos; percentuais em pontos-base.
CREATE TABLE cash_session (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  opening_cents INTEGER NOT NULL CHECK (opening_cents >= 0),
  opened_by TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_by TEXT,
  closed_at TEXT,
  expected_json TEXT CHECK (expected_json IS NULL OR json_valid(expected_json)),
  counted_cash_cents INTEGER CHECK (counted_cash_cents >= 0),
  difference_cents INTEGER,
  close_note TEXT
) STRICT;
-- RN-20: só um caixa aberto por vez.
CREATE UNIQUE INDEX idx_cash_one_open ON cash_session(status) WHERE status = 'open';

CREATE TABLE cash_movement (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  kind TEXT NOT NULL CHECK (kind IN ('opening','sale','refund','supply','withdrawal')),
  method TEXT NOT NULL CHECK (method IN ('cash','pix','debit','credit','other')),
  amount_cents INTEGER NOT NULL,                     -- com sinal: saída é negativa
  reason TEXT,
  comanda_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_cash_movement_session ON cash_movement(session_id, created_at);

CREATE TABLE comanda (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','refunded','cancelled')),
  client_id TEXT REFERENCES client(id),
  client_name TEXT NOT NULL CHECK (length(trim(client_name)) BETWEEN 1 AND 80),
  appointment_id TEXT REFERENCES appointment(id),
  discount_kind TEXT NOT NULL DEFAULT 'cents' CHECK (discount_kind IN ('pct','cents')),
  discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  tip_cents INTEGER NOT NULL DEFAULT 0 CHECK (tip_cents >= 0),
  tip_barber_id TEXT REFERENCES barber(id),
  discount_authorized_by TEXT,
  cash_session_id TEXT REFERENCES cash_session(id),
  notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  opened_by TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_by TEXT,
  closed_at TEXT,
  refunded_by TEXT,
  refunded_at TEXT,
  refund_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  CHECK (tip_cents = 0 OR tip_barber_id IS NOT NULL),
  CHECK (status <> 'refunded' OR length(trim(refund_reason)) > 0)
) STRICT;
CREATE INDEX idx_comanda_status ON comanda(status, opened_at);
CREATE INDEX idx_comanda_closed ON comanda(closed_at);

CREATE TABLE comanda_item (
  comanda_id TEXT NOT NULL REFERENCES comanda(id),
  position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('service','product')),
  ref_id TEXT NOT NULL,                              -- service.id ou product.id
  name TEXT NOT NULL,
  barber_id TEXT REFERENCES barber(id),              -- obrigatório em serviço (RN-09)
  qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 999),
  unit_cents INTEGER NOT NULL CHECK (unit_cents >= 0),      -- preço congelado (RN-14)
  gross_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  net_cents INTEGER NOT NULL,
  commission_kind TEXT,
  commission_bp INTEGER,
  commission_source TEXT,
  commission_cents INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (comanda_id, position),
  CHECK (kind <> 'service' OR barber_id IS NOT NULL)
) STRICT;
CREATE INDEX idx_comanda_item_barber ON comanda_item(barber_id);

CREATE TABLE comanda_payment (
  comanda_id TEXT NOT NULL REFERENCES comanda(id),
  position INTEGER NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('cash','pix','debit','credit','other')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  received_cents INTEGER NOT NULL,
  change_cents INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (comanda_id, position)
) STRICT;

INSERT INTO schema_migrations(version) VALUES (4);
