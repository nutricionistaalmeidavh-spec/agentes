-- Pedidos para mudar um anúncio no Mercado Livre. Por enquanto, só pausar.
CREATE TABLE IF NOT EXISTS listing_commands (
  seller_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  command TEXT NOT NULL CHECK (command = 'pause'),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  finished_at INTEGER,
  result TEXT,
  PRIMARY KEY (seller_id, item_id, requested_at)
);
CREATE INDEX IF NOT EXISTS idx_listing_commands_open ON listing_commands(finished_at, requested_at);
