/**
 * Agenda: atendimentos por barbeiro, com as regras RN-01 a RN-07 e a fila de espera.
 * Datas locais ('AAAA-MM-DD') e minutos desde 00:00; o relógio vem de quem chama (testável).
 */
import { randomUUID } from 'node:crypto';
import { HttpError, bad, conflict, missing, requireString, checkRevision } from './http-errors.mjs';
import { audit } from './audit.mjs';
import { checkSlot, freeSlots, blocksForDay, weekdayOf, canMove, editable, BUSY, STATUS } from '../../../packages/domain/src/agenda.mjs';
import { hhmmToMin, minToHHMM } from '../../../packages/domain/src/schedule.mjs';
import { effectiveService } from '../../../packages/domain/src/catalog.mjs';
import { normalizePhoneBR, whatsappLink } from '../../../packages/domain/src/people.mjs';

const iso = () => new Date().toISOString();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const localDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const localMinutes = d => d.getHours() * 60 + d.getMinutes();
const requireDate = (v, label = 'Data') => {
  if (typeof v !== 'string' || !DATE.test(v)) bad(`${label} inválida`);
  const [y, m, d] = v.split('-').map(Number), dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) bad(`${label} inválida`);
  return v;
};
const settings = db => db.prepare("SELECT slot_minutes, buffer_minutes, no_show_warn, approval_mode FROM shop_settings WHERE id='local'").get();

/* ---------- Leitura ---------- */
function itemsOf(db, id) {
  return db.prepare('SELECT service_id AS serviceId, name, price_cents AS priceCents, duration_min AS durationMin FROM appointment_item WHERE appointment_id=? ORDER BY position').all(id);
}
function noShows(db, clientId) {
  return clientId ? db.prepare("SELECT COUNT(*) AS n FROM appointment WHERE client_id=? AND status='no_show'").get(clientId).n : 0;
}
function view(db, r) {
  const client = r.client_id ? db.prepare('SELECT phone_display, phone_e164 FROM client WHERE id=?').get(r.client_id) : null;
  const items = itemsOf(db, r.id);
  return {
    id: r.id, barberId: r.barber_id, clientId: r.client_id, clientName: r.client_name, clientPhone: client?.phone_display ?? '',
    whatsapp: whatsappLink(client?.phone_e164), date: r.date, start: minToHHMM(r.start_min), end: minToHHMM(r.end_min),
    startMin: r.start_min, endMin: r.end_min, status: r.status, statusLabel: STATUS[r.status], overbooked: r.overbooked === 1,
    outsideHours: r.outside_hours === 1, notes: r.notes, cancelReason: r.cancel_reason ?? '', revision: r.revision,
    items, totalCents: items.reduce((s, i) => s + i.priceCents, 0), noShows: noShows(db, r.client_id),
  };
}
export function getAppointment(db, id) { return view(db, db.prepare('SELECT * FROM appointment WHERE id=?').get(id) ?? missing('Agendamento')); }

function dayOf(db, barberId, date) {
  return db.prepare('SELECT start_min AS start, end_min AS end FROM barber_schedule WHERE barber_id=? AND weekday=? ORDER BY start_min').all(barberId, weekdayOf(date));
}
function blocksOf(db, barberId, date) {
  const list = db.prepare(`SELECT starts_at AS startsAt, ends_at AS endsAt, reason FROM time_off
    WHERE (barber_id=? OR barber_id IS NULL) AND starts_at < ? AND ends_at > ?`).all(barberId, date + 'T24:00', date + 'T00:00');
  return blocksForDay(date, list);
}
function busyOf(db, barberId, date, exceptId = '') {
  return db.prepare('SELECT start_min AS start, end_min AS end, client_name AS label, status FROM appointment WHERE barber_id=? AND date=? AND id<>?')
    .all(barberId, date, exceptId).filter(a => BUSY.has(a.status));
}

/** O dia inteiro da agenda: barbeiros ativos com jornada, atendimentos e bloqueios. */
export function agendaDay(db, date) {
  requireDate(date);
  const barbers = db.prepare('SELECT id, name, color FROM barber WHERE active=1 ORDER BY sort_order, name COLLATE NOCASE').all()
    .map(b => ({ ...b, day: dayOf(db, b.id, date).map(i => ({ start: minToHHMM(i.start), end: minToHHMM(i.end) })), blocks: blocksOf(db, b.id, date).map(x => ({ start: minToHHMM(x.start), end: minToHHMM(Math.min(x.end, 1439)), reason: x.reason })) }));
  const appointments = db.prepare('SELECT * FROM appointment WHERE date=? ORDER BY start_min').all(date).map(r => view(db, r));
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM waitlist WHERE status='waiting' AND (date IS NULL OR date>=?)").get(date).n;
  return { date, slotMinutes: settings(db).slot_minutes, barbers, appointments, waiting };
}

