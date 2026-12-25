const METRICS = new Set(['odometer', 'hourmeter', 'calendar-days']);
const text = (v, l) => {
    if (typeof v !== 'string' || !v.trim()) throw new TypeError(`${l} is required.`);
    return v.trim();
  },
  positive = (v, l) => {
    if (!Number.isFinite(v) || v <= 0) throw new TypeError(`${l} must be positive.`);
    return v;
  },
  nonNegative = (v, l) => {
    if (!Number.isFinite(v) || v < 0) throw new TypeError(`${l} must be zero or positive.`);
    return v;
  },
  iso = (v, l) => {
    const t = Date.parse(v);
    if (!Number.isFinite(t)) throw new TypeError(`${l} must be a valid date.`);
    return new Date(t).toISOString();
  },
  money = (v, l) => {
    if (!Number.isSafeInteger(v) || v < 0) throw new TypeError(`${l} must be non-negative minor units.`);
    return v;
  };
export function createMaintenancePlan({ id, assetId, name, trigger, metadata = {} } = {}) {
  if (!trigger || !METRICS.has(trigger.metric))
    throw new TypeError('Maintenance trigger metric must be odometer, hourmeter or calendar-days.');
  const interval = positive(trigger.interval, 'Maintenance interval'),
    baseline =
      trigger.metric === 'calendar-days'
        ? iso(trigger.baseline, 'Maintenance calendar baseline')
        : nonNegative(trigger.baseline ?? 0, 'Maintenance meter baseline');
  return Object.freeze({
    id: text(id, 'Maintenance plan id'),
    assetId: text(assetId, 'Asset id'),
    name: text(name, 'Maintenance plan name'),
    trigger: Object.freeze({ metric: trigger.metric, interval, baseline }),
    currentReading: null,
    lastReadingAt: null,
    lastCompletedAt: null,
    metadata: Object.freeze({ ...metadata }),
  });
}
export function maintenanceDueState(plan, { now = new Date().toISOString() } = {}) {
  if (plan.trigger.metric === 'calendar-days') {
    const dueMs = Date.parse(plan.trigger.baseline) + plan.trigger.interval * 86400000,
      nowMs = Date.parse(iso(now, 'Current date'));
    return Object.freeze({ due: nowMs >= dueMs, dueAt: new Date(dueMs).toISOString(), metric: plan.trigger.metric });
  }
  const dueAt = plan.trigger.baseline + plan.trigger.interval,
    current = plan.currentReading ?? plan.trigger.baseline;
  return Object.freeze({
    due: current >= dueAt,
    dueAt,
    current,
    remaining: Math.max(0, dueAt - current),
    metric: plan.trigger.metric,
  });
}
export function createMaintenanceWorkOrder({
  id,
  assetId,
  type = 'corrective',
  title,
  reportedIssue = null,
  priority = 'normal',
  openedAt = new Date().toISOString(),
  sourceRef = null,
} = {}) {
  if (!['preventive', 'corrective'].includes(type))
    throw new TypeError('Maintenance type must be preventive or corrective.');
  return Object.freeze({
    id: text(id, 'Work order id'),
    assetId: text(assetId, 'Asset id'),
    type,
    title: text(title, 'Work order title'),
    reportedIssue,
    status: 'draft',
    priority,
    openedAt: new Date(openedAt).toISOString(),
    sourceRef,
    items: Object.freeze([]),
    totalCostMinor: 0,
  });
}
export function addMaintenanceItem(order, { id, type, sku = null, description, quantity = 1, unitCostMinor = 0 } = {}) {
  if (!['draft', 'authorized'].includes(order.status)) throw new Error('Items can only change before work starts.');
  if (!['part', 'service'].includes(type)) throw new TypeError('Item type must be part or service.');
  if (!(quantity > 0)) throw new TypeError('Quantity must be positive.');
  if (type === 'part' && !String(sku ?? '').trim()) throw new Error('Código SKU é obrigatório para peça da OS.');
  const item = Object.freeze({
      id: text(id, 'Item id'),
      type,
      sku: type === 'part' ? text(sku, 'SKU') : null,
      description: text(description, 'Description'),
      quantity,
      unitCostMinor: money(unitCostMinor, 'Unit cost'),
      totalMinor: Math.round(quantity * unitCostMinor),
    }),
    items = Object.freeze([...order.items, item]);
  return Object.freeze({ ...order, items, totalCostMinor: items.reduce((s, i) => s + i.totalMinor, 0) });
}
export function authorizeMaintenanceOrder(
  order,
  { authorizedByPartyId, authorizedAt = new Date().toISOString() } = {},
) {
  if (order.status !== 'draft') throw new Error('Only draft work order can be authorized.');
  return Object.freeze({
    ...order,
    status: 'authorized',
    authorizedByPartyId: text(authorizedByPartyId, 'Authorizer'),
    authorizedAt: new Date(authorizedAt).toISOString(),
  });
}
export function startMaintenanceOrder(order, { technicianPartyId, startedAt = new Date().toISOString() } = {}) {
  if (order.status !== 'authorized') throw new Error('Only authorized work order can start.');
  return Object.freeze({
    ...order,
    status: 'in-progress',
    technicianPartyId: text(technicianPartyId, 'Technician'),
    startedAt: new Date(startedAt).toISOString(),
  });
}
export function completeMaintenanceOrder(
  order,
  { completedAt = new Date().toISOString(), meterReading = null, notes = null } = {},
) {
  if (order.status !== 'in-progress') throw new Error('Only in-progress work order can complete.');
  return Object.freeze({
    ...order,
    status: 'completed',
    completedAt: new Date(completedAt).toISOString(),
    meterReading,
    notes,
  });
}
export function cancelMaintenanceOrder(order, { reason, cancelledAt = new Date().toISOString() } = {}) {
  if (['completed', 'cancelled'].includes(order.status)) throw new Error('Closed work order cannot be cancelled.');
  return Object.freeze({
    ...order,
    status: 'cancelled',
    cancelReason: text(reason, 'Cancel reason'),
    cancelledAt: new Date(cancelledAt).toISOString(),
  });
}
