import { fuelConsumption, inPeriod, periodBounds, utilization, vehicleEconomics } from './analytics.js';
import { createQueries } from '../shared/query.mjs';
import { fleetDocumentState } from './operations.js';
import { hasPeriod, periodWhere } from './periods.js';
import { reportFilter } from './refinements.js';

const rows = (records) => records.map((x) => x.payload);
const totals = (entries) => {
  let revenueMinor = 0,
    expenseMinor = 0;
  for (const e of entries) {
    if (e.direction === 'income') revenueMinor += e.amountMinor;
    else if (e.direction === 'expense') expenseMinor += e.amountMinor;
  }
  return { revenueMinor, expenseMinor };
};

export function createEconomics({ persistence, fleet, ledger, commercial, transport }) {
  const queries = createQueries(persistence);

  async function measurements(period) {
    const windowed = (field) => (hasPeriod(period) ? periodWhere(field, period) : []);
    const [fuel, departures, arrivals, readings, maintenance] = await Promise.all([
      queries.select('fleet.fuelings', {
        fields: ['assetId', 'odometer', 'occurredAt'],
        where: windowed('occurredAt'),
      }),
      queries.select('freight.orders', {
        fields: ['vehicleAssetId', 'odometerStart', 'departedAt'],
        where: windowed('departedAt'),
      }),
      queries.select('freight.orders', {
        fields: ['vehicleAssetId', 'odometerEnd', 'completedAt'],
        where: windowed('completedAt'),
      }),
      queries.selectHistory('fleet.vehicles', { fields: ['odometer', 'lastReadingAt'] }),
      queries.select('maintenance.work-orders', {
        fields: ['assetId', 'meterReading', 'completedAt'],
        where: [['status', 'eq', 'completed'], ['meterMetric', 'eq', 'odometer'], ...windowed('completedAt')],
      }),
    ]);
    const result = [...fuel];
    for (const t of departures)
      if (t.vehicleAssetId && t.departedAt)
        result.push({ assetId: t.vehicleAssetId, odometer: t.odometerStart, occurredAt: t.departedAt });
    for (const t of arrivals)
      if (t.vehicleAssetId && t.completedAt)
        result.push({ assetId: t.vehicleAssetId, odometer: t.odometerEnd, occurredAt: t.completedAt });
    for (const r of readings)
      if (r.lastReadingAt) result.push({ assetId: r.$id, odometer: r.odometer, occurredAt: r.lastReadingAt });
    for (const o of maintenance)
      if (Number.isFinite(o.meterReading))
        result.push({ assetId: o.assetId, odometer: o.meterReading, occurredAt: o.completedAt });
    return result;
  }
  async function occupation(period) {
    if (!period.from || !period.to) return { jobs: [], freights: [], maintenance: [] };
    const started = (field) => periodWhere(field, { to: period.to });
    const [jobs, freights, maintenance] = await Promise.all([
      queries.select('commercial.service-orders', {
        fields: ['assetId', 'startedAt', 'completedAt', 'cancelledAt'],
        where: started('startedAt'),
      }),
      queries.select('freight.orders', {
        fields: ['vehicleAssetId', 'departedAt', 'completedAt', 'cancelledAt'],
        where: started('departedAt'),
      }),
      queries.select('maintenance.work-orders', {
        fields: ['assetId', 'startedAt', 'completedAt', 'cancelledAt'],
        where: started('startedAt'),
      }),
    ]);
    return { jobs, freights, maintenance };
  }

  async function economics({ from, to } = {}) {
    const period = { from, to };
    const bounds = periodBounds(period);
    const [vehicleRecords, ledgerRecords, readings, occupied, equipmentRecords, undated] = await Promise.all([
      fleet.vehicles.list(),
      ledger.entries(period),
      measurements(period),
      occupation(period),
      persistence.listRecords('fleet.equipment'),
      ledger.undatedCount(),
    ]);
    const vehicles = rows(vehicleRecords),
      entries = rows(ledgerRecords).filter((x) => !hasPeriod(period) || inPeriod(x.occurredAt, bounds));
    const byEquipment = Map.groupBy(
      entries.filter((e) => e.metadata?.equipmentId),
      (e) => e.metadata.equipmentId,
    );
    return {
      vehicles: vehicleEconomics({ vehicles, entries, measurements: readings, from, to }),
      equipment: rows(equipmentRecords).map((x) => {
        const { revenueMinor, expenseMinor } = totals(byEquipment.get(x.id) ?? []);
        return {
          equipmentId: x.id,
          name: x.name,
          assetId: x.assetId,
          revenueMinor,
          expenseMinor,
          marginMinor: revenueMinor - expenseMinor,
        };
      }),
      utilization: utilization({ vehicles, ...occupied, from, to }),
      totals: totals(entries),
      undatedCount: undated,
    };
  }

  // Cada relatório lê somente as coleções de que precisa.
  const reports = {
    'equipment-profit': async (scope, period) =>
      (await economics(period)).equipment.filter((x) => scope.vehicle(x.assetId)),
    'vehicle-utilization': async (scope, period) =>
      (await economics(period)).utilization.filter((x) => scope.vehicle(x.assetId)),
    'vehicle-documents': async (scope) =>
      rows(await fleet.documents.list())
        .filter((x) => scope.vehicle(x.assetId) && scope.date(x.expiresAt))
        .map((x) => ({
          assetId: x.assetId,
          documentType: x.type,
          expiresAt: x.expiresAt,
          state: fleetDocumentState(x),
        })),
    'maintenance-history': async (scope) =>
      rows(await persistence.listRecords('maintenance.work-orders'))
        .filter((x) => scope.vehicle(x.assetId) && scope.date(x.completedAt ?? x.openedAt))
        .map((x) => ({
          id: x.id,
          assetId: x.assetId,
          title: x.title,
          type: x.type,
          status: x.status,
          totalCostMinor: x.totalCostMinor ?? 0,
          completedAt: x.completedAt ?? null,
        })),
    // O ciclo entre tanques cheios pode começar antes do período: o recorte vem depois do cálculo.
    'fuel-consumption': async (scope) => {
      const where = scope.assetId ? [['assetId', 'eq', scope.assetId]] : [];
      const fuelings = rows(await queries.select('fleet.fuelings', { where }));
      return fuelConsumption(fuelings).filter((x) => scope.date(x.occurredAt));
    },
    'commercial-margin': async (scope, period) =>
      rows(await commercial.receivables(period))
        .filter((p) => scope.vehicle(p.assetId) && scope.date(p.completedAt))
        .map((p) => ({
          id: p.id,
          assetId: p.assetId,
          customerId: p.customerId,
          priceMinor: p.priceMinor,
          actualCostMinor: p.actualCostMinor,
          marginMinor: p.marginMinor,
          settledMinor: p.settledMinor,
          balanceMinor: p.balanceMinor,
        })),
    'freight-margin': async (scope) =>
      (await transport.reportRows())
        .filter((x) => scope.vehicle(x.vehicleAssetId) && scope.date(x.completedAt ?? x.departedAt ?? x.createdAt))
        .map((x) => ({
          ...x,
          realizedRevenueMinor: x.status === 'completed' ? x.priceMinor : 0,
          realizedMarginMinor: (x.status === 'completed' ? x.priceMinor : 0) - x.expenseMinor,
          projectedRevenueMinor: ['planned', 'in-transit'].includes(x.status) ? x.priceMinor : 0,
        })),
  };
  for (const type of ['vehicle-cost', 'operating-cost', 'vehicle-profit'])
    reports[type] = async (scope, period) => (await economics(period)).vehicles.filter((x) => scope.vehicle(x.assetId));

  async function reportRows(type, input = {}) {
    const scope = reportFilter(input);
    if (!Object.hasOwn(reports, type)) throw new Error('Tipo de relatório desconhecido.');
    return reports[type](scope, { from: scope.from ?? undefined, to: scope.to ?? undefined });
  }
  return Object.freeze({ economics, reportRows });
}