/** Próximos horários livres de um barbeiro num dia, para a duração pedida. */
export function nextFree(db, { barberId, date, duration, from = 0 }) {
  const s = settings(db);
  return freeSlots({ duration, day: dayOf(db, barberId, date), blocks: blocksOf(db, barberId, date), busy: busyOf(db, barberId, date), buffer: s.buffer_minutes, step: s.slot_minutes, from })
    .map(minToHHMM);
}

export function clientHistory(db, clientId) {
  return db.prepare('SELECT a.*, b.name AS barber_name FROM appointment a JOIN barber b ON b.id=a.barber_id WHERE a.client_id=? ORDER BY a.date DESC, a.start_min DESC LIMIT 30').all(clientId)
    .map(r => ({ ...view(db, r), barberName: r.barber_name }));
}

/* ---------- Escrita ---------- */
function resolveServices(db, barberId, serviceIds) {
  if (!Array.isArray(serviceIds) || serviceIds.length === 0 || serviceIds.length > 10) bad('Escolha de 1 a 10 serviços');
  const barber = db.prepare('SELECT name FROM barber WHERE id=?').get(barberId);
  return serviceIds.map(id => {
    const s = db.prepare('SELECT * FROM service WHERE id=? AND active=1').get(id) ?? bad('Serviço inexistente ou inativo');
    const o = db.prepare('SELECT * FROM barber_service WHERE barber_id=? AND service_id=?').get(barberId, id);
    if (o && o.enabled === 0) bad(`${barber.name} não faz "${s.name}"`, 'BARBER_DOES_NOT_DO');
    const e = effectiveService({ id, priceCents: s.price_cents, durationMin: s.duration_min }, o && { priceCents: o.price_cents, durationMin: o.duration_min });
    return { serviceId: id, name: s.name, priceCents: e.priceCents, durationMin: e.durationMin };
  });
}

function resolveClient(db, body, cur = {}) {
  if (body.clientId !== undefined && body.clientId !== null && body.clientId !== '') {
    const c = db.prepare('SELECT id, name FROM client WHERE id=? AND active=1').get(body.clientId) ?? bad('Cliente inexistente ou inativo');
    return { id: c.id, name: c.name };
  }
  if (body.clientName !== undefined) return { id: null, name: requireString(body.clientName, 'Nome do cliente', 80) };
  if (cur.client_name) return { id: cur.client_id, name: cur.client_name };
  bad('Informe o cliente');
}

/**
 * Confere o horário e decide: livre, precisa de confirmação (fora da jornada) ou de encaixe do administrador.
 * Devolve as marcas que ficam gravadas no atendimento.
 */
function guardSlot(db, { barberId, date, start, end, exceptId, body, actor, authorizeAdmin }) {
  const s = settings(db);
  const problems = checkSlot({ start, end, day: dayOf(db, barberId, date), blocks: blocksOf(db, barberId, date), busy: busyOf(db, barberId, date, exceptId), buffer: s.buffer_minutes });
  const overlap = problems.filter(p => p.code === 'OVERLAP'), outside = problems.filter(p => p.code !== 'OVERLAP');
  let approver = null;
  if (overlap.length) {
    if (actor.role === 'admin' && body.overbook === true) approver = actor;
    else if (body.overbook === true && body.adminAuth) approver = authorizeAdmin(body.adminAuth);
    else if (body.overbook === true && s.approval_mode === 'reason' && typeof body.approvalReason === 'string' && body.approvalReason.trim()) {
      // Sem o dono por perto: encaixe com motivo; fica na auditoria e no Início do dono.
      const reason = body.approvalReason.trim().slice(0, 200);
      audit(db, barberId, 'OVERBOOK_BY_REASON', { date, start: minToHHMM(start), reason }, actor.id);
      approver = { username: `${actor.username} (motivo: ${reason})` };
    } else {
      const suggestions = nextFree(db, { barberId, date, duration: end - start, from: start }).slice(0, 4);
      throw new HttpError(409, 'SLOT_TAKEN', overlap[0].message + `. Escolha outro horário ou ${s.approval_mode === 'reason' ? 'faça o encaixe com um motivo' : 'peça encaixe ao administrador'}.`, { problems, suggestions, byReason: s.approval_mode === 'reason' });
    }
  }
  if (outside.length && body.outsideHoursOk !== true)
    throw new HttpError(409, 'OUTSIDE_HOURS', outside.map(p => p.message).join('. ') + '. Agendar mesmo assim?', { problems });
  return { overbooked: overlap.length ? 1 : 0, outsideHours: outside.length ? 1 : 0, approver };
}

