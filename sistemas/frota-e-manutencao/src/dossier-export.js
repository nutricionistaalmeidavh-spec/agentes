const keys = {
  assetId: 'Código',
  plate: 'Placa',
  brand: 'Marca',
  manufacturer: 'Fabricante',
  model: 'Modelo',
  year: 'Ano',
  odometer: 'Odômetro (km)',
  hourmeter: 'Horímetro',
  lastReadingAt: 'Última leitura',
  archivedAt: 'Arquivamento',
  category: 'Categoria',
  unit: 'Unidade',
  revenueMinor: 'Receita',
  expenseMinor: 'Despesas registradas',
  marginMinor: 'Resultado registrado',
  operatingCostMinor: 'Custo operacional',
  economicTcoMinor: 'TCO econômico',
  economicMarginMinor: 'Resultado econômico',
  depreciationMinor: 'Depreciação',
  bookValueMinor: 'Valor contábil',
  capitalCostMinor: 'Custo do capital',
  distanceKm: 'Distância observada (km)',
  costPerKmMinor: 'Custo/km',
  costPerHourMinor: 'Custo/h',
  kmPerLiter: 'Consumo (km/l)',
  workedHours: 'Horas trabalhadas',
  productiveHours: 'Horas produtivas',
  maintenanceHours: 'Horas de manutenção',
  occupiedHours: 'Horas ocupadas',
  windowHours: 'Horas do período',
  unallocatedHours: 'Horas sem alocação',
  utilizationPercent: 'Utilização (%)',
  remainingLifeMonths: 'Vida útil restante (meses)',
  acquiredOn: 'Data da aquisição',
  acquisitionMinor: 'Valor de aquisição',
  residualMinor: 'Valor residual',
  usefulLifeMonths: 'Vida útil (meses)',
  capitalRatePercent: 'Custo de capital anual (%)',
  financingPrincipalMinor: 'Principal financiado',
  financingRatePercent: 'Taxa anual financiamento (%)',
  financingMonths: 'Prazo do financiamento',
  interestMinor: 'Juros registrados',
  acquisitionChargesMinor: 'Aquisição/principal/depreciação registrados',
  id: 'Registro',
  title: 'Título',
  type: 'Tipo',
  status: 'Situação',
  completedAt: 'Conclusão',
  openedAt: 'Abertura',
  occurredAt: 'Data',
  totalCostMinor: 'Custo',
  totalMinor: 'Total',
  liters: 'Litros',
  expiresAt: 'Vencimento',
  serialNumber: 'Série',
  position: 'Posição',
  installedAt: 'Instalação',
  description: 'Descrição',
  amountMinor: 'Valor',
  direction: 'Natureza',
  balanceMinor: 'Saldo',
  settledMinor: 'Liquidado',
  dueDate: 'Vencimento',
  name: 'Nome',
  state: 'Estado',
  remaining: 'Restante',
  priceMinor: 'Preço',
  actualCostMinor: 'Custo direto',
  driverPartyId: 'Motorista',
  origin: 'Origem',
  destination: 'Destino',
  capturedAt: 'Captura',
  traveledKm: 'Distância',
  equipmentId: 'Equipamento',
  sample: 'Veículos comparáveis',
  distanceSample: 'Amostra distância',
  fuelSample: 'Amostra consumo',
  hourSample: 'Amostra horas',
  averageMarginMinor: 'Resultado médio',
};
const label = (k) => keys[k] ?? k;
export function formatDossierCell(k, v) {
  if (v == null || v === '') return 'Não informado';
  if (k === 'year') return String(v);
  if (k.endsWith('Minor') && typeof v === 'number')
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v / 100);
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split('-').reverse().join('/');
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)))
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(v));
  if (typeof v === 'number') return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(v);
  return (
    {
      moving: 'Em movimento',
      stopped: 'Parado',
      offline: 'Sem sinal recente',
      completed: 'Concluído',
      'in-progress': 'Em andamento',
      open: 'Em aberto',
      income: 'Receita',
      expense: 'Despesa',
      preventive: 'Preventiva',
      corrective: 'Corretiva',
      ok: 'Regular',
      attention: 'Atenção',
    }[v] ?? String(v)
  );
}
const formatCell = formatDossierCell;
const sections = {
  maintenance: ['Ordens de manutenção', ['id', 'title', 'type', 'status', 'openedAt', 'completedAt', 'totalCostMinor']],
  preventive: ['Preventivas — situação atual', ['id', 'name', 'state', 'remaining']],
  fuel: ['Abastecimentos', ['id', 'occurredAt', 'liters', 'totalMinor', 'odometer', 'traveledKm', 'kmPerLiter']],
  documents: ['Documentos — situação atual', ['id', 'type', 'expiresAt']],
  tires: ['Pneus — situação atual', ['id', 'serialNumber', 'position', 'status', 'installedAt']],
  services: [
    'Serviços',
    ['id', 'description', 'status', 'completedAt', 'workedHours', 'priceMinor', 'actualCostMinor'],
  ],
  freights: [
    'Fretes',
    [
      'id',
      'origin',
      'destination',
      'status',
      'driverPartyId',
      'completedAt',
      'distanceKm',
      'priceMinor',
      'expenseMinor',
    ],
  ],
  checklists: ['Checklists', ['id', 'title', 'status', 'capturedAt']],
  equipment: ['Equipamentos', ['id', 'name', 'hourmeter']],
  finance: [
    'Financeiro por competência',
    ['id', 'description', 'direction', 'occurredAt', 'amountMinor', 'settledMinor', 'balanceMinor'],
  ],
};
const metrics = [
  'revenueMinor',
  'expenseMinor',
  'marginMinor',
  'operatingCostMinor',
  'economicTcoMinor',
  'economicMarginMinor',
  'depreciationMinor',
  'capitalCostMinor',
  'bookValueMinor',
  'interestMinor',
  'acquisitionChargesMinor',
  'distanceKm',
  'costPerKmMinor',
  'costPerHourMinor',
  'kmPerLiter',
  'workedHours',
  'productiveHours',
  'maintenanceHours',
  'occupiedHours',
  'windowHours',
  'unallocatedHours',
  'utilizationPercent',
  'remainingLifeMonths',
];
function rows(d, technical) {
  const out = [];
  const block = (section, obj, cols) => {
    for (const k of cols) out.push({ section, record: '', field: label(k), value: obj?.[k] ?? null, key: k });
  };
  block('Identificação', { ...d.vehicle, category: d.category, unit: d.unit }, [
    'assetId',
    'plate',
    'manufacturer',
    'model',
    'year',
    'odometer',
    'hourmeter',
    'lastReadingAt',
    'archivedAt',
    'category',
    'unit',
  ]);
  block('Indicadores', d.metrics, metrics);
  block('Patrimônio', d.profile.patrimony, [
    'acquiredOn',
    'acquisitionMinor',
    'residualMinor',
    'usefulLifeMonths',
    'capitalRatePercent',
    'financingPrincipalMinor',
    'financingRatePercent',
    'financingMonths',
  ]);
  block('Média dos comparáveis', d.benchmark, [
    'sample',
    'distanceSample',
    'fuelSample',
    'hourSample',
    'costPerKmMinor',
    'costPerHourMinor',
    'kmPerLiter',
    'utilizationPercent',
    'averageMarginMinor',
  ]);
  out.push({ section: 'Completude', record: '', field: 'Completude (%)', value: d.completeness, key: '' });
  for (const g of d.gaps) out.push({ section: 'Lacunas', record: '', field: 'Pendência', value: g, key: '' });
  for (const a of d.alerts) out.push({ section: 'Alertas', record: '', field: 'Alerta', value: a, key: '' });
  if (technical) {
    for (const [key, [section, cols]] of Object.entries(sections))
      for (const r of d.sections[key] ?? [])
        for (const k of cols) out.push({ section, record: r.id ?? '', field: label(k), value: r[k] ?? null, key: k });
    const g = d.sections.tracking;
    if (g)
      block('Rastreamento — posição atual', { state: g.state, lastReadingAt: g.position?.fixTime }, [
        'state',
        'lastReadingAt',
      ]);
  }
  return out;
}
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[\s]*[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
};
const note =
  'Competência: custos registrados. TCO econômico estimado por depreciação linear e custo do capital; juros identificados não somados duas vezes. Posição atual separada dos eventos do período.';
