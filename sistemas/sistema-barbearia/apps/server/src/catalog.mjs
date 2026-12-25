/**
 * Cadastros: barbeiros (jornada, folgas, serviços que faz), serviços e combos, produtos.
 * Nada com histórico é apagado: cadastros são inativados (RN-28).
 */
import { randomUUID } from 'node:crypto';
import { bad, conflict, missing, requireString, requireInt, requireCents, optionalBp, checkRevision } from './http-errors.mjs';
import { audit } from './audit.mjs';
import { normalizePhoneBR } from '../../../packages/domain/src/people.mjs';
import { validateWeek } from '../../../packages/domain/src/schedule.mjs';

const now = () => new Date().toISOString();
const bool = (v, label) => { if (typeof v !== 'boolean') bad(`${label} inválido`); return v ? 1 : 0; };
const COLORS = /^#[0-9a-f]{6}$/;
const duration = (v, label = 'Duração') => { requireInt(v, label + ' (minutos)', 5, 600); if (v % 5) bad(label + ' deve ser múltiplo de 5 minutos'); return v; };
const nullable = (v, fn) => (v === null || v === undefined || v === '') ? null : fn(v);
const wrap = fn => { try { return fn(); } catch (e) { if (e instanceof RangeError) bad(e.message); throw e; } };

/* ---------- Barbeiros ---------- */
const barberView = (r, schedule, services) => ({
  id: r.id, name: r.name, phone: r.phone_e164 ? normalizePhoneBR(r.phone_e164)?.display ?? r.phone_e164 : '', color: r.color,
  commissionBp: r.commission_bp, active: r.active === 1, operatorId: r.operator_id ?? null, sortOrder: r.sort_order, revision: r.revision,
  schedule: schedule.map(s => ({ weekday: s.weekday, start: s.start_min, end: s.end_min })),
  services: services.map(s => ({ serviceId: s.service_id, enabled: s.enabled === 1, priceCents: s.price_cents, durationMin: s.duration_min, commissionBp: s.commission_bp, commissionFixedCents: s.commission_fixed_cents })),
});

export function listBarbers(db, { includeInactive = false } = {}) {
  const rows = db.prepare(`SELECT * FROM barber ${includeInactive ? '' : 'WHERE active=1'} ORDER BY active DESC, sort_order, name COLLATE NOCASE`).all();
  const sched = db.prepare('SELECT * FROM barber_schedule WHERE barber_id=? ORDER BY weekday,start_min');
  const svc = db.prepare('SELECT * FROM barber_service WHERE barber_id=?');
  return rows.map(r => barberView(r, sched.all(r.id), svc.all(r.id)));
}
const getBarber = (db, id) => db.prepare('SELECT * FROM barber WHERE id=?').get(id) ?? missing('Barbeiro');

function barberFields(b, cur = {}) {
  const phoneText = b.phone ?? undefined;
  let phone = cur.phone_e164 ?? null;
  if (phoneText !== undefined) {
    if (phoneText === '' || phoneText === null) phone = null;
    else { const p = normalizePhoneBR(phoneText); if (!p) bad('Telefone inválido. Use DDD + número, ex.: (31) 98888-0000'); phone = p.e164; }
  }
  const color = (b.color ?? cur.color ?? '#0b6cff').toLowerCase();
  if (!COLORS.test(color)) bad('Cor inválida');
  return {
    name: requireString(b.name ?? cur.name, 'Nome', 80), phone_e164: phone, color,
    commission_bp: b.commissionBp === undefined ? (cur.commission_bp ?? null) : optionalBp(b.commissionBp, 'Comissão padrão'),
    sort_order: b.sortOrder === undefined ? (cur.sort_order ?? 0) : requireInt(b.sortOrder, 'Ordem', 0, 999),
    active: b.active === undefined ? (cur.active ?? 1) : bool(b.active, 'Ativo'),
    operator_id: b.operatorId === undefined ? (cur.operator_id ?? null) : (b.operatorId || null),
  };
}
function checkOperatorLink(db, operatorId, barberId) {
  if (!operatorId) return;
  const op = db.prepare('SELECT role FROM operator_account WHERE id=?').get(operatorId);
  if (!op || op.role !== 'barber') bad('O usuário ligado precisa ter o perfil Barbeiro');
  if (db.prepare('SELECT 1 FROM barber WHERE operator_id=? AND id<>?').get(operatorId, barberId ?? '')) bad('Este usuário já está ligado a outro barbeiro');
}

