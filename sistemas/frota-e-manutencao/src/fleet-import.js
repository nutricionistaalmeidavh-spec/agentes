// No external service or dependency. CSV exported from spreadsheets, UTF-8.
import { createFleetExpense } from './finance.js';
import { createFleetFueling } from './catalog.js';
import {
  createMaintenanceWorkOrder,
  addMaintenanceItem,
  authorizeMaintenanceOrder,
  startMaintenanceOrder,
  completeMaintenanceOrder,
} from '../shared/domain-maintenance.mjs';
export function readCsvRows(input) {
  if (typeof input !== 'string' || input.length > 100000) throw Error('CSV inválido ou acima de 100 mil caracteres.');
  const text = input.replace(/^\uFEFF/, '').trim();
  const delimiter = text.split(/\r?\n/, 1)[0].includes(';') ? ';' : ',';
  const rows = [];
  let row = [],
    field = '',
    quoted = false,
    closed = false;
  const flush = () => {
    row.push(field);
    field = '';
    closed = false;
  };
  const end = () => {
    flush();
    if (row.some((x) => x.trim())) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
      continue;
    }
    if (c === delimiter) {
      flush();
      continue;
    }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      end();
      continue;
    }
    if (closed) throw Error('CSV: conteúdo após aspas.');
    if (c === '"') {
      if (field) throw Error('CSV: aspas inválidas.');
      quoted = true;
      continue;
    }
    field += c;
  }
  if (quoted) throw Error('CSV: aspas não fechadas.');
  end();
  if (rows.length > 1001) throw Error('Limite de 1000 linhas por lote.');
  return rows;
}
const key = (x) =>
  String(x ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
// Accepted header names per canonical field (first match wins; explicit mapping overrides).
const ALIASES = {
  codigo: ['codigo', 'cod', 'id'],
  veiculo: ['veiculo', 'placa', 'caminhao', 'munck'],
  litros: ['litros', 'litro', 'lts'],
  preco: ['preco', 'preco litro', 'preco/l', 'valor litro'],
  valor: ['valor', 'valor total', 'total'],
  km: ['km', 'km atual', 'hodometro', 'odometro'],
  data: ['data', 'dt', 'competencia', 'data da despesa', 'vencimento'],
  vencimento: ['vencimento', 'data de vencimento'],
  pagamento: ['pagamento', 'data pagamento', 'data de pagamento', 'pago em'],
  forma: ['forma', 'forma de pagamento', 'meio de pagamento'],
  categoria: ['categoria', 'tipo de despesa'],
  servico: ['servico', 'despesa', 'descricao', 'descricao do servico'],
  custo: ['custo', 'valor', 'valor total', 'total'],
  posto: ['posto', 'despesa', 'fornecedor', 'local'],
  aba: ['aba'],
};
function resolveColumns(header, fields, mapping) {
  const idx = {};
  for (const k of fields) {
    const wanted = mapping[k] ? [key(mapping[k])] : (ALIASES[k] ?? [k]).map(key);
    idx[k] = wanted.map((w) => header.indexOf(w)).find((i) => i >= 0) ?? -1;
  }
  return idx;
}
function mappedRows(csv, keys, mapping = {}, optional = []) {
  const rows = readCsvRows(csv),
    header = (rows.shift() ?? []).map(key);
  if (new Set(header).size !== header.length) throw Error('Cabeçalho com colunas repetidas.');
  const idx = resolveColumns(header, [...keys, ...optional], mapping),
    missing = keys.filter((k) => idx[k] < 0);
  if (missing.length)
    throw Error('Cabeçalho obrigatório: ' + keys.join(';') + '. Faltando: ' + missing.join(', ') + '.');
  return rows.map((r, i) => ({
    line: i + 2,
    malformed: r.length !== header.length,
    ...Object.fromEntries([...keys, ...optional].map((k) => [k, idx[k] < 0 ? '' : String(r[idx[k]] ?? '').trim()])),
  }));
}
// Deterministic code for rows without "codigo", so re-importing the same file is flagged as duplicate.
const fnv = (s) => {
  let h = 0x811c9dc5;
  for (const c of s) {
    h ^= c.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
};
export function parseFleetCsv(input, mapping = {}) {
  const rows = mappedRows(input, ['codigo', 'placa', 'km', 'horimetro'], mapping);
  return rows.map((r) => ({
    line: r.line,
    assetId: r.codigo,
    plate: r.placa.toUpperCase(),
    odometer: r.km ? Number(r.km.replace(',', '.')) : NaN,
    hourmeter: r.horimetro ? Number(r.horimetro.replace(',', '.')) : NaN,
    malformed: r.malformed,
  }));
}
export async function previewFleetCsv(csv, existing = [], mapping = {}) {
  const codes = new Set(existing.map((x) => x.assetId)),
    plates = new Set(existing.map((x) => x.plate?.toUpperCase()));
  return parseFleetCsv(csv, mapping).map((r) => {
    let status = 'ready',
      reason = '';
    if (
      r.malformed ||
      !r.assetId ||
      !r.plate ||
      !Number.isFinite(r.odometer) ||
      r.odometer < 0 ||
      !Number.isFinite(r.hourmeter) ||
      r.hourmeter < 0
    ) {
      status = 'invalid';
      reason = 'Confira código, placa, km e horímetro.';
    } else if (codes.has(r.assetId) || plates.has(r.plate)) {
      status = 'duplicate';
      reason = 'Código ou placa já existente no cadastro ou lote.';
    }
    if (status === 'ready') {
      codes.add(r.assetId);
      plates.add(r.plate);
    }
    return { ...r, status, reason };
  });
}
const toNumber = (s) => {
  let t = String(s).replace(/R\$|\s/g, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  return t === '' ? NaN : Number(t);
};
const number = (s, label) => {
  const n = toNumber(s);
  if (!Number.isFinite(n) || n < 0) throw Error('Valor inválido: ' + label);
  return n;
};
const date = (s) => {
  let v = s;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
    const [d, m, y] = s.split('/');
    v = y + '-' + m + '-' + d;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw Error('Use data DD/MM/AAAA ou AAAA-MM-DD.');
  const d = new Date(v + 'T12:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw Error('Data inválida.');
  return d.toISOString();
};
export function createFleetImport({ fleet, saveVehicle, orders, finance }) {
  let tail = Promise.resolve();
  const serialize = (fn) => {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  };
  const preview = async ({ csv, kind = 'fleet', mapping = {}, defaultAssetId = '' }) => {
    const vehicles = (await fleet.vehicles.list()).map((x) => x.payload);
    if (kind === 'fleet') return { rows: await previewFleetCsv(csv, vehicles, mapping) };
    if (!['fuelings', 'maintenance', 'expenses'].includes(kind)) throw Error('Tipo de importação inválido.');
    const repo = kind === 'fuelings' ? fleet.fuelings : kind === 'expenses' ? finance : orders,
      ids = new Set((await repo.list()).map((r) => r.id)),
      assets = new Set(vehicles.map((v) => v.assetId));
    const keys = kind === 'fuelings' ? ['litros', 'data'] : ['servico', 'data', 'custo'];
    const optional =
      kind === 'fuelings'
        ? ['codigo', 'veiculo', 'preco', 'valor', 'km', 'posto', 'aba']
        : kind === 'expenses'
          ? ['codigo', 'veiculo', 'aba', 'vencimento', 'pagamento', 'forma', 'categoria']
          : ['codigo', 'veiculo', 'km', 'aba'];
    const seen = new Map();
    const rows = mappedRows(csv, keys, mapping, optional).map((r) => {
      const rawAsset = r.veiculo || defaultAssetId || '',
        assetId =
          vehicles.find(
            (v) =>
              v.assetId === rawAsset ||
              v.plate?.replace(/[^A-Z0-9]/gi, '').toUpperCase() === rawAsset.replace(/[^A-Z0-9]/gi, '').toUpperCase(),
          )?.assetId ?? rawAsset,
        sig = [kind, assetId, r.data, r.litros ?? r.servico, r.valor || r.preco || r.custo].join('|'),
        n = (seen.get(sig) ?? 0) + 1;
      seen.set(sig, n);
      const id = r.codigo || 'imp-' + fnv(sig) + (n > 1 ? '-' + n : '');
      const base = {
        line: r.line,
        sheet: r.aba || '',
        id,
        assetId,
        plate: vehicles.find((v) => v.assetId === assetId)?.plate ?? '',
      };
      if (r.malformed) return { ...base, status: 'invalid', reason: 'Linha com colunas faltando.' };
      if (!assets.has(assetId))
        return {
          ...base,
          status: 'invalid',
          reason: assetId ? 'Veículo não cadastrado.' : 'Escolha o veículo da planilha ou inclua a coluna veiculo.',
        };
      if (ids.has(id)) return { ...base, status: 'duplicate', reason: 'Registro já cadastrado.' };
      try {
        const when = date(r.data),
          km = r.km ? number(r.km, 'KM') : null;
        let payload;
        if (kind === 'fuelings') {
          const liters = number(r.litros, 'litros');
          const unit = r.preco ? number(r.preco, 'preço') : r.valor ? number(r.valor, 'valor') / liters : NaN;
          if (!Number.isFinite(unit) || unit <= 0) throw Error('Informe preço por litro ou valor total.');
          payload = createFleetFueling({
            id,
            assetId,
            liters,
            unitPriceMinor: unit * 100,
            odometer: km,
            occurredAt: when,
            receiptRef: r.posto || null,
            historical: true,
            originalTotalMinor: r.valor ? Math.round(number(r.valor, 'valor') * 100) : null,
          });
        } else if (kind === 'expenses') {
          if (
            /^(fuel:|maintenance:|commercial-income:|commercial-cost:|equipment-maintenance:|freight-income:)/.test(id)
          )
            throw Error('Código reservado a lançamento automático.');
          payload = createFleetExpense({
            id,
            assetId,
            description: r.servico,
            amountMinor: Math.round(number(r.custo, 'valor') * 100),
            category: r.categoria || 'other',
            occurredAt: when,
            dueDate: r.vencimento ? date(r.vencimento) : null,
            paymentDate: r.pagamento ? date(r.pagamento) : null,
            paymentMethod: r.forma || null,
          });
        } else {
          let o = createMaintenanceWorkOrder({ id, assetId, title: r.servico, openedAt: when });
          o = addMaintenanceItem(o, {
            id: id + ':historical',
            type: 'service',
            description: r.servico,
            quantity: 1,
            unitCostMinor: Math.round(number(r.custo, 'custo') * 100),
          });
          o = authorizeMaintenanceOrder(o, { authorizedByPartyId: 'historical-import', authorizedAt: when });
          o = startMaintenanceOrder(o, { technicianPartyId: 'historical-import', startedAt: when });
          payload = completeMaintenanceOrder(o, {
            completedAt: when,
            meterReading: km,
            notes: 'Registro histórico importado; não movimenta estoque.',
          });
        }
        ids.add(id);
        return { ...base, payload, status: 'ready', reason: '' };
      } catch (e) {
        return { ...base, status: 'invalid', reason: e.message };
      }
    });
    return { rows };
  };
  return {
    kind: 'table-form',
    load: async () => ({ rows: [] }),
    actions: {
      preview,
      apply: (input) =>
        serialize(async () => {
          const { rows } = await preview(input),
            results = [];
          for (const r of rows) {
            if (r.status !== 'ready') {
              results.push(r);
              continue;
            }
            try {
              if (['fuelings', 'maintenance', 'expenses'].includes(input.kind))
                await (input.kind === 'fuelings' ? fleet.fuelings : input.kind === 'expenses' ? finance : orders).save(
                  r.payload,
                  { expectedVersion: 0 },
                );
              else
                await saveVehicle({
                  assetId: r.assetId,
                  plate: r.plate,
                  odometer: r.odometer,
                  hourmeter: r.hourmeter,
                  expectedVersion: 0,
                });
              results.push({ ...r, status: 'imported' });
            } catch (e) {
              results.push({ ...r, status: 'error', reason: e.message });
            }
          }
          return { rows: results, imported: results.filter((x) => x.status === 'imported').length };
        }),
    },
  };
}
