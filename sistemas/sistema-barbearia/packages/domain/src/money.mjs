/**
 * Dinheiro sempre em centavos inteiros (RN-27). Sem dependências: usado pelo host e pela interface.
 */
export function assertCents(v, label = 'Valor') {
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`${label} deve ser um inteiro de centavos >= 0`);
  return v;
}

/** Percentual com até 2 casas (ex.: 12.5) sobre centavos, arredondando meio para cima. */
export function percentOf(cents, pct) {
  assertCents(cents);
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) throw new RangeError('Percentual deve estar entre 0 e 100');
  const basisPoints = Math.round(pct * 100); // 12.5% -> 1250
  return Math.floor((cents * basisPoints + 5000) / 10000);
}

/**
 * Rateia um valor (ex.: desconto da comanda) entre itens, proporcional ao valor de cada um (RN-16).
 * Método do maior resto: a soma das partes é sempre exatamente o total.
 */
export function allocate(total, weights) {
  assertCents(total, 'Total');
  if (!Array.isArray(weights) || weights.length === 0) throw new RangeError('Informe ao menos um item');
  weights.forEach(w => assertCents(w, 'Peso'));
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) {
    if (total === 0) return weights.map(() => 0);
    throw new RangeError('Não há valor para ratear');
  }
  if (total > sum) throw new RangeError('O rateio não pode ser maior que a soma dos itens');
  const raw = weights.map((w, i) => ({ i, floor: Math.floor((total * w) / sum), rest: (total * w) % sum }));
  let left = total - raw.reduce((a, r) => a + r.floor, 0);
  [...raw].sort((a, b) => b.rest - a.rest || a.i - b.i).forEach(r => { if (left > 0) { r.floor += 1; left -= 1; } });
  return raw.map(r => r.floor);
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export function formatBRL(cents) { assertCents(Math.abs(cents)); return BRL.format(cents / 100); }

/** "12,50" ou "12.50" ou "R$ 1.234,56" -> centavos. Retorna null se inválido. */
export function parseBRL(text) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/R\$|\s/g, '');
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(clean)) return null;
  const normalized = clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean;
  const [int, dec = ''] = normalized.split('.');
  const cents = Number(int) * 100 + Number((dec + '00').slice(0, 2));
  return Number.isSafeInteger(cents) ? cents : null;
}
