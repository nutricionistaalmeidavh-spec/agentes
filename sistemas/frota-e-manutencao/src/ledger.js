import { administrationFinance } from './fleet-administration.js';
import { createQueries } from '../shared/query.mjs';
import { hasPeriod, periodWhere } from './periods.js';

const FINANCE = 'fleet-maintenance.finance';
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const total = (settlements) => settlements.reduce((sum, s) => sum + s.amountMinor, 0);
const list = (json) => (typeof json === 'string' ? JSON.parse(json) : (json ?? []));

/**
 * Razão financeiro canônico: lançamentos próprios mais os derivados de OS, abastecimentos,
 * serviços, equipamentos e fretes. Nada é duplicado em disco.
 *
 * Com `period`, só lê registros com competência próxima do intervalo. O filtro exato é de quem chama.
 */
export function createLedger({ persistence, payments, commercial, transport }) {
  const queries = createQueries(persistence);

  async function own(period) {
    if (!hasPeriod(period)) return persistence.listRecords(FINANCE);
    // Despesas de viagem guardam a competência somente em metadata.
    const [dated, nested] = await Promise.all([
      queries.select(FINANCE, { where: periodWhere('occurredAt', period) }),
      queries.select(FINANCE, {
        where: [['occurredAt', 'empty'], ...periodWhere('metadata.occurredAt', period)],
      }),
    ]);
    return [...dated, ...nested].sort(byId);
  }
  const derivedExpense = (id, version, payload) => ({
    collection: FINANCE,
    id,
    version,
    derived: true,
    payload: { id, direction: 'expense', ...payload, dueDate: null, status: 'open', settlements: [] },
  });
  async function maintenance(period) {
    const found = await queries.select('maintenance.work-orders', {
      fields: ['$version', 'id', 'title', 'assetId', 'totalCostMinor', 'completedAt'],
      where: [
        ['status', 'eq', 'completed'],
        ['totalCostMinor', 'gt', 0],
        ...(hasPeriod(period) ? periodWhere('completedAt', period) : []),
      ],
    });
    return found
      .filter((o) => Number.isSafeInteger(o.totalCostMinor))
      .map((o) =>
        derivedExpense('maintenance:' + o.id, o.$version, {
          amountMinor: o.totalCostMinor,
          description: 'OS ' + o.id + ' — ' + o.title,
          allocation: { kind: 'vehicle', id: o.assetId },
          metadata: { workOrderId: o.id, assetId: o.assetId, category: 'maintenance', source: 'completed-work-order' },
          occurredAt: o.completedAt,
        }),
      );
  }
  async function fuel(period) {
    const found = await queries.select('fleet.fuelings', {
      fields: ['$version', 'id', 'assetId', 'totalMinor', 'occurredAt'],
      where: hasPeriod(period) ? periodWhere('occurredAt', period) : [],
    });
    return found.map((f) =>
      derivedExpense('fuel:' + f.id, f.$version, {
        amountMinor: f.totalMinor,
        description: 'Abastecimento ' + f.id,
        allocation: { kind: 'vehicle', id: f.assetId },
        metadata: { fuelingId: f.id, assetId: f.assetId, category: 'fuel', source: 'fleet-fueling' },
        occurredAt: f.occurredAt,
      }),
    );
  }
  async function paymentsByEntry() {
    const settled = new Map();
    for (const p of await queries.select('finance.payments', { fields: ['id', 'entryId', 'amountMinor', 'paidAt'] })) {
      const entry = settled.get(p.entryId) ?? [];
      entry.push({ id: p.id, amountMinor: p.amountMinor, paidAt: p.paidAt });
      settled.set(p.entryId, entry);
    }
    return settled;
  }

  /** Lançamentos com baixas, saldo e situação calculados. */
  async function entries(period) {
    const [base, orders, fuelings, services, freights, administration, settled] = await Promise.all([
      own(period),
      maintenance(period),
      fuel(period),
      commercial.financeRecords(period),
      transport.financeRecords(period),
      administrationFinance(persistence, period),
      paymentsByEntry(),
    ]);
    const records = [...base, ...orders, ...fuelings, ...services, ...freights, ...administration];
    if (new Set(records.map((x) => x.id)).size !== records.length)
      throw Error('Conflito de identificadores financeiros; revise os cadastros.');
    return records.map((r) => {
      const p = r.payload,
        settlements = [...(p.settlements ?? []), ...(p.direction === 'expense' ? (settled.get(p.id) ?? []) : [])],
        settledMinor = total(settlements);
      return {
        ...r,
        payload: {
          ...p,
          occurredAt: p.occurredAt ?? p.metadata?.occurredAt ?? null,
          settlements,
          settledMinor,
          balanceMinor: p.amountMinor - settledMinor,
          status: settledMinor >= p.amountMinor ? 'settled' : 'open',
        },
      };
    });
  }
  const payables = async (period) => (await entries(period)).filter((r) => r.payload.direction === 'expense');

  async function settle(input) {
    const entry = (await payables()).find((r) => r.id === input.id);
    if (!entry) throw Error('Despesa não encontrada.');
    const id = String(input.paymentId ?? '').trim();
    if (!id) throw Error('Identificador do pagamento obrigatório.');
    const old = await payments.get(id);
    const amountMinor = Number(input.amountMinor);
    if (old) {
      if (old.payload.entryId === input.id && old.payload.amountMinor === amountMinor) return old;
      throw Error('Identificador do pagamento em conflito.');
    }
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > entry.payload.balanceMinor)
      throw Error('Valor excede o saldo ou é inválido.');
    const { allocation, metadata } = entry.payload;
    return payments.save(
      {
        id,
        entryId: entry.id,
        assetId: allocation?.kind === 'vehicle' ? allocation.id : metadata?.vehicleAssetId,
        amountMinor,
        paidAt: new Date().toISOString(),
      },
      { expectedVersion: 0 },
    );
  }

  /** Soma histórica das despesas, sem montar os lançamentos. */
  async function expenseTotal() {
    const sum = async (collection, field, where = []) =>
      (await queries.aggregate(collection, { sum: [field], where }))[0].sum[field];
    const [base, orders, fuelings, services, equipment, obligations] = await Promise.all([
      sum(FINANCE, 'amountMinor', [['direction', 'eq', 'expense']]),
      sum('maintenance.work-orders', 'totalCostMinor', [
        ['status', 'eq', 'completed'],
        ['totalCostMinor', 'gt', 0],
      ]),
      sum('fleet.fuelings', 'totalMinor'),
      sum('commercial.service-orders', 'actualCostMinor', [
        ['status', 'eq', 'completed'],
        ['actualCostMinor', 'gt', 0],
      ]),
      commercial.equipmentCosts(),
      sum('fleet.obligations', 'amountMinor', [['status', 'eq', 'open']]),
    ]);
    return base + orders + fuelings + services + obligations + equipment.reduce((n, r) => n + r.payload.amountMinor, 0);
  }

  /** Despesas em aberto com vencimento até a data. Combustível e OS não têm vencimento. */
  async function duePayables(until) {
    const [base, services, paid, obligations] = await Promise.all([
      queries.select(FINANCE, {
        fields: ['id', 'description', 'amountMinor', 'dueDate', 'settlements'],
        where: [
          ['direction', 'eq', 'expense'],
          ['dueDate', 'lte', until],
        ],
      }),
      queries.select('commercial.service-orders', {
        fields: ['id', 'actualCostMinor', 'dueDate'],
        where: [
          ['status', 'eq', 'completed'],
          ['actualCostMinor', 'gt', 0],
          ['dueDate', 'lte', until],
        ],
      }),
      queries.aggregate('finance.payments', { groupBy: ['entryId'], sum: ['amountMinor'] }),
      queries.select('fleet.obligations', {
        where: [
          ['status', 'eq', 'open'],
          ['dueDate', 'lte', until],
        ],
      }),
    ]);
    const payment = new Map(paid.map((x) => [x.entryId, x.sum.amountMinor]));
    return [
      ...base.map((e) => ({ ...e, settledMinor: total(list(e.settlements)) })),
      ...obligations.map(({ payload: p }) => ({
        id: 'obligation:' + p.id,
        description: p.description,
        amountMinor: p.amountMinor,
        dueDate: p.dueDate,
        settledMinor: 0,
      })),
      ...services.map((s) => ({
        id: 'commercial-cost:' + s.id,
        description: 'Custo direto OS ' + s.id,
        amountMinor: s.actualCostMinor,
        dueDate: s.dueDate,
        settledMinor: 0,
      })),
    ].map(({ settlements: _settlements, ...e }) => ({
      ...e,
      balanceMinor: e.amountMinor - e.settledMinor - (payment.get(e.id) ?? 0),
    }));
  }

  /** Quantidade de lançamentos sem data de competência. */
  async function undatedCount() {
    const count = async (collection, where) => (await queries.aggregate(collection, { where }))[0].count;
    const completed = ['status', 'eq', 'completed'],
      undated = ['completedAt', 'empty'];
    const [base, orders, fuelings, services, serviceCosts, freights, equipment] = await Promise.all([
      count(FINANCE, [
        ['occurredAt', 'empty'],
        ['metadata.occurredAt', 'empty'],
      ]),
      count('maintenance.work-orders', [completed, ['totalCostMinor', 'gt', 0], undated]),
      count('fleet.fuelings', [['occurredAt', 'empty']]),
      count('commercial.service-orders', [completed, undated]),
      count('commercial.service-orders', [completed, undated, ['actualCostMinor', 'gt', 0]]),
      count('freight.orders', [completed, undated]),
      commercial.equipmentCosts(),
    ]);
    return (
      base +
      orders +
      fuelings +
      services +
      serviceCosts +
      freights +
      equipment.filter((r) => !r.payload.occurredAt).length
    );
  }
  return Object.freeze({ entries, payables, settle, expenseTotal, duePayables, undatedCount });
}
