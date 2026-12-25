// Índices das coleções que crescem com o uso. A ordem dos campos segue as consultas reais:
// primeiro igualdade, depois intervalo, por fim os valores lidos sem abrir o documento.
// `covering` repete as colunas do filtro parcial; sem elas o SQLite ainda visita a tabela.
export const RECORD_INDEXES = Object.freeze([
  { name: 'fuel_odometer', collection: 'fleet.fuelings', fields: ['assetId', 'odometer'] },
  { name: 'fuel_total', collection: 'fleet.fuelings', fields: ['totalMinor', 'liters'], covering: true },
  {
    name: 'fuel_period',
    collection: 'fleet.fuelings',
    fields: ['occurredAt', 'assetId', 'totalMinor', 'liters', 'odometer'],
  },
  { name: 'freight_vehicle', collection: 'freight.orders', fields: ['status', 'vehicleAssetId', 'odometerEnd'] },
  {
    name: 'freight_departure_meter',
    collection: 'freight.orders',
    fields: ['status', 'vehicleAssetId', 'odometerStart'],
  },
  {
    name: 'order_meter',
    collection: 'maintenance.work-orders',
    fields: ['status', 'type', 'meterMetric', 'assetId', 'meterReading'],
  },
  { name: 'freight_completed', collection: 'freight.orders', fields: ['status', 'completedAt'] },
  { name: 'order_asset', collection: 'maintenance.work-orders', fields: ['status', 'assetId'] },
  {
    name: 'order_completed',
    collection: 'maintenance.work-orders',
    fields: ['status', 'completedAt', 'totalCostMinor'],
  },
  {
    name: 'order_plan',
    collection: 'maintenance.work-orders',
    fields: ['status', 'type', 'sourceRef', 'assetId', 'completedAt'],
  },
  { name: 'service_asset', collection: 'commercial.service-orders', fields: ['status', 'assetId'] },
  { name: 'service_completed', collection: 'commercial.service-orders', fields: ['status', 'completedAt'] },
  { name: 'finance_date', collection: 'fleet-maintenance.finance', fields: ['occurredAt', 'metadata.occurredAt'] },
  { name: 'finance_due', collection: 'fleet-maintenance.finance', fields: ['direction', 'dueDate'] },
  {
    name: 'finance_total',
    collection: 'fleet-maintenance.finance',
    fields: ['direction', 'amountMinor'],
    covering: true,
  },
  { name: 'finance_kind', collection: 'fleet-maintenance.finance', fields: ['allocation.kind'] },
  { name: 'payment_entry', collection: 'finance.payments', fields: ['entryId', 'amountMinor'] },
  { name: 'document_expiry', collection: 'fleet.documents', fields: ['expiresAt'] },
  { name: 'tire_status', collection: 'fleet.tires', fields: ['status', 'assetId'] },
  {
    name: 'checklist_latest',
    collection: 'fleet-maintenance.checklists',
    fields: ['fieldInspection', 'assetId', 'templateId', 'capturedAt'],
  },
  { name: 'obligation_due', collection: 'fleet.obligations', fields: ['status', 'dueDate'] },
  { name: 'rental_asset', collection: 'fleet.rentals', fields: ['assetId', 'status', 'from'] },
  { name: 'rental_measure_period', collection: 'fleet.rental-measurements', fields: ['rentalId', 'from'] },
  { name: 'alert_date', collection: 'tracking.alerts', fields: ['at'] },
  { name: 'alert_asset_date', collection: 'tracking.alerts', fields: ['assetId', 'at'] },
  { name: 'audit_date', collection: 'security-audit', fields: ['at'] },
]);
