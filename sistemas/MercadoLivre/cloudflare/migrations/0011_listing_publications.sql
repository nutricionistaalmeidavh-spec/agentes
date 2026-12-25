-- Anúncio novo feito a partir de um anúncio atual. CHECK só confere com o Mercado Livre; PUBLISH cria.
CREATE TABLE IF NOT EXISTS listing_publications (
  seller_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  source_item_id TEXT NOT NULL,
  pause_source INTEGER NOT NULL DEFAULT 1 CHECK (pause_source IN (0, 1)),
  state TEXT NOT NULL DEFAULT 'CHECK' CHECK (state IN ('CHECK', 'CHECKED', 'PUBLISH', 'CREATING', 'CREATED', 'DONE', 'FAILED', 'ATTENTION')),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  picture_ids TEXT,
  item_id TEXT,
  permalink TEXT,
  result TEXT,
  PRIMARY KEY (seller_id, sku)
);
