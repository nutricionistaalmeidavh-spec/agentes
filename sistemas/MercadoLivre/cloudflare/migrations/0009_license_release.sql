-- Cada anúncio diz qual sistema libera e por quanto tempo. Vazio: anúncio não libera licença.
ALTER TABLE item_message_rules ADD COLUMN license_product TEXT NOT NULL DEFAULT '';
ALTER TABLE item_message_rules ADD COLUMN license_period TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS license_requests (
  order_id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  product TEXT NOT NULL,
  period TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'AWAITING_EMAIL',
  reason TEXT,
  email TEXT,
  license_id TEXT,
  agent_messages INTEGER NOT NULL DEFAULT 1,
  asked_again INTEGER NOT NULL DEFAULT 0,
  handled_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_check_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_license_requests_due ON license_requests(state, next_check_at);

-- Situação dos anúncios no Mercado Livre, atualizada a cada 6 horas.
CREATE TABLE IF NOT EXISTS listing_status (
  seller_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  price REAL,
  active INTEGER NOT NULL DEFAULT 1,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (seller_id, item_id)
);
