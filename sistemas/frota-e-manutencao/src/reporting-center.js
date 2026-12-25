import { REPORT_CATALOG, validateReportInput } from './reporting-data.js';
import { isFinancialReport } from './reporting-policy.js';
import { createQueries } from '../shared/query.mjs';
const moneyKey = (k) => k.endsWith('Minor');
const brl = (n) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n / 100);
const labels = {
  id: 'Registro',
  assetId: 'Veículo',
  vehicleAssetId: 'Veículo',
  driverPartyId: 'Motorista',
  customerId: 'Cliente',
  equipmentId: 'Equipamento',
  operatorId: 'Operador',
  personId: 'Pessoa',
  name: 'Nome',
  title: 'Título',
  description: 'Descrição',
  direction: 'Natureza',
  category: 'Categoria',
  type: 'Tipo',
  kind: 'Função',
  status: 'Situação',
  state: 'Estado',
  period: 'Competência',
  occurredAt: 'Data',
  paidAt: 'Pagamento',
  dueDate: 'Vencimento',
  completedAt: 'Conclusão',
  expiresAt: 'Validade',
  capturedAt: 'Captura',
  installedAt: 'Instalação',
  firstReadingAt: 'Primeira leitura',
  lastReadingAt: 'Última leitura',
  measurementCount: 'Leituras',
  documentType: 'Documento',
  revenueMinor: 'Receita (R$)',
  expenseMinor: 'Despesa (R$)',
  marginMinor: 'Resultado (R$)',
  priceMinor: 'Valor do frete/serviço (R$)',
  actualCostMinor: 'Custo direto (R$)',
  totalCostMinor: 'Custo (R$)',
  totalMinor: 'Total (R$)',
  amountMinor: 'Valor (R$)',
  settledMinor: 'Baixado (R$)',
  balanceMinor: 'Saldo (R$)',
  maintenanceMinor: 'Manutenção (R$)',
  fuelMinor: 'Combustível (R$)',
  otherMinor: 'Outros (R$)',
  costPerKmMinor: 'Custo por km (R$)',
  revenuePerHourMinor: 'Receita/h (R$)',
  costPerHourMinor: 'Custo/h (R$)',
  realizedRevenueMinor: 'Receita realizada (R$)',
  realizedMarginMinor: 'Resultado realizado (R$)',
  projectedRevenueMinor: 'Receita prevista (R$)',
  odometer: 'Odômetro (km)',
  distanceKm: 'Distância (km)',
  traveledKm: 'Percurso (km)',
  liters: 'Litros',
  kmPerLiter: 'km/L',
  windowHours: 'Período (h)',
  productiveHours: 'Produtivas (h)',
  occupiedHours: 'Ocupadas (h)',
  serviceHours: 'Serviços (h)',
  freightHours: 'Fretes (h)',
  maintenanceHours: 'Manutenção (h)',
  unallocatedHours: 'Sem alocação (h)',
  utilizationPercent: 'Utilização (%)',
  workedHours: 'Trabalhadas (h)',
  origin: 'Origem',
  destination: 'Destino',
  serialNumber: 'Nº de série',
  position: 'Posição',
  metric: 'Critério',
  remaining: 'Restante',
  sku: 'SKU',
  onHand: 'Estoque físico',
  reserved: 'Reservado',
  available: 'Disponível',
  quantity: 'Quantidade',
  orderId: 'OS',
  entryId: 'Lançamento',
  failedCount: 'Falhas',
  count: 'Quantidade',
};
const translations = {
  income: 'Receita',
  expense: 'Despesa',
  completed: 'Concluído',
  cancelled: 'Cancelado',
  planned: 'Planejado',
  'in-transit': 'Em trânsito',
  'in-progress': 'Em andamento',
  open: 'Em aberto',
  settled: 'Liquidado',
  draft: 'Rascunho',
  authorized: 'Autorizado',
  preventive: 'Preventiva',
  corrective: 'Corretiva',
  overdue: 'Vencido',
  upcoming: 'Próximo do vencimento',
  ok: 'Regular',
  attention: 'Atenção',
  installed: 'Instalado',
  stock: 'Estoque',
};
const dateKeys = new Set([
  'occurredAt',
  'paidAt',
  'dueDate',
  'completedAt',
  'expiresAt',
  'capturedAt',
  'installedAt',
  'firstReadingAt',
  'lastReadingAt',
]);
export const labelFor = (k) => labels[k] ?? k;
export function displayReportCell(k, v, { currency = true } = {}) {
  if (v == null) return '';
  if (moneyKey(k) && typeof v === 'number') return currency ? brl(v) : v / 100;
  if (dateKeys.has(k) && typeof v === 'string' && Number.isFinite(Date.parse(v))) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split('-').reverse().join('/');
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(v));
  }
  if (typeof v === 'number')
    return currency ? new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(v) : v;
  return translations[v] ?? String(v);
}
const additive = new Set([
  'revenueMinor',
  'expenseMinor',
  'marginMinor',
  'priceMinor',
  'actualCostMinor',
  'totalCostMinor',
  'totalMinor',
  'amountMinor',
  'settledMinor',
  'balanceMinor',
  'maintenanceMinor',
  'fuelMinor',
  'otherMinor',
  'realizedRevenueMinor',
  'realizedMarginMinor',
  'projectedRevenueMinor',
  'liters',
  'distanceKm',
  'traveledKm',
  'workedHours',
  'count',
]);
export function reportTotals(data) {
  const result = {};
  for (const c of data.columns)
    if (additive.has(c) && data.rows.some((r) => Number.isFinite(r[c])))
      result[c] = data.rows.reduce((s, r) => s + (Number.isFinite(r[c]) ? r[c] : 0), 0);
  return result;
}
function escapeCsv(v) {
  if (typeof v === 'number') return String(v).replace('.', ',');
  let s = String(v ?? '');
  if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
export function brazilianCsv(data) {
  return (
    '\uFEFF' +
    [
      data.columns.map((c) => escapeCsv(labelFor(c))).join(';'),
      ...data.rows.map((r) =>
        data.columns.map((c) => escapeCsv(displayReportCell(c, r[c], { currency: false }))).join(';'),
      ),
    ].join('\r\n')
  );
}
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const encode = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
};
const hash = async (b) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');
async function workbook(data, company) {
  const mod = await import('exceljs');
  const ExcelJS = mod.default ?? mod,
    wb = new ExcelJS.Workbook();
  wb.creator = company?.name ?? 'ArtiSys Frota';
  const sheet = wb.addWorksheet('Relatório', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = data.columns.map((c) => ({
    header: labelFor(c),
    key: c,
    width: Math.max(16, Math.min(38, labelFor(c).length + 5)),
    style: moneyKey(c) ? { numFmt: '"R$" #,##0.00;[Red]-"R$" #,##0.00' } : {},
  }));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15364C' } };
  for (const row of data.rows)
    sheet.addRow(Object.fromEntries(data.columns.map((c) => [c, displayReportCell(c, row[c], { currency: false })])));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: data.columns.length } };
  const summary = wb.addWorksheet('Resumo');
  summary.columns = [{ width: 34 }, { width: 90 }];
  summary.addRow(['Empresa', company?.name ?? 'ArtiSys Frota']);
  summary.addRow(['Relatório', data.title]);
  summary.addRow(['Regra', data.note]);
  summary.addRow(['Período', [data.filters.from ?? 'Sem início', data.filters.to ?? 'Sem fim'].join(' a ')]);
  summary.addRow(['Registros', data.rows.length]);
  for (const [k, v] of Object.entries(reportTotals(data)))
    summary.addRow([labelFor(k), displayReportCell(k, v, { currency: false })]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
async function pdf(data, company) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create(),
    font = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const safe = (v, f = font) =>
    Array.from(String(v ?? ''))
      .map((ch) => {
        try {
          f.encodeText(ch);
          return ch;
        } catch {
          return '?';
        }
      })
      .join('');
  const fit = (v, w, f = font, size = 9) => {
    let s = safe(v, f);
    while (s.length && f.widthOfTextAtSize(s, size) > w) s = s.slice(0, -1);
    return s === safe(v, f) ? s : s.slice(0, -3) + '...';
  };
  let logo = null;
  if (company?.logo) {
    try {
      const b = decode(company.logo.split(',')[1]);
      logo = company.logo.startsWith('data:image/png') ? await doc.embedPng(b) : await doc.embedJpg(b);
    } catch {}
  }
  const cols = data.columns,
    groups = [];
  for (let i = 1; i < cols.length; i += 6) groups.push([cols[0], ...cols.slice(i, i + 6)]);
  if (!groups.length) groups.push(cols);
  const body = data.rows.length ? data.rows : [{}],
    pageSize = 24;
  for (const group of groups)
    for (let offset = 0; offset < body.length; offset += pageSize) {
      const p = doc.addPage([842, 595]);
      const ink = rgb(0.09, 0.19, 0.27),
        muted = rgb(0.34, 0.4, 0.46),
        white = rgb(1, 1, 1);
      const draw = (v, x, y, s = 9, f = font, color = ink, w = 780) =>
        p.drawText(fit(v, w, f, s), { x, y, size: s, font: f, color });
      if (logo) {
        const scale = Math.min(90 / logo.width, 34 / logo.height);
        p.drawImage(logo, { x: 720, y: 542, width: logo.width * scale, height: logo.height * scale });
      }
      draw(company?.name ?? 'ArtiSys Frota', 28, 555, 13, bold, ink, 675);
      draw(data.title, 28, 530, 19, bold, ink, 780);
      draw(
        (data.filters.from ?? 'Sem início') +
          ' a ' +
          (data.filters.to ?? 'Sem fim') +
          ' | ' +
          data.rows.length +
          ' registros',
        28,
        510,
        10,
        font,
        muted,
      );
      draw(data.note, 28, 494, 9, font, muted);
      const w = 786 / group.length;
      p.drawRectangle({ x: 28, y: 464, width: 786, height: 22, color: ink });
      group.forEach((k, i) => draw(labelFor(k), 32 + i * w, 472, 8, bold, white, w - 8));
      body.slice(offset, offset + pageSize).forEach((r, j) => {
        const y = 449 - j * 16;
        if (j % 2 === 0) p.drawRectangle({ x: 28, y: y - 4, width: 786, height: 16, color: rgb(0.94, 0.96, 0.97) });
        group.forEach((k, i) => draw(displayReportCell(k, r[k]), 32 + i * w, y, 8, font, ink, w - 8));
      });
      const total = reportTotals(data);
      draw(
        group
          .filter((k) => Object.hasOwn(total, k))
          .map((k) => labelFor(k) + ': ' + displayReportCell(k, total[k]))
          .join(' | '),
        28,
        54,
        8,
        bold,
        ink,
      );
      draw('Emitido em ' + new Date().toISOString() + ' | Página ' + doc.getPageCount(), 28, 30, 8, font, muted);
    }
  return await doc.save();
}
const formats = {
  csv: 'text/csv;charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};
export function createReportingCenter({ persistence, buildData, getCompany, security }) {
  const queries = createQueries(persistence);
  const issued = 'issued-documents',
    favorites = 'reporting.favorites';
  const financeAllowed = (ctx) => !ctx?.actor || security.canAccess(ctx.actor.roles, 'finance:read');
  const allowed = (type, ctx) =>
    (!isFinancialReport(type) || financeAllowed(ctx)) &&
    (!['stock-position', 'stock-movement'].includes(type) ||
      !ctx?.actor ||
      security.canAccess(ctx.actor.roles, 'inventory:read'));
  const verify = (type, ctx) => {
    if ((!Object.hasOwn(REPORT_CATALOG, type) && type !== 'vehicle-dossier') || !allowed(type, ctx))
      throw Error('Permissão insuficiente ou relatório inválido.');
  };
  const publicRecord = (r) => {
    const { contentBase64, ...p } = r.payload ?? r;
    return { ...p, downloadable: typeof contentBase64 === 'string' };
  };
  const userId = (ctx) => ctx?.actor?.id ?? 'local-admin';
  async function preview(i, ctx) {
    verify(i.type, ctx);
    const data = await buildData(i);
    return {
      ...data,
      labels: Object.fromEntries(data.columns.map((c) => [c, labelFor(c)])),
      totals: reportTotals(data),
      rowCount: data.rows.length,
      rows: data.rows.slice(0, 500),
      truncated: data.rows.length > 500,
    };
  }
  async function emit(i, ctx) {
    verify(i.type, ctx);
    const format = i.format ?? 'pdf';
    if (!Object.hasOwn(formats, format)) throw Error('Formato inválido.');
    const data = await buildData(i),
      company = await getCompany();
    const bytes =
      format === 'csv'
        ? new TextEncoder().encode(brazilianCsv(data))
        : format === 'xlsx'
          ? await workbook(data, company)
          : await pdf(data, company);
    const id = crypto.randomUUID(),
      rec = {
        id,
        productId: 'fleet-maintenance',
        type: data.type,
        format,
        title: data.title,
        sha256: await hash(bytes),
        size: bytes.byteLength,
        issuedAt: new Date().toISOString(),
        metadata: { ...data.filters, columns: data.columns },
        actorId: userId(ctx),
        filename: data.type + '-' + id.slice(0, 8) + '.' + format,
        mimeType: formats[format],
        contentBase64: encode(bytes),
      };
    await persistence.putRecord(issued, id, rec, { expectedVersion: 0 });
    return { ...publicRecord(rec), contentBase64: rec.contentBase64 };
  }
  async function issueLegacy(csv, id, filters, ctx) {
    verify(csv.type, ctx);
    const bytes = new TextEncoder().encode(csv.content);
    const rec = {
      id: id ?? crypto.randomUUID(),
      productId: 'fleet-maintenance',
      type: csv.type,
      format: 'csv',
      title: csv.title,
      sha256: await hash(bytes),
      size: bytes.byteLength,
      issuedAt: new Date().toISOString(),
      metadata: filters,
      actorId: userId(ctx),
      filename: csv.type + '.csv',
      mimeType: formats.csv,
      contentBase64: encode(bytes),
    };
    await persistence.putRecord(issued, rec.id, rec, { expectedVersion: 0 });
    return publicRecord(rec);
  }
  async function storeDossier({ bytes, format, mode, filters }, ctx) {
    verify('vehicle-dossier', ctx);
    if (!Object.hasOwn(formats, format)) throw Error('Formato inválido.');
    const id = crypto.randomUUID(),
      rec = {
        id,
        productId: 'fleet-maintenance',
        type: 'vehicle-dossier',
        format,
        title: 'Dossiê 360° ' + (mode === 'technical' ? 'técnico' : 'executivo'),
        sha256: await hash(bytes),
        size: bytes.byteLength,
        issuedAt: new Date().toISOString(),
        metadata: filters,
        actorId: userId(ctx),
        filename: 'dossie-' + id.slice(0, 8) + '.' + format,
        mimeType: formats[format],
        contentBase64: encode(bytes),
      };
    await persistence.putRecord(issued, id, rec, { expectedVersion: 0 });
    return { ...publicRecord(rec), contentBase64: rec.contentBase64 };
  }
  async function download(i, ctx) {
    const r = await persistence.getRecord(issued, String(i.id ?? ''));
    if (!r) throw Error('Emissão não encontrada.');
    verify(r.payload.type, ctx);
    if (!r.payload.contentBase64) throw Error('Emissão antiga sem arquivo original armazenado.');
    const b = decode(r.payload.contentBase64);
    if ((await hash(b)) !== r.payload.sha256) throw Error('Arquivo emitido corrompido.');
    return r.payload;
  }
  async function saveFavorite(i, ctx) {
    verify(i.type, ctx);
    const filters = validateReportInput(i);
    if (i.columns != null) {
      if (
        !Array.isArray(i.columns) ||
        !i.columns.length ||
        new Set(i.columns).size !== i.columns.length ||
        i.columns.some((c) => !REPORT_CATALOG[i.type].columns.includes(c))
      )
        throw Error('Colunas inválidas.');
      filters.columns = i.columns;
    }
    const name = String(i.name ?? '').trim();
    if (!name || name.length > 100) throw Error('Informe um nome de até 100 caracteres.');
    const id = crypto.randomUUID(),
      rec = { id, name, filters, userId: userId(ctx) };
    await persistence.putRecord(favorites, id, rec, { expectedVersion: 0 });
    return rec;
  }
  async function removeFavorite(i, ctx) {
    const r = await persistence.getRecord(favorites, String(i.id ?? ''));
    if (!r || r.payload.userId !== userId(ctx)) throw Error('Favorito não encontrado.');
    await persistence.softDeleteRecord(favorites, r.id, { expectedVersion: r.version });
    return { removed: true };
  }
  async function load(ctx) {
    const withoutFile = new Set(
      (await queries.select(issued, { fields: ['$id'], where: [['contentBase64', 'empty']] })).map((r) => r.$id),
    );
    return {
      catalog: Object.entries(REPORT_CATALOG)
        .filter(([type]) => allowed(type, ctx))
        .map(([type, d]) => ({ type, ...d })),
      // A lista mostra metadados; o arquivo em base64 só é lido no download.
      issued: (await queries.select(issued, { omit: ['contentBase64'] }))
        .filter((r) => allowed(r.payload.type, ctx))
        .map((r) => ({ ...r, payload: { ...r.payload, downloadable: !withoutFile.has(r.id) } })),
      favorites: (await persistence.listRecords(favorites))
        .map((r) => r.payload)
        .filter((r) => r.userId === userId(ctx) && allowed(r.filters.type, ctx)),
    };
  }
  return { preview, emit, issueLegacy, download, saveFavorite, removeFavorite, load, storeDossier };
}
