import { createProductDocumentService } from '../shared/core.mjs';
export const DOCUMENT_DEFINITIONS = Object.freeze({
  'vehicle-cost': Object.freeze({
    title: 'Custo por veículo',
    columns: Object.freeze([
      'assetId',
      'odometer',
      'expenseMinor',
      'costPerKmMinor',
      'distanceKm',
      'firstReadingAt',
      'lastReadingAt',
      'measurementCount',
    ]),
  }),
  'vehicle-documents': Object.freeze({
    title: 'Documentos da frota',
    columns: Object.freeze(['assetId', 'documentType', 'expiresAt', 'state']),
  }),
  'maintenance-history': Object.freeze({
    title: 'Histórico de ordens de serviço',
    columns: Object.freeze(['id', 'assetId', 'title', 'type', 'status', 'totalCostMinor', 'completedAt']),
  }),
  'fuel-consumption': Object.freeze({
    title: 'Abastecimentos e consumo',
    columns: Object.freeze([
      'id',
      'assetId',
      'odometer',
      'liters',
      'totalMinor',
      'occurredAt',
      'traveledKm',
      'kmPerLiter',
    ]),
  }),
  'operating-cost': Object.freeze({
    title: 'Custos operacionais por veículo',
    columns: Object.freeze([
      'assetId',
      'odometer',
      'expenseMinor',
      'maintenanceMinor',
      'fuelMinor',
      'otherMinor',
      'distanceKm',
      'costPerKmMinor',
    ]),
  }),
  'commercial-margin': Object.freeze({
    title: 'Margem por serviço comercial',
    columns: Object.freeze([
      'id',
      'assetId',
      'customerId',
      'priceMinor',
      'actualCostMinor',
      'marginMinor',
      'settledMinor',
      'balanceMinor',
    ]),
  }),
  'vehicle-profit': Object.freeze({
    title: 'Resultado por veículo',
    columns: Object.freeze(['assetId', 'revenueMinor', 'expenseMinor', 'marginMinor']),
  }),
  'equipment-profit': Object.freeze({
    title: 'Resultado por equipamento',
    columns: Object.freeze(['equipmentId', 'name', 'assetId', 'revenueMinor', 'expenseMinor', 'marginMinor']),
  }),
  'vehicle-utilization': Object.freeze({
    title: 'Ocupação observada por veículo',
    columns: Object.freeze([
      'assetId',
      'windowHours',
      'occupiedHours',
      'serviceHours',
      'freightHours',
      'maintenanceHours',
      'unallocatedHours',
      'utilizationPercent',
      'productiveHours',
    ]),
  }),
  'freight-margin': Object.freeze({
    title: 'Margem por viagem e frete',
    columns: Object.freeze([
      'id',
      'vehicleAssetId',
      'driverPartyId',
      'origin',
      'destination',
      'status',
      'priceMinor',
      'expenseMinor',
      'marginMinor',
      'distanceKm',
      'realizedRevenueMinor',
      'realizedMarginMinor',
      'projectedRevenueMinor',
    ]),
  }),
});
export const createDocumentService = (persistence = null) =>
  createProductDocumentService({ productId: 'fleet-maintenance', definitions: DOCUMENT_DEFINITIONS, persistence });
