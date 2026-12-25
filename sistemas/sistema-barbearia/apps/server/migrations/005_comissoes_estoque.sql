-- Comissões, vales, estoque e relatórios (RN-15 a RN-19, RN-24 a RN-26).

-- RN-24: saldo é a soma dos movimentos; nunca editado direto.
CREATE TABLE stock_movement (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES product(id),
  kind TEXT NOT NULL CHECK (kind IN ('entry','sale','refund','adjust','loss')),
  qty INTEGER NOT NULL CHECK (qty <> 0 AND qty BETWEEN -100000 AND 100000),  -- com sinal: saída é negativa
  unit_cost_cents INTEGER CHECK (unit_cost_cents >= 0),                       -- só na entrada
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  comanda_id TEXT REFERENCES comanda(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (kind <> 'entry' OR (qty > 0 AND unit_cost_cents IS NOT NULL)),
  CHECK (kind NOT IN ('adjust','loss') OR length(trim(reason)) > 0)
) STRICT;
CREATE INDEX idx_stock_product ON stock_movement(product_id, created_at);
CREATE INDEX idx_stock_comanda ON stock_movement(comanda_id);

-- RN-19: fechamento do período por barbeiro. Período fechado é imutável.
CREATE TABLE commission_payout (
  id TEXT PRIMARY KEY,
  number INTEGER NOT NULL UNIQUE,
  barber_id TEXT NOT NULL REFERENCES barber(id),
  period_from TEXT,                                   -- data local do primeiro lançamento incluído
  period_to TEXT NOT NULL,                            -- data local de corte
  commission_cents INTEGER NOT NULL,
  tips_cents INTEGER NOT NULL,
  ledger_cents INTEGER NOT NULL,                      -- vales e ajustes (com sinal)
  net_cents INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  closed_by TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  CHECK (net_cents = commission_cents + tips_cents + ledger_cents)
) STRICT;
CREATE INDEX idx_payout_barber ON commission_payout(barber_id, closed_at);

-- Vales (adiantamentos) e ajustes de períodos já fechados. Valor com sinal sobre o que a barbearia deve ao barbeiro.
CREATE TABLE barber_ledger (
  id TEXT PRIMARY KEY,
  barber_id TEXT NOT NULL REFERENCES barber(id),
  kind TEXT NOT NULL CHECK (kind IN ('advance','adjustment')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 200),
  comanda_id TEXT REFERENCES comanda(id),
  payout_id TEXT REFERENCES commission_payout(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (kind <> 'advance' OR amount_cents < 0)
) STRICT;
CREATE INDEX idx_ledger_barber ON barber_ledger(barber_id, payout_id);

ALTER TABLE comanda_item ADD COLUMN payout_id TEXT REFERENCES commission_payout(id);
ALTER TABLE comanda ADD COLUMN tip_payout_id TEXT REFERENCES commission_payout(id);
CREATE INDEX idx_comanda_item_payout ON comanda_item(barber_id, payout_id);

-- RN-25: por padrão vende com saldo zero ou negativo e só avisa.
ALTER TABLE shop_settings ADD COLUMN block_negative_stock INTEGER NOT NULL DEFAULT 0 CHECK (block_negative_stock IN (0,1));

INSERT INTO schema_migrations(version) VALUES (5);
