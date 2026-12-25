import { createQueries } from '../shared/query.mjs';
import { periodWhere, hasPeriod } from './periods.js';
const O = 'fleet.obligations',
  R = 'fleet.rentals',
  M = 'fleet.rental-measurements';
const required = (v, name, max = 180) => {
  const s = String(v ?? '').trim();
  if (!s || s.length > max) throw Error('Confira ' + name + '.');
  return s;
};
const day = (v) => {
  if (
    typeof v !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    !Number.isFinite(Date.parse(v)) ||
    new Date(v).toISOString().slice(0, 10) !== v
  )
    throw Error('Data inválida.');
  return v;
};
const iso = (v) => day(v) + 'T12:00:00.000Z';
const money = (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('Informe valor positivo em centavos.');
  return n;
};
const version = (i, old) => {
  if (Number(i.expectedVersion ?? 0) !== (old?.version ?? 0))
    throw Error('Registro atualizado. Reabra para continuar.');
};
const dateNow = () => new Date().toISOString();
export function createFleetAdministration({ persistence, assertVehicle }) {
  const queries = createQueries(persistence);
  const get = (c, id) => persistence.getRecord(c, String(id ?? ''));
  const put = (c, id, payload, old) => persistence.putRecord(c, id, payload, { expectedVersion: old?.version ?? 0 });
  const exists = async (c, id) => {
    const row = await get(c, id);
    if (!row) throw Error('Registro não encontrado.');
    return row;
  };
  async function vehicle(id) {
    const v = await assertVehicle(id);
    if (v.payload.archivedAt) throw Error('Veículo arquivado.');
    return v;
  }
  async function payments(id) {
    return (
      await queries.aggregate('finance.payments', {
        sum: ['amountMinor'],
        where: [['entryId', 'eq', 'obligation:' + id]],
      })
    )[0].sum.amountMinor;
  }
  async function obligation(i) {
    const id = required(i.id, 'identificador'),
      old = await get(O, id);
    version(i, old);
    if (old) throw Error('Use a alteração de situação; os dados originais são preservados.');
    await vehicle(i.assetId);
    if (!['fine', 'ipva', 'insurance'].includes(i.type)) throw Error('Tipo de obrigação inválido.');
    const dueDate = iso(i.dueDate),
      occurredAt = iso(i.occurredAt);
    if (dueDate < occurredAt) throw Error('Vencimento anterior à competência.');
    return put(
      O,
      id,
      {
        id,
        assetId: i.assetId,
        type: i.type,
        reference: required(i.reference, 'referência'),
        description: required(i.description, 'descrição'),
        amountMinor: money(i.amountMinor),
        dueDate,
        occurredAt,
        status: 'open',
        events: [],
      },
      old,
    );
  }
  async function obligationStatus(i) {
    const old = await exists(O, i.id);
    version(i, old);
    const p = old.payload;
    if (p.status === 'cancelled' || !['open', 'contested', 'cancelled'].includes(i.status) || p.status === i.status)
      throw Error('Transição inválida.');
    if (await payments(p.id)) throw Error('Há pagamentos registrados. Preserve o lançamento e ajuste no financeiro.');
    return put(
      O,
      p.id,
      {
        ...p,
        status: i.status,
        events: [...p.events, { status: i.status, reason: required(i.reason, 'motivo'), at: dateNow() }],
      },
      old,
    );
  }
  async function rental(i) {
    const id = required(i.id, 'contrato'),
      old = await get(R, id);
    version(i, old);
    if (old) throw Error('Contrato já cadastrado.');
    await vehicle(i.assetId);
    await exists('commercial.customers', i.customerId);
    const from = day(i.from),
      to = day(i.to);
    if (to < from) throw Error('Período inválido.');
    const overlap = (
      await queries.select(R, {
        where: [
          ['assetId', 'eq', i.assetId],
          ['status', 'eq', 'active'],
        ],
      })
    ).some((r) => r.payload.from <= to && r.payload.to >= from);
    if (overlap) throw Error('Veículo já possui locação neste período.');
    return put(
      R,
      id,
      {
        id,
        assetId: i.assetId,
        customerId: i.customerId,
        from,
        to,
        rateMinor: money(i.rateMinor),
        unit: required(i.unit, 'unidade', 40),
        status: 'active',
        events: [],
      },
      old,
    );
  }
  async function rentalStatus(i) {
    const old = await exists(R, i.id);
    version(i, old);
    const p = old.payload;
    if (p.status !== 'active') throw Error('Contrato não está ativo.');
    const at = day(i.at),
      reason = required(i.reason, 'observação');
    if (i.operation === 'renew') {
      if (at <= p.to) throw Error('Renovação deve ampliar o prazo.');
      const conflict = (
        await queries.select(R, {
          where: [
            ['assetId', 'eq', p.assetId],
            ['status', 'eq', 'active'],
          ],
        })
      ).some((r) => r.id !== p.id && r.payload.from <= at && r.payload.to >= p.from);
      if (conflict) throw Error('Renovação conflita com outro contrato.');
      return put(
        R,
        p.id,
        { ...p, to: at, events: [...p.events, { operation: 'renew', at, reason, previousTo: p.to }] },
        old,
      );
    }
    if (i.operation !== 'return' || at < p.from) throw Error('Devolução inválida.');
    const measures = await queries.select(M, { where: [['rentalId', 'eq', p.id]] });
    if (measures.some((r) => r.payload.to > at)) throw Error('Há medição posterior à devolução informada.');
    return put(
      R,
      p.id,
      { ...p, status: 'returned', returnedAt: at, events: [...p.events, { operation: 'return', at, reason }] },
      old,
    );
  }
  async function measurement(i) {
    const contract = (await exists(R, i.rentalId)).payload,
      id = required(i.id, 'medição'),
      old = await get(M, id);
    version(i, old);
    if (old) throw Error('Medição já registrada.');
    const from = day(i.from),
      to = day(i.to),
      dueDate = iso(i.dueDate);
    if (from < contract.from || to < from || to > (contract.returnedAt ?? contract.to) || dueDate < iso(to))
      throw Error('Medição fora do período ou vencimento inválido.');
    const existing = await queries.select(M, { where: [['rentalId', 'eq', contract.id]] });
    if (existing.some((r) => r.payload.from <= to && r.payload.to >= from)) throw Error('Período já medido.');
    const quantity = Number(i.quantity),
      amountMinor = Math.round(quantity * contract.rateMinor);
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isSafeInteger(amountMinor) || amountMinor <= 0)
      throw Error('Quantidade ou total inválido.');
    return put(
      M,
      id,
      {
        id,
        rentalId: contract.id,
        assetId: contract.assetId,
        customerId: contract.customerId,
        from,
        to,
        occurredAt: iso(to),
        dueDate,
        quantity,
        rateMinor: contract.rateMinor,
        amountMinor,
        settlements: [],
      },
      old,
    );
  }
  async function receive(i) {
    const old = await exists(M, i.id);
    version(i, old);
    const p = old.payload;
    const amountMinor = money(i.amountMinor),
      paymentId = required(i.paymentId, 'comprovante');
    if (p.settlements.some((s) => s.id === paymentId)) throw Error('Recebimento já registrado.');
    if (amountMinor > p.amountMinor - p.settlements.reduce((n, s) => n + s.amountMinor, 0))
      throw Error('Valor excede saldo.');
    return put(
      M,
      p.id,
      {
        ...p,
        settlements: [
          ...p.settlements,
          { id: paymentId, amountMinor, receivedAt: iso(i.paidAt), paidAt: iso(i.paidAt) },
        ],
      },
      old,
    );
  }
  async function load() {
    const [obligations, rentals, measurements, vehicles, customers, paid] = await Promise.all([
      queries.select(O, { orderBy: 'dueDate' }),
      queries.select(R, { orderBy: 'to' }),
      queries.select(M, { orderBy: 'occurredAt', desc: true }),
      queries.select('fleet.vehicles', { fields: ['assetId', 'plate', 'archivedAt'] }),
      queries.select('commercial.customers', { fields: ['$id', 'name'] }),
      queries.aggregate('finance.payments', { groupBy: ['entryId'], sum: ['amountMinor'] }),
    ]);
    const byId = new Map(paid.map((x) => [x.entryId, x.sum.amountMinor]));
    return {
      obligations: obligations.map((r) => ({
        ...r,
        payload: { ...r.payload, paidMinor: byId.get('obligation:' + r.id) ?? 0 },
      })),
      rentals,
      measurements,
      vehicles: vehicles.filter((v) => !v.archivedAt),
      customers,
    };
  }
  return {
    kind: 'workspace',
    load,
    actions: { obligation, obligationStatus, rental, rentalStatus, measurement, receive },
  };
}
export async function administrationFinance(persistence, period) {
  const q = createQueries(persistence),
    filters = hasPeriod(period) ? periodWhere('occurredAt', period) : [];
  const [obligations, measurements] = await Promise.all([
    q.select(O, { where: [['status', 'eq', 'open'], ...filters] }),
    q.select(M, { where: filters }),
  ]);
  return [
    ...obligations.map((r) => ({
      ...r,
      id: 'obligation:' + r.id,
      derived: true,
      payload: {
        id: 'obligation:' + r.id,
        direction: 'expense',
        amountMinor: r.payload.amountMinor,
        description: r.payload.description,
        dueDate: r.payload.dueDate,
        occurredAt: r.payload.occurredAt,
        allocation: { kind: 'vehicle', id: r.payload.assetId },
        metadata: { category: r.payload.type, source: 'fleet-obligation' },
        settlements: [],
      },
    })),
    ...measurements.map((r) => ({
      ...r,
      id: 'rental:' + r.id,
      derived: true,
      payload: {
        id: 'rental:' + r.id,
        direction: 'income',
        amountMinor: r.payload.amountMinor,
        description: 'Medição de locação ' + r.payload.rentalId,
        dueDate: r.payload.dueDate,
        occurredAt: r.payload.occurredAt,
        partyId: r.payload.customerId,
        allocation: { kind: 'vehicle', id: r.payload.assetId },
        metadata: { category: 'rental', source: 'fleet-rental' },
        settlements: r.payload.settlements,
      },
    })),
  ];
}
