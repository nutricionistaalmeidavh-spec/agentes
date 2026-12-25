-- V2: impressora térmica, contas a pagar e a receber, fiado e aniversariantes.

-- Impressora térmica (recibo não fiscal). Nome nulo = impressora padrão do Windows.
ALTER TABLE shop_settings ADD COLUMN printer_name TEXT;
ALTER TABLE shop_settings ADD COLUMN paper_mm INTEGER NOT NULL DEFAULT 80 CHECK (paper_mm IN (58,80));
ALTER TABLE shop_settings ADD COLUMN print_on_close INTEGER NOT NULL DEFAULT 0 CHECK (print_on_close IN (0,1));
ALTER TABLE shop_settings ADD COLUMN receipt_header TEXT NOT NULL DEFAULT '' CHECK (length(receipt_header) <= 120);
ALTER TABLE shop_settings ADD COLUMN receipt_footer TEXT NOT NULL DEFAULT 'Obrigado pela preferência!' CHECK (length(receipt_footer) <= 120);

-- Fiado: liga/desliga e limite por cliente (0 = sem limite). Acima do limite, só com o administrador.
ALTER TABLE shop_settings ADD COLUMN credit_enabled INTEGER NOT NULL DEFAULT 1 CHECK (credit_enabled IN (0,1));
ALTER TABLE shop_settings ADD COLUMN credit_limit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_cents BETWEEN 0 AND 100000000);
ALTER TABLE shop_settings ADD COLUMN credit_days INTEGER NOT NULL DEFAULT 30 CHECK (credit_days BETWEEN 1 AND 180);

-- Mensagem pronta de aniversário ({nome} e {barbearia} são trocados).
ALTER TABLE shop_settings ADD COLUMN birthday_message TEXT NOT NULL
  DEFAULT 'Feliz aniversário, {nome}! A {barbearia} deseja um ótimo dia. Venha comemorar com um corte novo!' CHECK (length(birthday_message) BETWEEN 1 AND 500);

-- O fiado entra como forma de pagamento da comanda ('account'), mas nunca como dinheiro no caixa.
CREATE TABLE comanda_payment_v2 (
  comanda_id TEXT NOT NULL REFERENCES comanda(id),
  position INTEGER NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('cash','pix','debit','credit','other','account')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  received_cents INTEGER NOT NULL,
  change_cents INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (comanda_id, position)
) STRICT;
INSERT INTO comanda_payment_v2 SELECT comanda_id, position, method, amount_cents, received_cents, change_cents FROM comanda_payment;
DROP TABLE comanda_payment;
ALTER TABLE comanda_payment_v2 RENAME TO comanda_payment;

-- Caixa: recebimento de conta/fiado ('receipt') e conta paga com o dinheiro do caixa ('bill').
CREATE TABLE cash_movement_v2 (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  kind TEXT NOT NULL CHECK (kind IN ('opening','sale','refund','supply','withdrawal','receipt','bill')),
  method TEXT NOT NULL CHECK (method IN ('cash','pix','debit','credit','other')),
  amount_cents INTEGER NOT NULL,
  reason TEXT,
  comanda_id TEXT,
  bill_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
INSERT INTO cash_movement_v2(id,session_id,kind,method,amount_cents,reason,comanda_id,created_by,created_at)
  SELECT id,session_id,kind,method,amount_cents,reason,comanda_id,created_by,created_at FROM cash_movement;
DROP TABLE cash_movement;
ALTER TABLE cash_movement_v2 RENAME TO cash_movement;
CREATE INDEX idx_cash_movement_session ON cash_movement(session_id, created_at);

-- Contas a pagar e a receber. O fiado é uma conta a receber ligada à comanda e ao cliente.
CREATE TABLE bill (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('payable','receivable')),
  description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 120),
  category TEXT NOT NULL DEFAULT 'Outros' CHECK (length(trim(category)) BETWEEN 1 AND 40),
  counterparty TEXT NOT NULL DEFAULT '' CHECK (length(counterparty) <= 80),   -- fornecedor ou cliente
  client_id TEXT REFERENCES client(id),
  comanda_id TEXT REFERENCES comanda(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000),
  paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0 AND paid_cents <= amount_cents),
  due_date TEXT NOT NULL CHECK (due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled')),
  notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 300),
  series_id TEXT,                                  -- contas repetidas (ex.: aluguel de 12 meses)
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  cancelled_by TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  CHECK (comanda_id IS NULL OR (kind = 'receivable' AND client_id IS NOT NULL)),
  CHECK (status <> 'paid' OR paid_cents = amount_cents),
  CHECK (status <> 'cancelled' OR length(trim(cancel_reason)) > 0)
) STRICT;
CREATE INDEX idx_bill_due ON bill(kind, status, due_date);
CREATE INDEX idx_bill_client ON bill(client_id, status) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX idx_bill_comanda ON bill(comanda_id) WHERE comanda_id IS NOT NULL;

-- Pagamentos e recebimentos (parciais ou não). Valor negativo = devolvido no estorno da comanda.
CREATE TABLE bill_payment (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL REFERENCES bill(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents <> 0),
  method TEXT NOT NULL CHECK (method IN ('cash','pix','debit','credit','other')),
  cash_session_id TEXT REFERENCES cash_session(id),  -- nulo = fora do caixa (banco, por exemplo)
  paid_on TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_bill_payment_bill ON bill_payment(bill_id);

INSERT INTO schema_migrations(version) VALUES (8);
