-- Troca fotos e descrição de um anúncio nosso pelo que está no catálogo.
CREATE TABLE IF NOT EXISTS listing_updates (
  seller_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  picture_ids TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  finished_at INTEGER,
  result TEXT,
  PRIMARY KEY (seller_id, item_id, requested_at)
);
