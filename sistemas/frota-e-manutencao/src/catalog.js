import { localMidnight } from './analytics.js';
import { createEntityRepository } from '../shared/core.mjs';
import { createQueries } from '../shared/query.mjs';
const text = (v, l) => {
    if (typeof v !== 'string' || !v.trim()) throw new TypeError(`${l} is required.`);
    return v.trim();
  },
  day = (v, l) => {
    if (!Number.isFinite(Date.parse(v))) throw new TypeError(`${l} must be a valid date.`);
    return new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? localMidnight(v) : v).toISOString();
  },
  money = (v, l) => {
    if (!Number.isSafeInteger(v) || v <= 0) throw new TypeError(`${l} must be positive minor units.`);
    return v;
  };
export function createFleetDriver({
  partyId,
  licenseNumber,
  licenseCategory,
  licenseExpiresAt,
  status = 'active',
} = {}) {
  return Object.freeze({
    partyId: text(partyId, 'Driver party id'),
    licenseNumber: text(licenseNumber, 'License number'),
    licenseCategory: text(licenseCategory, 'License category'),
    licenseExpiresAt: day(licenseExpiresAt, 'License expiry'),
    status,
  });
}
export function createFleetSupplier({ partyId, name = '', categories = [] } = {}) {
  return Object.freeze({
    partyId: text(partyId, 'Supplier party id'),
    name: String(name).trim(),
    categories: Object.freeze([...new Set(categories.map((v) => text(v, 'Supplier category')))]),
  });
}
export function createFleetTire({
  id,
  serialNumber,
  assetId = null,
  position = null,
  status = 'stock',
  installedAt = null,
  odometerAtInstall = null,
} = {}) {
  return Object.freeze({
    id: text(id, 'Tire id'),
    serialNumber: text(serialNumber, 'Tire serial'),
    assetId,
    position,
    status,
    installedAt,
    odometerAtInstall,
  });
}
export function createFleetDocument({ id, assetId, type, number, expiresAt } = {}) {
  return Object.freeze({
    id: text(id, 'Document id'),
    assetId: text(assetId, 'Asset id'),
    type: text(type, 'Document type'),
    number: text(number, 'Document number'),
    expiresAt: day(expiresAt, 'Document expiry'),
  });
}
export function createFleetFueling({
  id,
  assetId,
  liters,
  unitPriceMinor,
  odometer,
  occurredAt,
  supplierPartyId = null,
  driverPartyId = null,
  fuelType = 'diesel',
  fullTank = false,
  receiptRef = null,
  historical = false,
  originalTotalMinor = null,
} = {}) {
  if (!Number.isFinite(liters) || liters <= 0) throw new TypeError('Litros devem ser positivos.');
  if (!(historical && odometer === null) && (!Number.isFinite(odometer) || odometer < 0))
    throw new TypeError('Quilometragem inválida.');
  const price = historical ? Number(unitPriceMinor) : money(unitPriceMinor, 'Unit price');
  if (!Number.isFinite(price) || price <= 0) throw Error('Preço inválido.');
  const totalMinor = historical && originalTotalMinor != null ? originalTotalMinor : Math.round(liters * price);
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) throw new TypeError('Total inválido.');
  if (!['diesel', 'diesel-s10', 'gasoline', 'ethanol', 'other'].includes(fuelType))
    throw new TypeError('Combustível inválido.');
  return Object.freeze({
    id: text(id, 'Fueling id'),
    assetId: text(assetId, 'Asset id'),
    liters,
    unitPriceMinor: price,
    odometer,
    ...(historical ? { historical: true } : {}),
    occurredAt: day(occurredAt, 'Fueling date'),
    supplierPartyId,
    driverPartyId,
    fuelType,
    fullTank: fullTank === true || fullTank === 'yes',
    receiptRef: typeof receiptRef === 'string' ? receiptRef.trim() : null,
    totalMinor,
  });
}
// Abastecimentos e fretes concluídos são fatos de medição. A maior leitura é projetada na consulta,
// sem uma segunda gravação que poderia falhar ou duplicar o fato.
export function createFleetRepositories(p) {
  const queries = createQueries(p);
  const rawVehicles = createEntityRepository(p, { collection: 'fleet.vehicles', idOf: (v) => v.assetId });
  const project = (record, meters) =>
    record
      ? {
          ...record,
          payload: {
            ...record.payload,
            odometer: Math.max(Number(record.payload.odometer ?? 0), meters?.odometer ?? 0),
            hourmeter: Math.max(Number(record.payload.hourmeter ?? 0), meters?.hourmeter ?? 0),
          },
        }
      : record;
  async function measuredOdometers(assetId) {
    const only = (field) => (assetId == null ? [] : [[field, 'eq', assetId]]);
    const [fuel, freights, departures, maintenance, legacy, plans] = await Promise.all([
      queries.aggregate('fleet.fuelings', {
        groupBy: ['assetId'],
        max: ['odometer'],
        where: only('assetId'),
      }),
      queries.aggregate('freight.orders', {
        groupBy: ['vehicleAssetId'],
        max: ['odometerEnd'],
        where: [['status', 'eq', 'completed'], ...only('vehicleAssetId')],
      }),
      queries.aggregate('freight.orders', {
        groupBy: ['vehicleAssetId'],
        max: ['odometerStart'],
        where: [['status', 'in', ['in-transit', 'completed', 'cancelled']], ...only('vehicleAssetId')],
      }),
      queries.aggregate('maintenance.work-orders', {
        groupBy: ['assetId', 'meterMetric'],
        max: ['meterReading'],
        where: [
          ['status', 'eq', 'completed'],
          ['type', 'eq', 'preventive'],
          ['meterMetric', 'in', ['odometer', 'hourmeter']],
          ...only('assetId'),
        ],
      }),
      queries.aggregate('maintenance.work-orders', {
        groupBy: ['assetId', 'sourceRef'],
        max: ['meterReading'],
        where: [
          ['status', 'eq', 'completed'],
          ['type', 'eq', 'preventive'],
          ['meterMetric', 'empty', null],
          ...only('assetId'),
        ],
      }),
      queries.select('maintenance.plans', { fields: ['$id', 'assetId', 'trigger.metric'], where: only('assetId') }),
    ]);
    const result = new Map();
    const keep = (id, metric, value) => {
      if (!id || !['odometer', 'hourmeter'].includes(metric) || !Number.isFinite(value) || value < 0) return;
      const r = result.get(id) ?? {};
      r[metric] = Math.max(r[metric] ?? 0, value);
      result.set(id, r);
    };
    for (const x of fuel) keep(x.assetId, 'odometer', x.max.odometer);
    for (const x of freights) keep(x.vehicleAssetId, 'odometer', x.max.odometerEnd);
    for (const x of departures) keep(x.vehicleAssetId, 'odometer', x.max.odometerStart);
    for (const x of maintenance) keep(x.assetId, x.meterMetric, x.max.meterReading);
    const planById = new Map(plans.map((p) => [p.$id, p]));
    for (const x of legacy) {
      const plan = planById.get(x.sourceRef);
      if (plan?.assetId === x.assetId) keep(x.assetId, plan['trigger.metric'], x.max.meterReading);
    }

    return result;
  }
  const vehicles = Object.freeze({
    ...rawVehicles,
    async get(id, o) {
      const record = await rawVehicles.get(id, o);
      return record ? project(record, (await measuredOdometers(id)).get(id)) : record;
    },
    async list(o) {
      const [records, max] = await Promise.all([rawVehicles.list(o), measuredOdometers()]);
      return records.map((r) => project(r, max.get(r.payload.assetId)));
    },
    /** Placas e situação, para telas que não precisam de leituras nem do cadastro completo. */
    async plates() {
      const found = await queries.select('fleet.vehicles', { fields: ['assetId', 'plate', 'archivedAt'] });
      return found.map((v) => ({ assetId: v.assetId, plate: v.plate, archivedAt: v.archivedAt }));
    },
  });
  return Object.freeze({
    vehicles,
    drivers: createEntityRepository(p, { collection: 'fleet.drivers', idOf: (v) => v.partyId }),
    suppliers: createEntityRepository(p, { collection: 'fleet.suppliers', idOf: (v) => v.partyId }),
    tires: createEntityRepository(p, { collection: 'fleet.tires' }),
    documents: createEntityRepository(p, { collection: 'fleet.documents' }),
    fuelings: createEntityRepository(p, { collection: 'fleet.fuelings' }),
  });
}
