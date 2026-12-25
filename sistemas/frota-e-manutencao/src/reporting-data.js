import { reportFilter, localReportDay, financeAsset } from './refinements.js';
import { DOCUMENT_DEFINITIONS } from './documents.js';
const d = (title, columns, note = '') => ({ title, columns: columns.split(' '), note });
export const EXTRA_REPORTS = Object.freeze({
  'financial-detail': d(
    'Resultado consolidado / lançamentos',
    'id assetId direction category description occurredAt revenueMinor expenseMinor marginMinor',
    'Competência: lançamentos canônicos, não pagamentos. Inclui lançamentos sem veículo na visão geral.',
  ),
  'cash-flow': d(
    'Fluxo de caixa realizado',
    'id entryId assetId direction paidAt revenueMinor expenseMinor marginMinor',
    'Somente baixas efetivamente registradas; não inclui previsões.',
  ),
  'receivables-payables': d(
    'Contas a pagar e receber',
    'id assetId direction description dueDate amountMinor settledMinor balanceMinor status',
    'Saldo atual; período filtra vencimento, não reconstrói saldo histórico.',
  ),
  'customer-margin': d(
    'Margem direta por cliente',
    'customerId name count revenueMinor expenseMinor marginMinor',
    'Somente serviços concluídos; não é lucro líquido.',
  ),
  'service-hour': d(
    'Rentabilidade por hora trabalhada',
    'id assetId equipmentId customerId operatorId workedHours revenueMinor expenseMinor marginMinor revenuePerHourMinor costPerHourMinor',
    'Somente horas efetivamente registradas em serviços concluídos.',
  ),
  'driver-productivity': d(
    'Produtividade de motoristas e operadores',
    'personId name kind count distanceKm workedHours',
    'Fretes e serviços concluídos; distância e horas são métricas distintas.',
  ),
  'preventive-status': d(
    'Situação das preventivas',
    'id assetId equipmentId name metric remaining state',
    'Situação atual; não representa histórico de vencimento.',
  ),
  'tire-history': d(
    'Pneus e quilometragem registrada',
    'id assetId serialNumber position status distanceKm installedAt',
    'Distância registrada no cadastro; custo por km exige custo identificado por pneu.',
  ),
  'stock-position': d(
    'Posição atual de estoque',
    'sku onHand reserved available',
    'Posição atual; não é saldo retroativo.',
  ),
  'stock-movement': d(
    'Movimentações de estoque',
    'sku type quantity occurredAt orderId',
    'Movimentos manuais e consumo canônico de OS.',
  ),
  'checklist-history': d(
    'Histórico de checklists',
    'id assetId title status capturedAt failedCount',
    'Inspeções registradas; não inclui imagens.',
  ),
  'monthly-results': d(
    'Comparativo mensal / anual',
    'period revenueMinor expenseMinor marginMinor',
    'Agrupamento por competência; total anual é a soma dos meses.',
  ),
  'vehicle-tco': d(
    'Custo total registrado por veículo',
    'assetId revenueMinor expenseMinor maintenanceMinor fuelMinor otherMinor distanceKm costPerKmMinor',
    'Não estima depreciação, capital ou custos não registrados; não é TCO completo.',
  ),
  'fuel-comparison': d(
    'Consumo comparativo de combustível',
    'assetId count liters totalMinor traveledKm kmPerLiter',
    'Consumo ponderado pelos ciclos completos, excluindo ciclos sem medição válida.',
  ),
  availability: d(
    'Disponibilidade e ocupação observadas',
    'assetId windowHours productiveHours maintenanceHours occupiedHours unallocatedHours utilizationPercent',
    'Tempo sem alocação observada não comprova disponibilidade operacional.',
  ),
});
const baseNotes = {
  'vehicle-cost': 'Distância entre leituras válidas no período; ausência de leitura fica em branco.',
  'vehicle-profit': 'Resultado por competência, incluindo somente receitas reconhecidas.',
  'operating-cost': 'Custos registrados e atribuídos ao veículo.',
  'commercial-margin': 'Serviços concluídos; margem direta não é lucro líquido.',
  'freight-margin': 'Valores previstos separados de receitas realizadas; despesas vinculadas ao frete.',
  'vehicle-utilization': 'Utilização produtiva observada, sem manutenção; exige início e fim.',
  'vehicle-documents': 'Período refere-se ao vencimento.',
  'maintenance-history': 'Período usa conclusão ou abertura; custos de OS não concluída são estimativas.',
  'fuel-consumption': 'Consumo calculado entre tanques cheios; sem leituras válidas fica em branco.',
  'equipment-profit': 'Somente valores vinculados explicitamente ao equipamento.',
};
export const REPORT_CATALOG = Object.freeze({
  ...Object.fromEntries(Object.entries(DOCUMENT_DEFINITIONS).map(([k, v]) => [k, { ...v, note: baseNotes[k] }])),
  'freight-margin': d(
    'Resultado por viagem/frete',
    'id vehicleAssetId driverPartyId origin destination status priceMinor expenseMinor distanceKm realizedRevenueMinor realizedMarginMinor projectedRevenueMinor',
    baseNotes['freight-margin'],
  ),
  'vehicle-utilization': d(
    'Ocupação observada por veículo',
    'assetId windowHours productiveHours serviceHours freightHours maintenanceHours occupiedHours unallocatedHours utilizationPercent',
    baseNotes['vehicle-utilization'],
  ),
  ...EXTRA_REPORTS,
});
const money = (r, amount = r.amountMinor) => ({
  revenueMinor: r.direction === 'income' ? amount : 0,
  expenseMinor: r.direction === 'expense' ? amount : 0,
  marginMinor: r.direction === 'income' ? amount : -amount,
});
const payloads = (rs) => rs.map((r) => r.payload);
function aggregate(rows, key, make) {
  const m = new Map();
  for (const r of rows) {
    const k = key(r);
    if (k == null || k === '') continue;
    let x = m.get(k);
    if (!x) {
      x = make(k, r);
      m.set(k, x);
    }
    x.count = (x.count ?? 0) + 1;
    for (const f of ['revenueMinor', 'expenseMinor', 'marginMinor', 'distanceKm', 'workedHours'])
      if (Number.isFinite(r[f])) x[f] = (x[f] ?? 0) + r[f];
  }
  return [...m.values()];
}
export function validateReportInput(input = {}) {
  if (!Object.hasOwn(REPORT_CATALOG, input.type)) throw Error('Tipo de relatório desconhecido.');
  const f = reportFilter(input);
  const allowed = ['assetId', 'customerId', 'driverPartyId', 'equipmentId', 'category', 'status'];
  const out = { type: input.type, from: f.from, to: f.to, assetId: f.assetId };
  for (const k of allowed.slice(1)) {
    const v = String(input[k] ?? '').trim();
    if (v.length > 160) throw Error('Filtro muito longo.');
    out[k] = v;
  }
  if (['vehicle-utilization', 'availability'].includes(input.type) && (!out.from || !out.to))
    throw Error('Informe início e fim para calcular a ocupação.');
  if (['stock-position', 'stock-movement'].includes(input.type) && out.assetId)
    throw Error('Estoque geral não é filtrável por veículo.');
  if (['stock-position', 'preventive-status', 'tire-history'].includes(input.type) && (out.from || out.to))
    throw Error('Este relatório mostra posição atual; remova as datas.');
  return out;
}
export async function buildReportData({
  input,
  reportRows,
  ledger: financeLedger,
  economics,
  persistence,
  commercial,
  transport,
  operational,
  livePlanRecords,
}) {
  const q = validateReportInput(input),
    scope = reportFilter(q),
    type = q.type;
  const list = async (c) => payloads(await persistence.listRecords(c));
  // Só os relatórios por competência podem recortar na leitura; caixa e vencimento usam outras datas.
  const ledger = async (period) =>
    payloads(await financeLedger.entries(period)).filter(
      (r) =>
        scope.vehicle(financeAsset(r)) &&
        (!q.category || r.metadata?.category === q.category) &&
        (!q.status || r.status === q.status) &&
        (!q.equipmentId || r.metadata?.equipmentId === q.equipmentId),
    );
  const jobs = async () =>
    payloads(await commercial.receivables(q)).filter(
      (r) =>
        scope.vehicle(r.assetId) &&
        scope.date(r.completedAt) &&
        (!q.customerId || r.customerId === q.customerId) &&
        (!q.equipmentId || r.equipmentId === q.equipmentId),
    );
  let rows;
  switch (type) {
    case 'financial-detail':
      rows = (await ledger(q))
        .filter((r) => scope.date(r.occurredAt))
        .map((r) => ({ ...r, assetId: financeAsset(r), category: r.metadata?.category, ...money(r) }));
      break;
    case 'cash-flow':
      rows = (await ledger())
        .flatMap((r) =>
          (r.settlements ?? []).map((s, i) => ({
            id: s.id ?? r.id + ':' + i,
            entryId: r.id,
            assetId: financeAsset(r),
            direction: r.direction,
            paidAt: s.paidAt ?? s.receivedAt,
            ...money(r, s.amountMinor),
          })),
        )
        .filter((r) => scope.date(r.paidAt));
      break;
    case 'receivables-payables':
      rows = (await ledger())
        .filter((r) => r.balanceMinor > 0 && scope.date(r.dueDate))
        .map((r) => ({ ...r, assetId: financeAsset(r) }));
      break;
    case 'monthly-results':
      rows = aggregate(
        (await ledger(q))
          .filter((r) => r.occurredAt && scope.date(r.occurredAt))
          .map((r) => ({ ...money(r), period: localReportDay(r.occurredAt).slice(0, 7) })),
        (r) => r.period,
        (k) => ({ period: k }),
      ).sort((a, b) => a.period.localeCompare(b.period));
      break;
    case 'customer-margin': {
      const names = new Map((await list('commercial.customers')).map((r) => [r.id, r.name]));
      rows = aggregate(
        (await jobs()).map((r) => ({
          customerId: r.customerId,
          revenueMinor: r.priceMinor,
          expenseMinor: r.actualCostMinor,
          marginMinor: r.marginMinor,
        })),
        (r) => r.customerId,
        (k) => ({ customerId: k, name: names.get(k) ?? k }),
      );
      break;
    }
    case 'service-hour':
      rows = (await jobs()).map((r) => ({
        ...r,
        revenueMinor: r.priceMinor,
        expenseMinor: r.actualCostMinor,
        revenuePerHourMinor: r.workedHours > 0 ? Math.round(r.priceMinor / r.workedHours) : null,
        costPerHourMinor: r.workedHours > 0 ? Math.round(r.actualCostMinor / r.workedHours) : null,
      }));
      break;
    case 'driver-productivity': {
      const drivers = await list('fleet.drivers'),
        names = new Map(drivers.map((r) => [r.partyId, r.name ?? r.partyId]));
      const freights = (await transport.reportRows()).filter(
        (r) =>
          r.status === 'completed' &&
          scope.vehicle(r.vehicleAssetId) &&
          scope.date(r.completedAt) &&
          (!q.driverPartyId || r.driverPartyId === q.driverPartyId),
      );
      rows = [
        ...aggregate(
          freights,
          (r) => r.driverPartyId,
          (k) => ({ personId: k, name: names.get(k) ?? k, kind: 'Motorista' }),
        ),
        ...aggregate(
          await jobs(),
          (r) => r.operatorId || r.operator,
          (k, r) => ({ personId: k, name: r.operator, kind: 'Operador' }),
        ),
      ];
      break;
    }
    case 'preventive-status': {
      const a = (await livePlanRecords()).map((r) => ({ ...r.payload, ...r.due, metric: r.payload.trigger?.metric })),
        b = payloads((await commercial.screens['equipment-plans'].load()).rows);
      rows = [...a, ...b].filter((r) => scope.vehicle(r.assetId));
      break;
    }
    case 'tire-history':
      rows = (await list('fleet.tires')).filter((r) => scope.vehicle(r.assetId));
      break;
    case 'stock-position':
      rows = Object.values((await operational.stockSnapshot()).state).map((r) => ({
        ...r,
        available: r.onHand - r.reserved,
      }));
      break;
    case 'stock-movement':
      rows = (await operational.stockSnapshot()).events
        .filter((r) => scope.date(r.occurredAt))
        .map((r) => ({ ...r, type: r.type ?? r.kind }));
      break;
    case 'checklist-history':
      rows = (await list('fleet-maintenance.checklists'))
        .filter((r) => scope.vehicle(r.assetId) && scope.date(r.capturedAt ?? r.receivedAt))
        .map((r) => ({
          ...r,
          capturedAt: r.capturedAt ?? r.receivedAt,
          failedCount: Array.isArray(r.items) ? r.items.filter((x) => x.answer === 'fail').length : null,
        }));
      break;
    case 'vehicle-tco':
      rows = (await economics(q)).vehicles.filter((r) => scope.vehicle(r.assetId));
      break;
    case 'availability':
      rows = (await economics(q)).utilization.filter((r) => scope.vehicle(r.assetId));
      break;
    case 'fuel-comparison': {
      const all = await reportRows('fuel-consumption', q);
      const m = new Map();
      for (const r of all) {
        const x = m.get(r.assetId) ?? {
          assetId: r.assetId,
          count: 0,
          liters: 0,
          totalMinor: 0,
          traveledKm: 0,
          cycleLiters: 0,
        };
        x.count++;
        x.liters += r.liters;
        x.totalMinor += r.totalMinor;
        if (r.traveledKm > 0 && r.kmPerLiter > 0) {
          x.traveledKm += r.traveledKm;
          x.cycleLiters += r.cycleLiters ?? r.traveledKm / r.kmPerLiter;
        }
        m.set(r.assetId, x);
      }
      rows = [...m.values()].map((x) => ({ ...x, kmPerLiter: x.cycleLiters ? x.traveledKm / x.cycleLiters : null }));
      break;
    }
    case 'freight-margin':
      rows = (await reportRows(type, q)).map((r) => ({
        ...r,
        realizedRevenueMinor: r.status === 'completed' ? r.priceMinor : 0,
        realizedMarginMinor: (r.status === 'completed' ? r.priceMinor : 0) - r.expenseMinor,
        projectedRevenueMinor: ['planned', 'in-transit'].includes(r.status) ? r.priceMinor : 0,
      }));
      break;
    default:
      rows = await reportRows(type, q);
  }
  const def = REPORT_CATALOG[type];
  // Never silently ignore unsupported filters. Apply only to rows exposing that dimension.
  const mapped = {
    customerId: 'customerId',
    driverPartyId: 'driverPartyId',
    equipmentId: 'equipmentId',
    category: 'category',
    status: 'status',
  };
  for (const [k, f] of Object.entries(mapped))
    if (
      q[k] &&
      !(type === 'driver-productivity' && k === 'driverPartyId') &&
      !(
        ['financial-detail', 'cash-flow', 'receivables-payables', 'monthly-results'].includes(type) &&
        ['category', 'status', 'equipmentId'].includes(k)
      ) &&
      !(['customer-margin', 'service-hour'].includes(type) && ['customerId', 'equipmentId'].includes(k))
    ) {
      if (!def.columns.includes(f)) throw Error('Filtro ' + k + ' não disponível neste relatório.');
      rows = rows.filter((r) => String(r[f] ?? '') === q[k]);
    }
  const cols = input.columns == null ? def.columns : input.columns;
  if (
    !Array.isArray(cols) ||
    !cols.length ||
    cols.some((c) => !def.columns.includes(c)) ||
    new Set(cols).size !== cols.length
  )
    throw Error('Colunas inválidas.');
  return {
    type,
    title: def.title,
    note: def.note,
    filters: q,
    columns: cols,
    rows: rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]))),
  };
}
