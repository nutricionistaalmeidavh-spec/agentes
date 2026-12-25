-- Celular dos barbeiros pelo Wi-Fi da barbearia: desligado até o dono ligar.
ALTER TABLE shop_settings ADD COLUMN lan_access INTEGER NOT NULL DEFAULT 0 CHECK (lan_access IN (0,1));

INSERT INTO schema_migrations(version) VALUES (7);
