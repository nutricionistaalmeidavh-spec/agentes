export const normalizeSearch = (v) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
export function searchRows(rows, query) {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return rows;
  return rows.filter((r) => {
    const p = r.payload ?? r;
    const value = normalizeSearch(
      JSON.stringify(p, (_k, v) => (typeof v === 'string' && v.startsWith('data:image/') ? '' : v)),
    );
    return terms.every((t) => value.includes(t));
  });
}
export function pageOptions({ limit = 50, offset = 0, search = '' } = {}) {
  return {
    limit: Math.min(100, Math.max(1, Math.floor(Number(limit) || 50))),
    offset: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(offset) || 0))),
    search: normalizeSearch(search).slice(0, 200),
  };
}
export function paginateRows(rows, page = 1, size = 50) {
  const { limit } = pageOptions({ limit: size });
  const total = rows.length,
    pages = Math.max(1, Math.ceil(total / limit)),
    current = Math.min(pages, Math.max(1, Math.floor(Number(page) || 1)));
  return { rows: rows.slice((current - 1) * limit, current * limit), total, pages, page: current, limit };
}
export const PAGED_COLLECTIONS = Object.freeze({
  fuelings: 'fleet.fuelings',
  tires: 'fleet.tires',
  documents: 'fleet.documents',
  drivers: 'fleet.drivers',
  suppliers: 'fleet.suppliers',
  customers: 'commercial.customers',
  'service-team': 'commercial.people',
  'work-orders': 'maintenance.work-orders',
  checklists: 'fleet-maintenance.checklists',
  'freight-routes': 'freight.routes',
  'freight-contracts': 'freight.contracts',
});
// Listas derivadas de várias coleções: calculadas no servidor, entregues por página com os totais.
export const PAGED_LEDGERS = Object.freeze(['finance', 'payables', 'receivables', 'freight-receivables']);
export function pageLedger(rows, options) {
  const { limit, offset, search } = pageOptions(options),
    found = searchRows(rows, search),
    start = Math.min(offset, Math.max(0, Math.floor((found.length - 1) / limit) * limit)),
    totals = { incomeMinor: 0, expenseMinor: 0, balanceMinor: 0 };
  for (const { payload: p } of rows) {
    if (p.direction === 'income') totals.incomeMinor += p.amountMinor;
    else if (p.direction === 'expense') totals.expenseMinor += p.amountMinor;
    totals.balanceMinor += p.balanceMinor ?? 0;
  }
  return {
    rows: found.slice(start, start + limit),
    totals,
    pagination: { total: found.length, offset: start, limit },
  };
}
export function lookupDependencies(screen, action) {
  if (screen === 'fleet-import' || (screen === 'reports' && ['csv', 'issue'].includes(action))) return ['fleet'];
  if (screen === 'freights' && action === 'create') return ['freight-routes', 'freight-contracts'];
  if (screen === 'freights' && action === 'dispatch') return ['fleet', 'drivers'];
  if (screen === 'service-orders' && action === 'create') return ['fleet', 'customers', 'equipment', 'service-team'];
  if (screen === 'equipment-plans' && action === 'save') return ['equipment'];
  if (screen === 'work-orders' && action === 'create') return ['fleet', 'preventive-plans'];
  if (screen === 'fuelings' && action === 'create') return ['fleet', 'suppliers', 'drivers'];
  if (
    (['equipment', 'preventive-plans', 'documents', 'checklists'].includes(screen) &&
      ['save', 'create'].includes(action)) ||
    (screen === 'tires' && action === 'install') ||
    (screen === 'finance' && action === 'addExpense')
  )
    return ['fleet'];
  return [];
}
// Troca identificadores internos (prefixo:uuid) por um código curto legível.
export const readableRef = (s) =>
  String(s ?? '').replace(
    /(?:[a-z][a-z-]*:)?([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    (_m, g) => 'Nº ' + g.slice(0, 6).toUpperCase(),
  );
export function buildAlerts({
  documents = [],
  plans = [],
  equipmentPlans = [],
  vehicles = [],
  drivers = [],
  people = [],
  equipment = [],
  receivables = [],
  freightReceivables = [],
  payables = [],
  canFinance = false,
  now = new Date().toISOString(),
} = {}) {
  const current = Date.parse(now),
    groups = new Map();
  const add = (screen, severity, label, reference) => {
    const key = screen + ':' + severity + ':' + label,
      group = groups.get(key) ?? { id: key, screen, severity, label, count: 0, examples: [] };
    group.count++;
    if (group.examples.length < 3 && reference) group.examples.push(readableRef(reference));
    groups.set(key, group);
  };
  const due = (date, screen, label, ref) => {
    const delta = Date.parse(date) - current;
    if (!Number.isFinite(delta)) return;
    if (delta < 0) add(screen, 'critical', label + ' vencido(a)', ref);
    else if (delta <= 30 * 86400000) add(screen, 'warning', label + ' próximo(a) do vencimento', ref);
  };
  documents.forEach((p) => due(p.expiresAt, 'documents', 'Documento', p.assetId + ' · ' + p.id));
  plans.forEach((r) => {
    if (r.due?.due)
      add('preventive-plans', 'critical', 'Preventiva pendente', r.payload?.assetId + ' · ' + r.payload?.name);
    else if (r.due?.state === 'upcoming')
      add(
        'preventive-plans',
        'warning',
        'Preventiva próxima do vencimento',
        r.payload?.assetId + ' · ' + r.payload?.name,
      );
  });
  equipmentPlans.forEach((r) => {
    const p = r.payload;
    if (p?.state === 'overdue' || p?.state === 'upcoming')
      add(
        'equipment-plans',
        p.state === 'overdue' ? 'critical' : 'warning',
        'Preventiva do equipamento',
        p.assetId + ' · ' + p.name,
      );
  });
  vehicles.forEach((v) => {
    if (v.state === 'blocked' && !v.reasons?.includes('Veículo arquivado'))
      add('field', 'critical', 'Veículo bloqueado', v.plate ?? v.assetId);
  });
  drivers.filter((p) => p.status !== 'inactive').forEach((p) => due(p.licenseExpiresAt, 'drivers', 'CNH', p.partyId));
  people
    .filter((p) => p.active !== false)
    .forEach((p) => due(p.qualificationExpiresAt, 'service-team', 'Qualificação', p.name));
  equipment.forEach((p) => {
    if (p.inspectionStatus === 'blocked' || !p.inspectionDue)
      add('equipment', 'critical', 'Inspeção bloqueada ou ausente', p.name);
    else due(p.inspectionDue, 'equipment', 'Inspeção', p.name);
  });
  if (canFinance)
    for (const [list, screen, label] of [
      [receivables, 'receivables', 'Recebimento de serviço'],
      [freightReceivables, 'freight-receivables', 'Recebimento de frete'],
      [payables, 'payables', 'Pagamento'],
    ])
      for (const p of list) if (p.balanceMinor > 0) due(p.dueDate, screen, label, p.description ?? p.id);
  return [...groups.values()].sort(
    (a, b) =>
      Number(b.severity === 'critical') - Number(a.severity === 'critical') ||
      b.count - a.count ||
      a.label.localeCompare(b.label, 'pt-BR'),
  );
}
