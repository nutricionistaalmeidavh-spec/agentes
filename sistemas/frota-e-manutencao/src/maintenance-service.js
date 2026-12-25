import { createEntityRepository } from '../shared/core.mjs';
import {
  addMaintenanceItem,
  authorizeMaintenanceOrder,
  cancelMaintenanceOrder,
  completeMaintenanceOrder,
  createMaintenancePlan,
  createMaintenanceWorkOrder,
  maintenanceDueState,
  startMaintenanceOrder,
} from '../shared/domain-maintenance.mjs';
import { createQueries } from '../shared/query.mjs';
import { preventiveAlert, warningLead } from './refinements.js';

const required = (record, label) => {
  if (!record) throw new Error(`${label} not found.`);
  return record;
};
/** Planos preventivos e ordens de serviço. `verifyParts` confere o estoque antes da conclusão. */
export function createMaintenanceService({ persistence, fleet, assertVehicle, verifyParts }) {
  const queries = createQueries(persistence);
  const plans = createEntityRepository(persistence, { collection: 'maintenance.plans' });
  const orders = createEntityRepository(persistence, { collection: 'maintenance.work-orders' });
  async function mut(id, fn, input) {
    const c = required(await orders.get(id), 'Work order');
    if (input?.expectedVersion != null && Number(input.expectedVersion) !== c.version)
      throw new Error('A ordem de serviço mudou. Reabra antes de continuar.');
    return orders.save(fn(c.payload, input), { expectedVersion: c.version });
  }
  async function savePlan(input, { create = false } = {}) {
    const { expectedVersion, ...changes } = input ?? {};
    const id = String(changes.id ?? '').trim();
    const prior = id ? await plans.get(id) : null;
    if (create && prior) throw new Error('Já existe um plano com esse código.');
    if (!create && !prior) throw new Error('Plano não encontrado.');
    const version = prior?.version ?? 0;
    if (expectedVersion != null && Number(expectedVersion) !== version)
      throw new Error('O plano foi alterado. Atualize antes de salvar.');
    await assertVehicle(changes.assetId ?? prior?.payload.assetId);
    if (create) {
      const p = createMaintenancePlan(changes);
      warningLead(p.trigger.metric, p.trigger.interval, p.metadata.warningLead);
      return plans.save(p, { expectedVersion: 0 });
    }
    const current = prior.payload;
    const candidate = { ...current, ...changes, trigger: { ...current.trigger, ...changes.trigger } };
    const checked = createMaintenancePlan({ ...candidate, metadata: { ...current.metadata, ...changes.metadata } });
    warningLead(checked.trigger.metric, checked.trigger.interval, checked.metadata.warningLead);
    return plans.save(
      {
        ...current,
        ...checked,
        currentReading: current.currentReading,
        lastReadingAt: current.lastReadingAt,
        lastCompletedAt: current.lastCompletedAt,
      },
      { expectedVersion: version },
    );
  }
  async function createOrder(input) {
    await assertVehicle(input?.assetId);
    if (input?.type === 'preventive') {
      if (!input?.sourceRef) throw new Error('Escolha o plano preventivo para a OS.');
      const plan = required(await plans.get(input.sourceRef), 'Preventive plan');
      if (plan.payload.assetId !== input.assetId) throw new Error('Plano preventivo não pertence a este veículo.');
    }
    return orders.save(createMaintenanceWorkOrder(input), { expectedVersion: 0 });
  }
  async function livePlanRecords(vehicleRecords) {
    const [v, all, lastOrders] = await Promise.all([
      vehicleRecords ?? fleet.vehicles.list(),
      plans.list(),
      queries.latest('maintenance.work-orders', {
        partition: ['sourceRef', 'assetId'],
        by: 'completedAt',
        where: [
          ['status', 'eq', 'completed'],
          ['type', 'eq', 'preventive'],
        ],
      }),
    ]);
    const lastByPlan = new Map();
    for (const { payload } of lastOrders) {
      const key = payload.sourceRef + '|' + payload.assetId;
      if (!lastByPlan.has(key)) lastByPlan.set(key, payload);
    }
    const vehicles = new Map(v.map((x) => [x.payload.assetId, x.payload]));
    return all.map((record) => {
      const p = record.payload,
        metric = p.trigger.metric;
      const last = lastByPlan.get(p.id + '|' + p.assetId);
      let baseline = p.trigger.baseline;
      if (last) baseline = metric === 'calendar-days' ? last.completedAt : Number(last.meterReading ?? baseline);
      const reading = metric === 'calendar-days' ? null : Number(vehicles.get(p.assetId)?.[metric] ?? baseline);
      const effective = {
        ...p,
        trigger: { ...p.trigger, baseline },
        currentReading: metric === 'calendar-days' ? null : Math.max(reading, Number(baseline)),
        lastCompletedAt: last?.completedAt ?? p.lastCompletedAt,
      };
      const due = maintenanceDueState(effective),
        remaining =
          metric === 'calendar-days' ? Math.ceil((Date.parse(due.dueAt) - Date.now()) / 86400000) : due.remaining;
      return {
        ...record,
        due: {
          ...due,
          ...preventiveAlert({
            metric,
            interval: p.trigger.interval,
            remaining,
            due: due.due,
            lead: p.metadata?.warningLead,
          }),
        },
        lastCompletedAt: effective.lastCompletedAt,
      };
    });
  }
  async function finishOrder(input) {
    const current = required(await orders.get(input.id), 'Work order');
    if (input.expectedVersion != null && Number(input.expectedVersion) !== current.version)
      throw new Error('A ordem de serviço mudou. Reabra antes de continuar.');
    if (current.payload.status !== 'in-progress') throw new Error('Only in-progress work order can complete.');
    const v = await assertVehicle(current.payload.assetId);
    let meterReading = input.meterReading,
      meterMetric = null;
    if (current.payload.type === 'preventive' && current.payload.sourceRef) {
      const plan = required(await plans.get(current.payload.sourceRef), 'Preventive plan');
      if (plan.payload.assetId !== current.payload.assetId) throw new Error('Plano não pertence ao veículo da OS.');
      const metric = plan.payload.trigger.metric;
      if (metric !== 'calendar-days') {
        meterMetric = metric;
        const currentReading = Number(v.payload[metric] ?? 0);
        meterReading = meterReading == null ? currentReading : Number(meterReading);
        if (!Number.isFinite(meterReading) || meterReading < currentReading)
          throw new Error('Leitura de conclusão inferior à leitura canônica do veículo.');
      }
    }
    await verifyParts(current.payload);
    const next = completeMaintenanceOrder(current.payload, { ...input, meterReading });
    return orders.save({ ...next, ...(meterMetric ? { meterMetric } : {}) }, { expectedVersion: current.version });
  }
  const screens = {
    'preventive-plans': {
      kind: 'table-form',
      load: async () => ({ rows: await livePlanRecords() }),
      actions: { create: (i) => savePlan(i, { create: true }), save: (i) => savePlan(i) },
    },
    'work-orders': {
      kind: 'workflow',
      load: async () => ({ rows: await orders.list() }),
      actions: {
        create: createOrder,
        addItem: ({ id, item, expectedVersion }) => mut(id, addMaintenanceItem, { ...item, expectedVersion }),
        authorize: ({ id, ...i }) => mut(id, authorizeMaintenanceOrder, i),
        start: ({ id, ...i }) => mut(id, startMaintenanceOrder, i),
        complete: finishOrder,
        cancel: ({ id, ...i }) => mut(id, cancelMaintenanceOrder, i),
      },
    },
  };
  return Object.freeze({ screens, orders, livePlanRecords });
}
