/** Relógio do servidor. Em produção é o relógio real; testes e scripts de mídia fixam a hora via createApp({ now }). */
let current = () => new Date();
export const setClock = fn => { current = fn; };
export const clockIso = () => current().toISOString();
export const clockNow = () => current();

/** Dia local 'AAAA-MM-DD' de uma data. */
export const localDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Limites ISO (UTC) que cobrem os dias locais de `from` até `to`, inclusive. */
export function dayBounds(from, to = from) {
  if (!DAY_RE.test(from) || !DAY_RE.test(to)) throw new RangeError('Data inválida');
  const [a, b] = [from, to].map(s => s.split('-').map(Number));
  const start = new Date(a[0], a[1] - 1, a[2]), end = new Date(b[0], b[1] - 1, b[2] + 1);
  if (Number.isNaN(start.getTime()) || end <= start) throw new RangeError('Período inválido');
  return [start.toISOString(), end.toISOString()];
}
