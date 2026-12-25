import { periodBounds } from './analytics.js';
// Datas gravadas podem ser "AAAA-MM-DD" ou ISO com fuso. O banco recorta com folga de dois dias
// e quem chama aplica a regra exata de competência (inPeriod ou reportFilter).
const SLACK = 2 * 86400000;
export function periodWhere(field, { from, to } = {}) {
  const { start, end } = periodBounds({ from: from || undefined, to: to || undefined });
  const where = [];
  if (Number.isFinite(start)) where.push([field, 'gte', new Date(start - SLACK).toISOString()]);
  if (Number.isFinite(end)) where.push([field, 'lte', new Date(end + SLACK).toISOString()]);
  return where;
}
export const hasPeriod = (period) => !!(period?.from || period?.to);