export async function exportDossier(data, company, format, mode = 'executive') {
  const technical = mode === 'technical' || format !== 'pdf';
  if (format === 'csv') {
    const lines = [['Veículo', 'Seção', 'Registro', 'Campo', 'Valor']];
    for (const d of data.vehicles)
      for (const r of rows(d, true)) lines.push([d.vehicle.plate, r.section, r.record, r.field, formatValue(r)]);
    return new TextEncoder().encode('\uFEFF' + lines.map((r) => r.map(csvCell).join(';')).join('\r\n'));
  }
  if (format === 'xlsx') {
    const { default: ExcelJS } = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    const overview = wb.addWorksheet('Resumo');
    overview.addRow([company?.name ?? 'ArtiSys Frota', 'Dossiê 360°', data.from, data.to]);
    overview.addRow([note]);
    overview.addRow(['Placa', ...metrics.map(label)]);
    for (const d of data.vehicles)
      overview.addRow([d.vehicle.plate, ...metrics.map((k) => excelValue(k, d.metrics[k]))]);
    overview.columns = [{ width: 20 }, ...metrics.map(() => ({ width: 22 }))];
    for (const d of data.vehicles) {
      const sh = wb.addWorksheet(('Veículo ' + d.vehicle.plate).replace(/[\\/?*\[\]:]/g, ' ').slice(0, 31));
      sh.columns = [
        { header: 'Seção', width: 30 },
        { header: 'Registro', width: 20 },
        { header: 'Campo', width: 32 },
        { header: 'Valor', width: 42 },
      ];
      for (const r of rows(d, true)) sh.addRow([r.section, r.record, r.field, excelValue(r.key, r.value)]);
      const p = d.profile.photos?.find((x) => x.id === d.profile.primaryPhotoId);
      if (p) {
        const image = wb.addImage({ base64: p.data, extension: p.data.startsWith('data:image/png') ? 'png' : 'jpeg' });
        sh.addImage(image, { tl: { col: 5, row: 1 }, ext: { width: 220, height: 140 } });
      }
      sh.getRow(1).font = { bold: true };
      sh.views = [{ state: 'frozen', ySplit: 1 }];
    }
    return new Uint8Array(await wb.xlsx.writeBuffer());
  }
  if (format !== 'pdf') throw Error('Formato inválido.');
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create(),
    font = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.07, 0.17, 0.24),
    ink = rgb(0.1, 0.19, 0.25),
    muted = rgb(0.32, 0.4, 0.46),
    teal = rgb(0.04, 0.42, 0.44),
    line = rgb(0.86, 0.9, 0.92),
    pale = rgb(0.95, 0.97, 0.98),
    white = rgb(1, 1, 1),
    red = rgb(0.68, 0.15, 0.19),
    green = rgb(0.05, 0.43, 0.29);
  const W = 595,
    H = 842,
    M = 34,
    CW = W - 2 * M;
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
  const width = (s, f, size) => f.widthOfTextAtSize(safe(s, f), size);
  function wrap(v, w, f = font, size = 10) {
    const result = [];
    for (const paragraph of safe(v, f).split(/\r?\n/)) {
      let current = '';
      for (const word of paragraph.split(/\s+/)) {
        if (!word) continue;
        let part = word;
        if (current && width(current + ' ' + part, f, size) <= w) {
          current += ' ' + part;
          continue;
        }
        if (current) {
          result.push(current);
          current = '';
        }
        while (width(part, f, size) > w && part.length > 1) {
          let n = 1;
          while (n < part.length && width(part.slice(0, n + 1), f, size) <= w) n++;
          result.push(part.slice(0, n));
          part = part.slice(n);
        }
        current = part;
      }
      result.push(current);
    }
    return result.length ? result : [''];
  }
  const embed = async (p) => {
    if (!p) return null;
    const bytes = Uint8Array.from(atob(p.split(',')[1]), (ch) => ch.charCodeAt(0));
    return p.startsWith('data:image/png') ? doc.embedPng(bytes) : doc.embedJpg(bytes);
  };
  const logo = await embed(company?.logo).catch(() => null);
  const span = formatCell('date', data.from) + ' a ' + formatCell('date', data.to);
  const value = (k, v) => formatCell(k, v);
  for (const d of data.vehicles) {
    let page,
      y,
      part = 'Visão executiva';
    const draw = (s, x, Y, f = font, size = 10, color = ink) =>
      page.drawText(safe(s, f), { x, y: Y, font: f, size, color });
    const rect = (x, top, w, h, color, border) =>
      page.drawRectangle({
        x,
        y: top - h,
        width: w,
        height: h,
        color,
        ...(border ? { borderColor: border, borderWidth: 0.6 } : {}),
      });
    const text = (s, x, top, w, f = font, size = 10, color = ink, leading = size + 3) => {
      const lines = wrap(s, w, f, size);
      lines.forEach((t, i) => draw(t, x, top - size - i * leading, f, size, color));
      return lines.length * leading;
    };
    const newPage = (title) => {
      part = title ?? part;
      page = doc.addPage([W, H]);
      rect(0, H, W, 108, navy);
      rect(0, H - 108, W, 4, teal);
      const brand = company?.name ?? 'ArtiSys Frota';
      text(brand, M, 817, logo ? CW - 100 : CW, bold, 12, white, 14);
      draw('DOSSIÊ 360°  /  ' + d.vehicle.plate, M, 772, bold, 22, white);
      draw(span + '  |  ' + (technical ? 'Técnico' : 'Executivo') + '  |  ' + part, M, 746, font, 10, white);
      if (logo) {
        const sc = Math.min(72 / logo.width, 27 / logo.height);
        page.drawImage(logo, { x: W - M - logo.width * sc, y: 784, width: logo.width * sc, height: logo.height * sc });
      }
      page.drawLine({ start: { x: M, y: 38 }, end: { x: W - M, y: 38 }, color: line, thickness: 0.7 });
      draw('ArtiSys Frota  |  ' + d.vehicle.plate, M, 23, font, 8, muted);
      draw('Página ' + doc.getPageCount(), W - M - 58, 23, font, 8, muted);
      y = 716;
    };
    const ensure = (h) => {
      if (y - h < 54) newPage(part + ' (continuação)');
    };
    const heading = (title) => {
      ensure(48);
      draw(title, M, y - 13, bold, 13, navy);
      rect(M, y - 19, CW, 1, line);
      y -= 28;
    };
    const item = (k, v) => [label(k), value(k, v)];
    const rowHeight = (items, w) =>
      Math.max(
        29,
        ...items.map(([l, v]) => wrap(l, w - 18, font, 8).length * 10 + wrap(v, w - 18, bold, 10).length * 12 + 11),
      );
    function pairs(items, { x = M, w = CW, columns = 2, top = y, flow = true } = {}) {
      const gap = 8,
        cell = (w - gap * (columns - 1)) / columns;
      let cursor = top;
      for (let i = 0; i < items.length; i += columns) {
        const slice = items.slice(i, i + columns),
          height = rowHeight(slice, cell);
        if (flow) {
          y = cursor;
          ensure(height);
          cursor = y;
        }
        slice.forEach(([l, v], j) => {
          const X = x + j * (cell + gap);
          rect(X, cursor, cell, height, pale);
          const used = text(l, X + 9, cursor - 5, cell - 18, font, 8, muted, 10);
          text(v, X + 9, cursor - 6 - used, cell - 18, bold, 10, ink, 12);
        });
        cursor -= height + 4;
      }
      if (flow) y = cursor;
      return cursor;
    }
    const noteBox = (title, content) => {
      const h = wrap(content, CW - 20, font, 9).length * 12 + 34;
      ensure(h);
      rect(M, y, CW, h, pale, line);
      text(title, M + 10, y - 7, CW - 20, bold, 10, navy, 12);
      text(content, M + 10, y - 22, CW - 20, font, 9, muted, 12);
      y -= h + 8;
    };
    const cardKeys = [
      'revenueMinor',
      'expenseMinor',
      'marginMinor',
      'economicTcoMinor',
      'economicMarginMinor',
      'bookValueMinor',
    ];
    const ops = [
      'distanceKm',
      'costPerKmMinor',
      'costPerHourMinor',
      'kmPerLiter',
      'workedHours',
      'productiveHours',
      'maintenanceHours',
      'occupiedHours',
      'windowHours',
      'unallocatedHours',
      'utilizationPercent',
      'remainingLifeMonths',
    ];
    const extra = metrics.filter((k) => !cardKeys.includes(k) && !ops.includes(k));
    newPage('Visão executiva');
    heading('Identificação do veículo');
    const image = await embed(d.profile.photos?.find((x) => x.id === d.profile.primaryPhotoId)?.data).catch(() => null);
    const identity = { ...d.vehicle, category: d.category, unit: d.unit };
    const idKeys = ['assetId', 'manufacturer', 'model', 'year', 'category', 'unit', 'odometer', 'hourmeter'];
    const startY = y,
      idW = 312,
      photoW = CW - idW - 10;
    const idBottom = pairs(
      idKeys.map((k) => item(k, identity[k])),
      { w: idW, top: y, flow: false },
    );
    const photoH = Math.max(112, startY - idBottom - 4),
      photoX = M + idW + 10;
    rect(photoX, startY, photoW, photoH, pale, line);
    if (image) {
      const sc = Math.min((photoW - 8) / image.width, (photoH - 8) / image.height),
        iw = image.width * sc,
        ih = image.height * sc;
      page.drawImage(image, { x: photoX + (photoW - iw) / 2, y: startY - (photoH + ih) / 2, width: iw, height: ih });
    } else {
      text('Fotografia não cadastrada', photoX + 10, startY - 42, photoW - 20, bold, 10, muted);
    }
    y = Math.min(idBottom, startY - photoH - 4) - 8;
    heading('Resultado financeiro do período');
    const gap = 8,
      cardW = (CW - 2 * gap) / 3;
    for (let i = 0; i < cardKeys.length; i += 3) {
      ensure(56);
      for (let j = 0; j < 3; j++) {
        const k = cardKeys[i + j],
          v = d.metrics[k],
          X = M + j * (cardW + gap),
          tone =
            k === 'marginMinor' || k === 'economicMarginMinor'
              ? v == null
                ? muted
                : v < 0
                  ? red
                  : green
              : k === 'expenseMinor' || k === 'economicTcoMinor'
                ? red
                : teal;
        rect(X, y, cardW, 51, white, line);
        rect(X, y, 3, 51, tone);
        text(label(k), X + 9, y - 7, cardW - 16, font, 8, muted, 10);
        let sz = 16;
        while (sz > 10 && width(value(k, v), bold, sz) > cardW - 18) sz--;
        text(value(k, v), X + 9, y - 24, cardW - 18, bold, sz, tone, sz + 2);
      }
      y -= 59;
    }
    heading('Desempenho operacional');
    pairs(
      ops.map((k) => item(k, d.metrics[k])),
      { columns: 3 },
    );
    newPage('Patrimônio e comparativos');
    heading('Patrimônio e financiamento');
    pairs(
      [
        'acquiredOn',
        'acquisitionMinor',
        'residualMinor',
        'usefulLifeMonths',
        'capitalRatePercent',
        'financingPrincipalMinor',
        'financingRatePercent',
        'financingMonths',
      ].map((k) => item(k, d.profile.patrimony[k])),
    );
    heading('Comparação com veículos da mesma categoria');
    const compareKeys = [
      'costPerKmMinor',
      'costPerHourMinor',
      'kmPerLiter',
      'utilizationPercent',
      'averageMarginMinor',
    ];
    const col = [M + 10, M + 275, M + 397];
    ensure(22);
    rect(M, y, CW, 21, navy);
    draw('Indicador', col[0], y - 14, bold, 9, white);
    draw('Este veículo', col[1], y - 14, bold, 9, white);
    draw('Média da frota', col[2], y - 14, bold, 9, white);
    y -= 21;
    compareKeys.forEach((k, i) => {
      ensure(20);
      rect(M, y, CW, 20, i % 2 ? pale : white, line);
      draw(k === 'averageMarginMinor' ? 'Resultado registrado' : label(k), col[0], y - 13, font, 9, ink);
      draw(value(k, d.metrics[k === 'averageMarginMinor' ? 'marginMinor' : k]), col[1], y - 13, bold, 9, ink);
      draw(value(k, d.benchmark[k]), col[2], y - 13, bold, 9, ink);
      y -= 20;
    });
    y -= 7;
    text(
      'Amostra: ' +
        ['sample', 'distanceSample', 'fuelSample', 'hourSample']
          .map((k) => label(k) + ': ' + value(k, d.benchmark[k]))
          .join('  |  '),
      M,
      y,
      CW,
      font,
      8,
      muted,
      10,
    );
    y -= 25;
    heading('Composição de custos e cadastro');
    pairs(
      [
        ...extra.map((k) => item(k, d.metrics[k])),
        item('lastReadingAt', identity.lastReadingAt),
        item('archivedAt', identity.archivedAt),
        ['Completude (%)', value('', d.completeness)],
      ],
      { columns: 3 },
    );
    if (d.gaps.length || d.alerts.length)
      noteBox(
        'Pendências e alertas',
        [...d.gaps.map((g) => 'Pendência: ' + g), ...d.alerts.map((g) => 'Alerta: ' + g)].join(' | '),
      );
    noteBox('Critérios de cálculo', note);
    if (technical) {
      newPage('Histórico detalhado');
      for (const [key, [title, cols]] of Object.entries(sections)) {
        heading(title);
        const records = d.sections[key] ?? [];
        if (!records.length) {
          text('Nenhum registro no recorte.', M, y, CW, font, 9, muted);
          y -= 23;
          continue;
        }
        for (const r of records) {
          ensure(58);
          rect(M, y, CW, 22, navy);
          text('Registro ' + (r.id ?? ''), M + 10, y - 5, CW - 20, bold, 10, white);
          y -= 26;
          pairs(cols.filter((k) => k !== 'id').map((k) => item(k, r[k])));
          y -= 7;
        }
      }
      const g = d.sections.tracking;
      if (g) {
        heading('Rastreamento - posição atual');
        pairs([item('state', g.state), item('lastReadingAt', g.position?.fixTime)]);
      }
    }
  }

  return doc.save();
}
function excelValue(k, v) {
  return v == null ? null : typeof v === 'number' && k.endsWith('Minor') ? v / 100 : v;
}
function formatValue(r) {
  return r.value == null
    ? ''
    : typeof r.value === 'number'
      ? String(excelValue(r.key, r.value)).replace('.', ',')
      : r.value;
}