/** Barbeiro do usuário logado: pelo vínculo do cadastro ou, sem vínculo, pelo mesmo nome. */
export function barberForOperator(db, user) {
  if (user?.role !== 'barber') return null;
  return db.prepare('SELECT id, name FROM barber WHERE operator_id=?').get(user.id)
    ?? db.prepare('SELECT id, name FROM barber WHERE operator_id IS NULL AND active=1 AND lower(trim(name))=lower(trim(?))').get(user.displayName) ?? null;
}

export function createBarber(db, actor, body) {
  const f = barberFields(body ?? {});
  const id = randomUUID(), t = now();
  checkOperatorLink(db, f.operator_id, id);
  db.prepare('INSERT INTO barber(id,name,phone_e164,color,commission_bp,active,sort_order,operator_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id, f.name, f.phone_e164, f.color, f.commission_bp, f.active, f.sort_order, f.operator_id, t, t);
  if (Array.isArray(body?.schedule)) writeSchedule(db, id, body.schedule);
  audit(db, id, 'BARBER_CREATED', { name: f.name }, actor.id);
  return listBarbers(db, { includeInactive: true }).find(b => b.id === id);
}

export function updateBarber(db, actor, id, body) {
  const cur = getBarber(db, id);
  checkRevision(cur, body?.revision);
  const f = barberFields(body, cur);
  checkOperatorLink(db, f.operator_id, id);
  db.prepare('UPDATE barber SET name=?,phone_e164=?,color=?,commission_bp=?,active=?,sort_order=?,operator_id=?,revision=revision+1,updated_at=? WHERE id=?')
    .run(f.name, f.phone_e164, f.color, f.commission_bp, f.active, f.sort_order, f.operator_id, now(), id);
  if (Array.isArray(body.schedule)) writeSchedule(db, id, body.schedule);
  if (Array.isArray(body.services)) writeBarberServices(db, id, body.services);
  const changed = Object.keys(f).filter(k => f[k] !== cur[k]);
  if (Array.isArray(body.schedule)) changed.push('jornada');
  if (Array.isArray(body.services)) changed.push('serviços');
  audit(db, id, f.active !== cur.active ? (f.active ? 'BARBER_ENABLED' : 'BARBER_DISABLED') : 'BARBER_UPDATED', { name: f.name, changed }, actor.id);
  return listBarbers(db, { includeInactive: true }).find(b => b.id === id);
}

function writeSchedule(db, barberId, intervals) {
  const week = wrap(() => validateWeek(intervals));
  db.prepare('DELETE FROM barber_schedule WHERE barber_id=?').run(barberId);
  const ins = db.prepare('INSERT INTO barber_schedule(barber_id,weekday,start_min,end_min) VALUES(?,?,?,?)');
  for (const i of week) ins.run(barberId, i.weekday, i.start, i.end);
}

function writeBarberServices(db, barberId, list) {
  const exists = db.prepare('SELECT 1 FROM service WHERE id=?');
  db.prepare('DELETE FROM barber_service WHERE barber_id=?').run(barberId);
  const ins = db.prepare('INSERT INTO barber_service(barber_id,service_id,enabled,price_cents,duration_min,commission_bp,commission_fixed_cents) VALUES(?,?,?,?,?,?,?)');
  const seen = new Set();
  for (const s of list) {
    if (!exists.get(s?.serviceId)) bad('Serviço inexistente na lista do barbeiro');
    if (seen.has(s.serviceId)) bad('Serviço repetido na lista do barbeiro'); seen.add(s.serviceId);
    ins.run(barberId, s.serviceId, s.enabled === false ? 0 : 1,
      nullable(s.priceCents, v => requireCents(v, 'Preço do barbeiro')), nullable(s.durationMin, v => duration(v, 'Duração do barbeiro')),
      optionalBp(s.commissionBp, 'Comissão do barbeiro'), nullable(s.commissionFixedCents, v => requireCents(v, 'Comissão fixa')));
  }
}

/* ---------- Folgas e bloqueios ---------- */
export function listTimeOff(db, { from, to } = {}) {
  const a = from ?? '0000', b = to ?? '9999';
  return db.prepare(`SELECT t.id,t.barber_id AS barberId,t.starts_at AS startsAt,t.ends_at AS endsAt,t.reason,b.name AS barberName
    FROM time_off t LEFT JOIN barber b ON b.id=t.barber_id WHERE t.ends_at > ? AND t.starts_at < ? ORDER BY t.starts_at`).all(a, b);
}
const isoLocal = (v, label) => { if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) || isNaN(new Date(v))) bad(`${label} inválido`); return v; };
export function createTimeOff(db, actor, body) {
  const barberId = body?.barberId ?? null;
  if (barberId) getBarber(db, barberId);
  const startsAt = isoLocal(body?.startsAt, 'Início'), endsAt = isoLocal(body?.endsAt, 'Fim');
  if (endsAt <= startsAt) bad('O fim precisa ser depois do início');
  const reason = requireString(body?.reason, 'Motivo', 120);
  const id = randomUUID();
  db.prepare('INSERT INTO time_off(id,barber_id,starts_at,ends_at,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)').run(id, barberId, startsAt, endsAt, reason, actor.id, now());
  audit(db, id, 'TIME_OFF_CREATED', { barberId, startsAt, endsAt, reason }, actor.id);
  return listTimeOff(db).find(t => t.id === id);
}
export function deleteTimeOff(db, actor, id) {
  const row = db.prepare('SELECT * FROM time_off WHERE id=?').get(id) ?? missing('Bloqueio');
  db.prepare('DELETE FROM time_off WHERE id=?').run(id);
  audit(db, id, 'TIME_OFF_REMOVED', { barberId: row.barber_id, startsAt: row.starts_at, endsAt: row.ends_at, reason: row.reason }, actor.id);
  return { ok: true };
}

