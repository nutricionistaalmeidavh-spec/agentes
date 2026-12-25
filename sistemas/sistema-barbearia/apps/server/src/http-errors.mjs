/** Erros de contrato HTTP. Origem: PDV-Nexus-2.0 apps/server/src/request-validation.mjs (MIT). */
export class HttpError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; if (details !== undefined) this.details = details; }
}
export const bad = (message, code = 'INVALID_INPUT') => { throw new HttpError(400, code, message); };
export const conflict = (message, code = 'CONFLICT') => { throw new HttpError(409, code, message); };
export const forbidden = (message = 'Sem permissão para esta ação') => { throw new HttpError(403, 'FORBIDDEN', message); };
export const missing = what => { throw new HttpError(404, 'NOT_FOUND', what + ' não encontrado'); };
export const requireString = (v, label, max = 120) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) bad(label + ' inválido');
  return v.trim();
};
export const requireInt = (v, label, min, max) => {
  if (!Number.isSafeInteger(v) || v < min || v > max) bad(`${label} deve estar entre ${min} e ${max}`);
  return v;
};
export const requireCents = (v, label) => {
  if (!Number.isSafeInteger(v) || v < 0 || v > 100_000_000) bad(`${label} inválido`);
  return v;
};
/** Percentual em pontos-base (0..10000) ou nulo (= herda a regra de cima). */
export const optionalBp = (v, label) => {
  if (v === null || v === undefined || v === '') return null;
  if (!Number.isSafeInteger(v) || v < 0 || v > 10000) bad(`${label} deve estar entre 0% e 100%`);
  return v;
};
export const checkRevision = (row, revision) => {
  if (!Number.isSafeInteger(revision)) bad('Revisão obrigatória');
  if (row.revision !== revision) conflict('Este cadastro foi alterado em outra tela. Recarregue.', 'REVISION_CONFLICT');
};