function writeItems(db, id, items) {
  db.prepare('DELETE FROM appointment_item WHERE appointment_id=?').run(id);
  const ins = db.prepare('INSERT INTO appointment_item(appointment_id,position,service_id,name,price_cents,duration_min) VALUES(?,?,?,?,?,?)');
  items.forEach((it, i) => ins.run(id, i, it.serviceId, it.name, it.priceCents, it.durationMin));
}

export function createAppointment(db, actor, body, { authorizeAdmin }) {
  const barber = db.prepare('SELECT id FROM barber WHERE id=? AND active=1').get(body?.barberId) ?? bad('Barbeiro inexistente ou inativo');
  const date = requireDate(body.date), start = hhmmToMin(body.start);
  if (start === null || start % 5) bad('Horário inválido');
  const items = resolveServices(db, barber.id, body.serviceIds);
  const end = start + items.reduce((s, i) => s + i.durationMin, 0); // RN-02
  if (end > 1440) bad('O atendimento passaria da meia-noite');
  const client = resolveClient(db, body);
  const notes = String(body.notes ?? '').trim().slice(0, 500);
  const g = guardSlot(db, { barberId: barber.id, date, start, end, body, actor, authorizeAdmin });
  const id = randomUUID(), t = iso();
  db.prepare(`INSERT INTO appointment(id,barber_id,client_id,client_name,date,start_min,end_min,overbooked,outside_hours,notes,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, barber.id, client.id, client.name, date, start, end, g.overbooked, g.outsideHours, notes, actor.id, t, t);
  writeItems(db, id, items);
  audit(db, id, 'APPOINTMENT_CREATED', { client: client.name, date, start: body.start, barberId: barber.id, overbooked: !!g.overbooked, authorizedBy: g.approver?.username, outsideHours: !!g.outsideHours }, actor.id);
  if (body.waitlistId) markWaitlist(db, actor, body.waitlistId, 'booked', id);
  return getAppointment(db, id);
}

export function updateAppointment(db, actor, id, body, { authorizeAdmin }) {
  const cur = db.prepare('SELECT * FROM appointment WHERE id=?').get(id) ?? missing('Agendamento');
  checkRevision(cur, body?.revision);
  if (!editable(cur.status)) conflict(`Um atendimento "${STATUS[cur.status]}" não pode ser remarcado`, 'NOT_EDITABLE');
  const barberId = body.barberId ?? cur.barber_id;
  if (!db.prepare('SELECT 1 FROM barber WHERE id=? AND active=1').get(barberId)) bad('Barbeiro inexistente ou inativo');
  const date = body.date === undefined ? cur.date : requireDate(body.date);
  const start = body.start === undefined ? cur.start_min : hhmmToMin(body.start);
  if (start === null || start % 5) bad('Horário inválido');
  const items = body.serviceIds !== undefined || barberId !== cur.barber_id
    ? resolveServices(db, barberId, body.serviceIds ?? itemsOf(db, id).map(i => i.serviceId)) : null;
  // Arrastar só para mudar o horário mantém a duração (inclusive se foi esticada).
  const end = items ? start + items.reduce((s, i) => s + i.durationMin, 0) : start + (body.durationMin ?? (cur.end_min - cur.start_min));
  if (!Number.isInteger(end) || end <= start || end > 1440 || (end - start) % 5) bad('Duração inválida');
  const client = resolveClient(db, body, cur);
  const notes = body.notes === undefined ? cur.notes : String(body.notes ?? '').trim().slice(0, 500);
  const moved = barberId !== cur.barber_id || date !== cur.date || start !== cur.start_min || end !== cur.end_min;
  const g = moved ? guardSlot(db, { barberId, date, start, end, exceptId: id, body, actor, authorizeAdmin })
    : { overbooked: cur.overbooked, outsideHours: cur.outside_hours, approver: null };
  db.prepare(`UPDATE appointment SET barber_id=?,client_id=?,client_name=?,date=?,start_min=?,end_min=?,overbooked=?,outside_hours=?,notes=?,
    revision=revision+1,updated_at=? WHERE id=?`).run(barberId, client.id, client.name, date, start, end, g.overbooked, g.outsideHours, notes, iso(), id);
  if (items) writeItems(db, id, items);
  audit(db, id, moved ? 'APPOINTMENT_RESCHEDULED' : 'APPOINTMENT_UPDATED', {
    client: client.name, from: `${cur.date} ${minToHHMM(cur.start_min)}`, to: `${date} ${minToHHMM(start)}`,
    barberChanged: barberId !== cur.barber_id, overbooked: !!g.overbooked, authorizedBy: g.approver?.username,
  }, actor.id);
  return getAppointment(db, id);
}

export function setStatus(db, actor, id, body, now) {
  const cur = db.prepare('SELECT * FROM appointment WHERE id=?').get(id) ?? missing('Agendamento');
  checkRevision(cur, body?.revision);
  const to = body.status;
  if (!STATUS[to]) bad('Situação inválida');
  if (!canMove(cur.status, to)) conflict(`Não dá para passar de "${STATUS[cur.status]}" para "${STATUS[to]}"`, 'INVALID_TRANSITION');
  let reason = null;
  if (to === 'cancelled') reason = requireString(body.reason, 'Motivo do cancelamento', 200); // RN-05
  if (to === 'no_show') { // RN-05: só depois do horário marcado
    const today = localDate(now);
    if (cur.date > today || (cur.date === today && localMinutes(now) < cur.start_min)) conflict('Só dá para marcar falta depois do horário do atendimento', 'TOO_EARLY');
  }
  if (to === 'scheduled' && cur.status === 'no_show') {
    const s = settings(db);
    const clash = checkSlot({ start: cur.start_min, end: cur.end_min, day: [{ start: 0, end: 1440 }], busy: busyOf(db, cur.barber_id, cur.date, id), buffer: s.buffer_minutes });
    if (clash.length) conflict('O horário já foi ocupado. Remarque em vez de desfazer a falta.', 'SLOT_TAKEN');
  }
  db.prepare('UPDATE appointment SET status=?, cancel_reason=COALESCE(?,cancel_reason), revision=revision+1, updated_at=? WHERE id=?').run(to, reason, iso(), id);
  audit(db, id, 'APPOINTMENT_STATUS', { client: cur.client_name, from: cur.status, to, reason }, actor.id);
  return getAppointment(db, id);
}

/* ---------- Fila de espera ---------- */
const waitView = r => ({
  id: r.id, clientId: r.client_id, clientName: r.client_name, phone: r.phone_display ?? '', barberId: r.barber_id, barberName: r.barber_name ?? null,
  serviceIds: JSON.parse(r.service_ids_json), date: r.date, preference: r.preference, status: r.status, createdAt: r.created_at,
});
export function listWaitlist(db) {
  return db.prepare(`SELECT w.*, b.name AS barber_name FROM waitlist w LEFT JOIN barber b ON b.id=w.barber_id
    WHERE w.status='waiting' ORDER BY w.created_at`).all().map(waitView);
}
export function addWaitlist(db, actor, body) {
  const client = resolveClient(db, body ?? {});
  let phone = client.id ? db.prepare('SELECT phone_display FROM client WHERE id=?').get(client.id).phone_display : null;
  if (!client.id && body.phone) { const p = normalizePhoneBR(String(body.phone)); if (!p) bad('Celular inválido', 'INVALID_PHONE'); phone = p.display; }
  if (body.barberId && !db.prepare('SELECT 1 FROM barber WHERE id=? AND active=1').get(body.barberId)) bad('Barbeiro inexistente');
  const serviceIds = Array.isArray(body.serviceIds) ? body.serviceIds : [];
  for (const s of serviceIds) if (!db.prepare('SELECT 1 FROM service WHERE id=?').get(s)) bad('Serviço inexistente');
  const date = body.date ? requireDate(body.date) : null;
  const id = randomUUID(), t = iso();
  db.prepare(`INSERT INTO waitlist(id,client_id,client_name,phone_display,barber_id,service_ids_json,date,preference,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, client.id, client.name, phone, body.barberId || null, JSON.stringify(serviceIds), date, String(body.preference ?? '').trim().slice(0, 120), actor.id, t, t);
  audit(db, id, 'WAITLIST_ADDED', { client: client.name, date }, actor.id);
  return listWaitlist(db).find(w => w.id === id);
}
export function markWaitlist(db, actor, id, status, appointmentId = null) {
  if (!['booked', 'removed'].includes(status)) bad('Situação inválida');
  const cur = db.prepare('SELECT * FROM waitlist WHERE id=?').get(id) ?? missing('Item da fila');
  if (cur.status !== 'waiting') conflict('Este cliente já saiu da fila', 'NOT_WAITING');
  db.prepare('UPDATE waitlist SET status=?, appointment_id=?, updated_at=? WHERE id=?').run(status, appointmentId, iso(), id);
  audit(db, id, status === 'booked' ? 'WAITLIST_BOOKED' : 'WAITLIST_REMOVED', { client: cur.client_name }, actor.id);
  return { ok: true };
}
