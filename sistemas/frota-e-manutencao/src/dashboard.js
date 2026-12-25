import { vehicleEconomics } from './analytics.js';
export const TRACKING_POLL_MS = 5000;
/** Primeiro e último dia do mês corrente no horário de Brasília. */
export function monthlyPeriod(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year').value),
    month = Number(parts.find((p) => p.type === 'month').value);
  const period = year + '-' + String(month).padStart(2, '0');
  return { period, from: period + '-01', to: period + '-' + new Date(Date.UTC(year, month, 0)).getUTCDate() };
}
export function monthlyVehicleResults({ vehicles = [], entries = [], now = new Date() } = {}) {
  const { period, from, to } = monthlyPeriod(now);
  const active = vehicles.filter((v) => !v.archivedAt),
    byId = new Map(active.map((v) => [v.assetId, v]));
  return {
    period,
    rows: vehicleEconomics({ vehicles: active, entries, from, to }).map((v) => ({
      ...v,
      plate: byId.get(v.assetId)?.plate ?? v.assetId,
    })),
  };
}
export function trackingSummary(data) {
  if (!data) return { count: null, label: 'Consultando…' };
  if (data.summary) return data.summary;
  if (!data.status?.configured && !data.status?.online) return { count: null, label: 'Rastreamento não configurado' };
  if (!data.status?.online || data.error) return { count: null, label: 'Servidor indisponível' };
  const linked = (data.rows ?? []).map((r) => r.payload).filter((p) => p.active);
  return {
    count: linked.filter((p) => ['offline', 'missing'].includes(p.state)).length,
    label: linked.length ? 'Dispositivos vinculados: ' + linked.length : 'Nenhum dispositivo vinculado',
  };
}
