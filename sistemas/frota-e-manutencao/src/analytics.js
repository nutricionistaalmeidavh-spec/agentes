import { localReportDay, financeAsset } from './refinements.js';
const dayOnly = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
export function localMidnight(v) {
  localReportDay(v);
  const target = Date.parse(v + 'T00:00:00Z');
  let n = target + 10800000;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(clock.formatToParts(new Date(n)).map((x) => [x.type, x.value]));
    const wall = Date.parse(
      p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second + 'Z',
    );
    if (wall === target) break;
    n += target - wall;
  }
  return n;
}
const ts = (v) => (dayOnly(v) ? localMidnight(v) : Date.parse(v));
const validDate = (v) => typeof v === 'string' && Number.isFinite(ts(v));
const assetOf = financeAsset;
export function periodBounds({ from, to } = {}) {
  if ((from && !validDate(from)) || (to && !validDate(to))) throw Error('Período inválido.');
  const start = from ? ts(from) : -Infinity,
    end = to
      ? dayOnly(to)
        ? localMidnight(new Date(Date.parse(to + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)) - 1
        : ts(to)
      : Infinity;
  if (start > end) throw Error('Período inicial posterior ao final.');
  return { start, end };
}
export function inPeriod(date, bounds) {
  const n = ts(date);
  return Number.isFinite(n) && n >= bounds.start && n <= bounds.end;
}
export function fuelConsumption(fuel) {
  const state = new Map(),
    ordered = [...fuel].sort(
      (a, b) =>
        String(a.occurredAt).localeCompare(String(b.occurredAt)) ||
        a.odometer - b.odometer ||
        String(a.id).localeCompare(String(b.id)),
    );
  return ordered.map((x) => {
    let s = state.get(x.assetId),
      traveledKm = null,
      kmPerLiter = null,
      cycleLiters = null;
    const km = Number(x.odometer),
      liters = Number(x.liters);
    if (
      x.odometer == null ||
      !Number.isFinite(km) ||
      km < 0 ||
      !Number.isFinite(liters) ||
      liters <= 0 ||
      !validDate(x.occurredAt)
    ) {
      state.delete(x.assetId);
      return { ...x, traveledKm, kmPerLiter };
    }
    if (s && (km < s.last || ts(x.occurredAt) <= s.time)) {
      state.delete(x.assetId);
      s = null;
    }
    if (s) {
      s.liters += liters;
      s.last = km;
      s.time = ts(x.occurredAt);
      if (x.fullTank === true && km > s.start && s.liters > 0) {
        traveledKm = km - s.start;
        cycleLiters = s.liters;
        kmPerLiter = Number((traveledKm / s.liters).toFixed(2));
      }
    }
    if (x.fullTank === true) state.set(x.assetId, { start: km, last: km, liters: 0, time: ts(x.occurredAt) });
    return { ...x, traveledKm, kmPerLiter, cycleLiters };
  });
}
export function vehicleEconomics({ vehicles = [], entries = [], measurements = [], from, to } = {}) {
  const bounds = periodBounds({ from, to }),
    byVehicle = new Map(),
    byReading = new Map();
  for (const e of entries) {
    if ((from || to) && !inPeriod(e.occurredAt, bounds)) continue;
    const id = assetOf(e);
    if (!id) continue;
    const own = byVehicle.get(id) ?? [];
    own.push(e);
    byVehicle.set(id, own);
  }
  for (const m of measurements) {
    if (!inPeriod(m.occurredAt, bounds) || !Number.isFinite(m.odometer) || m.odometer < 0) continue;
    const own = byReading.get(m.assetId) ?? [];
    own.push(m);
    byReading.set(m.assetId, own);
  }
  return vehicles.map((v) => {
    const own = byVehicle.get(v.assetId) ?? [],
      readings = (byReading.get(v.assetId) ?? []).sort(
        (a, b) => ts(a.occurredAt) - ts(b.occurredAt) || a.odometer - b.odometer,
      );
    const first = readings[0],
      last = readings.at(-1),
      consistent = readings.every((r, i) => !i || r.odometer >= readings[i - 1].odometer);
    const distanceKm =
      consistent && readings.length >= 2 && ts(last.occurredAt) > ts(first.occurredAt) && last.odometer > first.odometer
        ? last.odometer - first.odometer
        : null;
    const sum = (dir, category) =>
      own
        .filter((e) => e.direction === dir && (!category || e.metadata?.category === category))
        .reduce((n, e) => n + e.amountMinor, 0);
    const expenseMinor = sum('expense'),
      revenueMinor = sum('income'),
      maintenanceMinor = sum('expense', 'maintenance'),
      fuelMinor = sum('expense', 'fuel');
    return {
      assetId: v.assetId,
      odometer: v.odometer ?? 0,
      expenseMinor,
      revenueMinor,
      marginMinor: revenueMinor - expenseMinor,
      distanceKm,
      costPerKmMinor: distanceKm ? Math.round(expenseMinor / distanceKm) : null,
      maintenanceMinor,
      fuelMinor,
      otherMinor: expenseMinor - maintenanceMinor - fuelMinor,
      firstReadingAt: first?.occurredAt ?? null,
      lastReadingAt: last?.occurredAt ?? null,
      measurementCount: readings.length,
    };
  });
}
export function quoteMinimum({ costMinor, marginPercent, units = 1 } = {}) {
  const c = Number(costMinor),
    m = Number(marginPercent),
    u = Number(units);
  if (!Number.isSafeInteger(c) || c < 0 || !Number.isFinite(m) || m < 0 || m >= 100 || !Number.isFinite(u) || u <= 0)
    throw Error('Informe custo válido, margem entre 0 e 99,99% e quantidade positiva.');
  const minimumTotalMinor = Math.ceil(c / (1 - m / 100)),
    minimumRateMinor = Math.ceil(minimumTotalMinor / u);
  if (!Number.isSafeInteger(minimumTotalMinor) || !Number.isSafeInteger(minimumRateMinor))
    throw Error('Preço fora do limite.');
  return { minimumTotalMinor, minimumRateMinor, marginPercent: m, units: u };
}
export function utilization({ vehicles = [], jobs = [], freights = [], maintenance = [], from, to } = {}) {
  const b = periodBounds({ from, to });
  if (!Number.isFinite(b.start) || !Number.isFinite(b.end)) return [];
  const end = Math.min(b.end, Date.now()),
    windowHours = Math.max(0, end - b.start) / 3600000;
  const usage = new Map(vehicles.map((v) => [v.assetId, []]));
  for (const [list, kind] of [
    [jobs, 'service'],
    [freights, 'freight'],
    [maintenance, 'maintenance'],
  ])
    for (const p of list) usage.get(p.assetId ?? p.vehicleAssetId)?.push([p, kind]);
  return vehicles.map((v) => {
    const intervals = [];
    for (const [p, kind] of usage.get(v.assetId)) {
      const s = ts(p.startedAt ?? p.departedAt),
        e = ts(p.completedAt ?? p.cancelledAt ?? new Date(end).toISOString());
      if (Number.isFinite(s) && Number.isFinite(e) && Math.min(end, e) > Math.max(b.start, s))
        intervals.push([Math.max(b.start, s), Math.min(end, e), kind]);
    }
    const merge = (list) => {
      let n = 0,
        last = null;
      for (const [s, e] of list.sort((a, b) => a[0] - b[0])) {
        if (!last || s > last[1]) {
          if (last) n += last[1] - last[0];
          last = [s, e];
        } else last[1] = Math.max(last[1], e);
      }
      return (n + (last ? last[1] - last[0] : 0)) / 3600000;
    };
    const occupiedHours = merge(intervals),
      serviceHours = merge(intervals.filter((x) => x[2] === 'service')),
      freightHours = merge(intervals.filter((x) => x[2] === 'freight')),
      maintenanceHours = merge(intervals.filter((x) => x[2] === 'maintenance'));
    const productiveHours = merge(intervals.filter((x) => x[2] !== 'maintenance'));
    return {
      assetId: v.assetId,
      windowHours,
      occupiedHours,
      productiveHours,
      serviceHours,
      freightHours,
      maintenanceHours,
      unallocatedHours: Math.max(0, windowHours - occupiedHours),
      utilizationPercent: windowHours ? Math.round((productiveHours / windowHours) * 100) : null,
    };
  });
}
