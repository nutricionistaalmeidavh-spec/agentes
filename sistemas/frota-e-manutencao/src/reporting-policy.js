// Deny financial report types by default, including future report types.
const operational = new Set([
  'vehicle-documents',
  'vehicle-utilization',
  'availability',
  'checklist-history',
  'tire-history',
  'stock-position',
  'stock-movement',
  'preventive-status',
  'driver-productivity',
]);
export const isFinancialReport = (type) => typeof type === 'string' && !operational.has(type);
