-- Agenda: atendimentos por barbeiro, serviços de cada atendimento e fila de espera.
-- Datas locais 'AAAA-MM-DD' e horários em minutos desde 00:00 (RN-30: o fuso é o do computador da barbearia).
CREATE TABLE appointment (
  id TEXT PRIMARY KEY,
  barber_id TEXT NOT NULL REFERENCES barber(id),
  client_id TEXT REFERENCES client(id),          -- nulo = cliente sem cadastro (só o nome)
  client_name TEXT NOT NULL CHECK (length(trim(client_name)) BETWEEN 1 AND 80),
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  start_min INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1435),
  end_min INTEGER NOT NULL CHECK (end_min > start_min AND end_min <= 1440),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','confirmed','arrived','in_service','done','no_show','cancelled')),
  overbooked INTEGER NOT NULL DEFAULT 0 CHECK (overbooked IN (0,1)),   -- encaixe autorizado pelo administrador (RN-01)
  outside_hours INTEGER NOT NULL DEFAULT 0 CHECK (outside_hours IN (0,1)), -- fora da jornada, confirmado (RN-03)
  notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
  cancel_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (status <> 'cancelled' OR length(trim(cancel_reason)) > 0)
) STRICT;
CREATE INDEX idx_appointment_day ON appointment(date, barber_id, start_min);
CREATE INDEX idx_appointment_client ON appointment(client_id, date);

CREATE TABLE appointment_item (
  appointment_id TEXT NOT NULL REFERENCES appointment(id),
  position INTEGER NOT NULL,
  service_id TEXT NOT NULL REFERENCES service(id),
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),     -- preço previsto; o definitivo é o da comanda (RN-14)
  duration_min INTEGER NOT NULL CHECK (duration_min > 0),
  PRIMARY KEY (appointment_id, position)
) STRICT;

CREATE TABLE waitlist (
  id TEXT PRIMARY KEY,
  client_id TEXT REFERENCES client(id),
  client_name TEXT NOT NULL CHECK (length(trim(client_name)) BETWEEN 1 AND 80),
  phone_display TEXT,
  barber_id TEXT REFERENCES barber(id),           -- nulo = qualquer barbeiro
  service_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(service_ids_json)),
  date TEXT,                                      -- nulo = qualquer dia
  preference TEXT NOT NULL DEFAULT '' CHECK (length(preference) <= 120),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','booked','removed')),
  appointment_id TEXT REFERENCES appointment(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_waitlist_status ON waitlist(status, created_at);

ALTER TABLE shop_settings ADD COLUMN no_show_warn INTEGER NOT NULL DEFAULT 3 CHECK (no_show_warn BETWEEN 0 AND 20);

INSERT INTO schema_migrations(version) VALUES (3);