/* ---------- Serviços e combos ---------- */
export function listServices(db, { includeInactive = false } = {}) {
  const rows = db.prepare(`SELECT * FROM service ${includeInactive ? '' : 'WHERE active=1'} ORDER BY active DESC, is_combo, category, sort_order, name COLLATE NOCASE`).all();
  const items = db.prepare('SELECT service_id FROM combo_item WHERE combo_id=?');
  return rows.map(r => ({ id: r.id, name: r.name, category: r.category, priceCents: r.price_cents, durationMin: r.duration_min,
    commissionBp: r.commission_bp, isCombo: r.is_combo === 1, active: r.active === 1, revision: r.revision,
    comboItems: r.is_combo ? items.all(r.id).map(i => i.service_id) : [] }));
}
function serviceFields(db, b, cur = {}) {
  const isCombo = b.isCombo === undefined ? (cur.is_combo ?? 0) : bool(b.isCombo, 'Combo');
  const f = {
    name: requireString(b.name ?? cur.name, 'Nome', 80), category: requireString(b.category ?? cur.category ?? 'Geral', 'Categoria', 40),
    price_cents: requireCents(b.priceCents ?? cur.price_cents, 'Preço'),
    duration_min: duration(b.durationMin ?? cur.duration_min),
    commission_bp: b.commissionBp === undefined ? (cur.commission_bp ?? null) : optionalBp(b.commissionBp, 'Comissão'),
    is_combo: isCombo, active: b.active === undefined ? (cur.active ?? 1) : bool(b.active, 'Ativo'),
  };
  let items = null;
  if (isCombo && (b.comboItems !== undefined || !cur.id)) {
    items = b.comboItems;
    if (!Array.isArray(items) || items.length < 2) bad('Um combo precisa de pelo menos 2 serviços');
    if (new Set(items).size !== items.length) bad('Serviço repetido no combo');
    for (const sid of items) {
      const s = db.prepare('SELECT is_combo FROM service WHERE id=?').get(sid);
      if (!s) bad('Serviço do combo não existe');
      if (s.is_combo) bad('Um combo não pode conter outro combo');
    }
  }
  return { f, items };
}
function writeCombo(db, id, items) {
  db.prepare('DELETE FROM combo_item WHERE combo_id=?').run(id);
  if (!items) return;
  const ins = db.prepare('INSERT INTO combo_item(combo_id,service_id) VALUES(?,?)');
  for (const s of items) { if (s === id) bad('Um combo não pode conter ele mesmo'); ins.run(id, s); }
}
export function createService(db, actor, body) {
  const { f, items } = serviceFields(db, body ?? {});
  const id = randomUUID(), t = now();
  db.prepare('INSERT INTO service(id,name,category,price_cents,duration_min,commission_bp,is_combo,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id, f.name, f.category, f.price_cents, f.duration_min, f.commission_bp, f.is_combo, f.active, t, t);
  writeCombo(db, id, items);
  audit(db, id, f.is_combo ? 'COMBO_CREATED' : 'SERVICE_CREATED', { name: f.name, priceCents: f.price_cents }, actor.id);
  return listServices(db, { includeInactive: true }).find(s => s.id === id);
}
export function updateService(db, actor, id, body) {
  const cur = db.prepare('SELECT * FROM service WHERE id=?').get(id) ?? missing('Serviço');
  checkRevision(cur, body?.revision);
  const { f, items } = serviceFields(db, body, cur);
  if (!f.active && cur.active) {
    const inCombo = db.prepare('SELECT s.name FROM combo_item c JOIN service s ON s.id=c.combo_id WHERE c.service_id=? AND s.active=1').get(id);
    if (inCombo) conflict(`Este serviço faz parte do combo "${inCombo.name}". Desative o combo antes.`, 'IN_ACTIVE_COMBO');
  }
  db.prepare('UPDATE service SET name=?,category=?,price_cents=?,duration_min=?,commission_bp=?,is_combo=?,active=?,revision=revision+1,updated_at=? WHERE id=?')
    .run(f.name, f.category, f.price_cents, f.duration_min, f.commission_bp, f.is_combo, f.active, now(), id);
  if (items || !f.is_combo) writeCombo(db, id, f.is_combo ? items : null);
  audit(db, id, 'SERVICE_UPDATED', { name: f.name, changed: Object.keys(f).filter(k => f[k] !== cur[k]) }, actor.id);
  return listServices(db, { includeInactive: true }).find(s => s.id === id);
}

/* ---------- Produtos ---------- */
export function listProducts(db, { includeInactive = false } = {}) {
  return db.prepare(`SELECT * FROM product ${includeInactive ? '' : 'WHERE active=1'} ORDER BY active DESC, category, name COLLATE NOCASE`).all()
    .map(r => ({ id: r.id, name: r.name, barcode: r.barcode ?? '', category: r.category, costCents: r.cost_cents, priceCents: r.price_cents,
      commissionBp: r.commission_bp, minStock: r.min_stock, active: r.active === 1, revision: r.revision }));
}
function productFields(b, cur = {}) {
  const barcode = b.barcode === undefined ? (cur.barcode ?? null) : (String(b.barcode ?? '').trim() || null);
  if (barcode && !/^\d{6,14}$/.test(barcode)) bad('Código de barras deve ter de 6 a 14 números');
  return {
    name: requireString(b.name ?? cur.name, 'Nome', 80), barcode, category: requireString(b.category ?? cur.category ?? 'Geral', 'Categoria', 40),
    cost_cents: requireCents(b.costCents ?? cur.cost_cents ?? 0, 'Custo'), price_cents: requireCents(b.priceCents ?? cur.price_cents, 'Preço'),
    commission_bp: b.commissionBp === undefined ? (cur.commission_bp ?? null) : optionalBp(b.commissionBp, 'Comissão'),
    min_stock: requireInt(b.minStock ?? cur.min_stock ?? 0, 'Estoque mínimo', 0, 100000),
    active: b.active === undefined ? (cur.active ?? 1) : bool(b.active, 'Ativo'),
  };
}
const barcodeTaken = (db, code, id) => code && db.prepare('SELECT name FROM product WHERE barcode=? AND id<>?').get(code, id ?? '');
export function createProduct(db, actor, body) {
  const f = productFields(body ?? {});
  const dup = barcodeTaken(db, f.barcode); if (dup) conflict(`Código de barras já usado em "${dup.name}"`, 'BARCODE_TAKEN');
  const id = randomUUID(), t = now();
  db.prepare('INSERT INTO product(id,name,barcode,category,cost_cents,price_cents,commission_bp,min_stock,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, f.name, f.barcode, f.category, f.cost_cents, f.price_cents, f.commission_bp, f.min_stock, f.active, t, t);
  audit(db, id, 'PRODUCT_CREATED', { name: f.name, priceCents: f.price_cents }, actor.id);
  return listProducts(db, { includeInactive: true }).find(p => p.id === id);
}
export function updateProduct(db, actor, id, body) {
  const cur = db.prepare('SELECT * FROM product WHERE id=?').get(id) ?? missing('Produto');
  checkRevision(cur, body?.revision);
  const f = productFields(body, cur);
  const dup = barcodeTaken(db, f.barcode, id); if (dup) conflict(`Código de barras já usado em "${dup.name}"`, 'BARCODE_TAKEN');
  db.prepare('UPDATE product SET name=?,barcode=?,category=?,cost_cents=?,price_cents=?,commission_bp=?,min_stock=?,active=?,revision=revision+1,updated_at=? WHERE id=?')
    .run(f.name, f.barcode, f.category, f.cost_cents, f.price_cents, f.commission_bp, f.min_stock, f.active, now(), id);
  audit(db, id, 'PRODUCT_UPDATED', { name: f.name, changed: Object.keys(f).filter(k => f[k] !== cur[k]) }, actor.id);
  return listProducts(db, { includeInactive: true }).find(p => p.id === id);
}
