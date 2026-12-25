import { createQueries } from '../shared/query.mjs';
import { monthlyPeriod, monthlyVehicleResults } from './dashboard.js';
import { fleetDocumentState } from './operations.js';
import { buildAlerts } from './ux-performance.js';

const DAY = 86400000;
const rows = (records) => records.map((x) => x.payload);
const sum = (list, key) => list.reduce((n, x) => n + x[key], 0);

/**
 * Painel inicial. Coleções que crescem com o uso entram somente por índice: totais agregados,
 * vencimentos próximos e lançamentos do mês. Cadastros (veículos, pessoas, planos) são lidos inteiros.
 */
export function createOverview({ persistence, fleet, ledger, commercial, transport, field, livePlanRecords, can }) {
  const queries = createQueries(persistence);

  async function load(context = {}) {
    const canFinance = can(context, 'finance:read');
    const now = new Date();
    const soon = new Date(now.getTime() + 32 * DAY).toISOString();
    const month = monthlyPeriod(now);
    const [vehicles, documents, tires, fuel, planCount, openOrders] = await Promise.all([
      fleet.vehicles.list(),
      queries.select('fleet.documents', {
        fields: ['id', 'assetId', 'expiresAt'],
        where: [['expiresAt', 'lte', soon]],
      }),
      queries.aggregate('fleet.tires', { where: [['status', 'eq', 'installed']] }),
      queries.aggregate('fleet.fuelings', { sum: ['liters', 'totalMinor'] }),
      queries.aggregate('maintenance.plans'),
      queries.aggregate('maintenance.work-orders', { groupBy: ['status'] }),
    ]);
    const [services, duePlans, equipmentPlans, availability, drivers, people, equipment, freights, expenseMinor] =
      await Promise.all([
        commercial.receivableBalances(),
        livePlanRecords(vehicles),
        commercial.screens['equipment-plans'].load(),
        field.availability(vehicles),
        fleet.drivers.list(),
        persistence.listRecords('commercial.people'),
        persistence.listRecords('fleet.equipment'),
        transport.dashboard(),
        ledger.expenseTotal(),
      ]);
    const [freightBalances, payables, monthEntries] = canFinance
      ? await Promise.all([transport.receivableBalances(), ledger.duePayables(soon), ledger.entries(month)])
      : [[], [], []];
    const state = (name) => documents.filter((d) => fleetDocumentState(d) === name).length;
    const operational = {
      expiredDocuments: state('expired'),
      expiringDocuments: state('expiring'),
      installedTires: tires[0].count,
      fuelLiters: fuel[0].sum.liters,
      fuelCostMinor: fuel[0].sum.totalMinor,
    };
    return {
      alerts: buildAlerts({
        documents,
        plans: duePlans,
        equipmentPlans: equipmentPlans.rows,
        vehicles: availability,
        drivers: rows(drivers),
        people: rows(people),
        equipment: rows(equipment),
        canFinance,
        receivables: canFinance ? services : [],
        freightReceivables: freightBalances,
        payables,
        now: now.toISOString(),
      }),
      monthlyResult: canFinance
        ? monthlyVehicleResults({ vehicles: rows(vehicles), entries: rows(monthEntries), now })
        : null,
      cards: {
        ...freights,
        commercialRevenueMinor: sum(services, 'priceMinor'),
        commercialBalanceMinor: sum(services, 'balanceMinor'),
        commercialMarginMinor: sum(services, 'marginMinor'),
        vehicles: vehicles.length,
        preventivePlans: planCount[0].count,
        maintenanceDue:
          duePlans.filter((x) => x.due.due).length + equipmentPlans.rows.filter((x) => x.payload.due).length,
        maintenanceUpcoming:
          duePlans.filter((x) => x.due.state === 'upcoming').length +
          equipmentPlans.rows.filter((x) => x.payload.state === 'upcoming').length,
        openWorkOrders: openOrders
          .filter((g) => !['completed', 'cancelled'].includes(g.status))
          .reduce((n, g) => n + g.count, 0),
        ...operational,
        expenseMinor,
      },
      operational,
    };
  }
  return { kind: 'dashboard', load };
}
