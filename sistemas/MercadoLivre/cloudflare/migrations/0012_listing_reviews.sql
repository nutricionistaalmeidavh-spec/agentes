-- Leitura dos anúncios e das infrações registradas pelo Mercado Livre. Não altera anúncio.
CREATE TABLE IF NOT EXISTS listing_reviews (
  seller_id TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  listed_at INTEGER,
  finished_at INTEGER,
  infractions TEXT,
  result TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (seller_id, requested_at)
);
CREATE TABLE IF NOT EXISTS listing_review_items (
  seller_id TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  title TEXT,
  status TEXT,
  sub_status TEXT,
  tags TEXT,
  category_id TEXT,
  sold INTEGER,
  detailed INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  moderation TEXT,
  PRIMARY KEY (seller_id, requested_at, item_id)
);
