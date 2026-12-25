import { falhar } from './erros.mjs';

/**
 * Valida a entrada das ferramentas contra o mesmo JSON Schema enviado ao modelo.
 * O modelo pode errar o formato; nada chega ao sistema sem passar por aqui.
 */
const tipoDe = (v) => v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v;
const CHAVES = new Set(['type', 'description', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern']);

export function validar(esquema, valor, caminho = 'entrada') {
  const erro = (texto) => falhar('ENTRADA_INVALIDA', `${caminho}: ${texto}`);
  const tipo = tipoDe(valor);
  if (esquema.type && tipo !== esquema.type && !(esquema.type === 'number' && tipo === 'integer')) erro(`deve ser ${esquema.type}`);
  if (tipo === 'number' && !Number.isFinite(valor)) erro('número inválido');
  if (esquema.enum && !esquema.enum.includes(valor)) erro(`use um de: ${esquema.enum.join(', ')}`);
  if (typeof valor === 'number') {
    if (esquema.minimum != null && valor < esquema.minimum) erro(`mínimo ${esquema.minimum}`);
    if (esquema.maximum != null && valor > esquema.maximum) erro(`máximo ${esquema.maximum}`);
  }
  if (typeof valor === 'string') {
    if (esquema.minLength != null && valor.trim().length < esquema.minLength) erro('não pode ficar vazio');
    if (esquema.maxLength != null && valor.length > esquema.maxLength) erro(`máximo de ${esquema.maxLength} caracteres`);
    if (esquema.pattern && !new RegExp(esquema.pattern, 'u').test(valor)) erro('formato inválido');
  }
  if (tipo === 'array') {
    if (esquema.minItems != null && valor.length < esquema.minItems) erro(`informe ao menos ${esquema.minItems}`);
    if (esquema.maxItems != null && valor.length > esquema.maxItems) erro(`no máximo ${esquema.maxItems}`);
    if (esquema.items) valor.forEach((item, i) => validar(esquema.items, item, `${caminho}[${i}]`));
  }
  if (tipo === 'object') {
    for (const campo of esquema.required ?? []) if (!Object.hasOwn(valor, campo)) erro(`falta ${campo}`);
    for (const [campo, item] of Object.entries(valor)) {
      if (Object.hasOwn(esquema.properties ?? {}, campo)) validar(esquema.properties[campo], item, `${caminho}.${campo}`);
      else erro(`campo desconhecido: ${campo}`);
    }
  }
  return valor;
}

/** Impede que um esquema use uma regra que o validador ignoraria em silêncio. */
export function conferirEsquema(esquema, caminho = 'esquema') {
  for (const chave of Object.keys(esquema)) if (!CHAVES.has(chave)) throw new TypeError(`${caminho}: regra não suportada: ${chave}`);
  for (const [nome, sub] of Object.entries(esquema.properties ?? {})) conferirEsquema(sub, `${caminho}.${nome}`);
  if (esquema.items) conferirEsquema(esquema.items, `${caminho}[]`);
  return esquema;
}

// Atalhos para escrever esquemas curtos e sempre fechados.
export const texto = (description, extra = {}) => ({ type: 'string', description, minLength: 1, maxLength: 500, ...extra });
export const data = (description) => ({ type: 'string', description: `${description} (AAAA-MM-DD)`, pattern: '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$' });
export const inteiro = (description, extra = {}) => ({ type: 'integer', description, ...extra });
export const numero = (description, extra = {}) => ({ type: 'number', description, ...extra });
export const centavos = (description) => ({ type: 'integer', description: `${description}, em centavos`, minimum: 0, maximum: 1e12 });
export const lista = (items, extra = {}) => ({ type: 'array', items, minItems: 1, maxItems: 200, ...extra });
export const objeto = (properties = {}, opcionais = []) => ({
  type: 'object', properties, required: Object.keys(properties).filter((c) => !opcionais.includes(c)), additionalProperties: false,
});
