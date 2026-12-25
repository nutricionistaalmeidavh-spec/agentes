-- Ajustes do piloto com personas.

-- Liga o usuário de perfil "barbeiro" ao cadastro do barbeiro (minha agenda, minhas comissões).
ALTER TABLE barber ADD COLUMN operator_id TEXT REFERENCES operator_account(id);
CREATE UNIQUE INDEX idx_barber_operator ON barber(operator_id) WHERE operator_id IS NOT NULL;

-- Sem o dono por perto: 'reason' libera desconto acima do limite e encaixe com motivo (fica na auditoria
-- e aparece no Início do dono); 'pin' exige usuário e senha do administrador.
ALTER TABLE shop_settings ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'reason' CHECK (approval_mode IN ('reason','pin'));

INSERT INTO schema_migrations(version) VALUES (6);
