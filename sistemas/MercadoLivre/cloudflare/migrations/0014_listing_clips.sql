-- Vídeo (Clip) de um anúncio. O Mercado Livre não aceita o mesmo vídeo duas vezes, então o envio é único.
CREATE TABLE IF NOT EXISTS listing_clips (
  seller_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  video TEXT NOT NULL,
  form_fields TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'CHECK' CHECK (state IN ('CHECK', 'CHECKED', 'SEND', 'SENDING', 'REVIEW', 'PUBLISHED', 'REJECTED', 'FAILED', 'ATTENTION')),
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  result TEXT,
  PRIMARY KEY (seller_id, item_id, video)
);
