/**
 * Clientes: cadastro rápido (nome + celular), busca instantânea e importação de planilha (CSV).
 * Celular repetido gera aviso (409 PHONE_TAKEN) e só grava com confirmação explícita (RN-05).
 */
import { randomUUID } from 'node:crypto';
import { bad, conflict, missing, requireString, checkRevision } from './http-errors.mjs';
import { audit } from './audit.mjs';
import { normalizePhoneBR, whatsappLink, searchKey, tidyName, validBirthdate, upcomingBirthdays, birthdaysOfMonth, fillMessage } from '../../../packages/domain/src/people.mjs';
import { clockNow, localDay } from './clock.mjs';

const now = () => new Date().toISOString();
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const MAX_IMPORT = 5000;

const view = r => ({
  id: r.id, name: r.name, phone: r.phone_display ?? '', phoneE164: r.phone_e164 ?? '', whatsapp: whatsappLink(r.phone_e164),
  email: r.email ?? '', birthdate: r.birthdate ?? '', notes: r.notes, active: r.active === 1, revision: r.revision, createdAt: r.created_at,
});

/** Converte "DD/MM/AAAA" em "AAAA-MM-DD"; mantém "AAAA-MM-DD". */
function toIsoDate(s) {
  const t = String(s ?? '').trim();
  const br = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return br ? `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}` : t;
}

function clientFields(b, cur = {}) {
  const name = tidyName(requireString(b.name ?? cur.name, 'Nome', 80));
  let phone = { e164: cur.phone_e164 ?? null, display: cur.phone_display ?? null };
  if (b.phone !== undefined) {
    if (b.phone === null || String(b.phone).trim() === '') phone = { e164: null, display: null };
    else { const p = normalizePhoneBR(String(b.phone)); if (!p) bad('Celular inválido. Use DDD + número, ex.: (31) 98888-0000', 'INVALID_PHONE'); phone = p; }
  }
  let email = b.email === undefined ? (cur.email ?? null) : (String(b.email ?? '').trim().toLowerCase() || null);
  if (email && !EMAIL.test(email)) bad('E-mail inválido', 'INVALID_EMAIL');
  let birthdate = b.birthdate === undefined ? (cur.birthdate ?? null) : (String(b.birthdate ?? '').trim() || null);
  if (birthdate) { birthdate = validBirthdate(toIsoDate(birthdate)); if (!birthdate) bad('Data de nascimento inválida', 'INVALID_BIRTHDATE'); }
  const notes = b.notes === undefined ? (cur.notes ?? '') : String(b.notes ?? '').trim();
  if (notes.length > 1000) bad('Observações: no máximo 1000 caracteres');
  const active = b.active === undefined ? (cur.active ?? 1) : (b.active === true ? 1 : b.active === false ? 0 : bad('Ativo inválido'));
  return { name, search_key: searchKey(name), phone_e164: phone.e164, phone_display: phone.display, email, birthdate, notes, active };
}

const phoneOwner = (db, e164, exceptId = '') => e164
  ? db.prepare('SELECT id,name FROM client WHERE phone_e164=? AND active=1 AND id<>? LIMIT 1').get(e164, exceptId) : null;

export function searchClients(db, { q = '', limit = 30, offset = 0, includeInactive = false } = {}) {
  const where = [], args = [];
  if (!includeInactive) where.push('active=1');
  const digits = String(q).replace(/\D/g, '');
  const text = searchKey(q);
  if (digits.length >= 4 && digits.length >= text.replace(/[\s()+-]/g, '').length) {
    where.push('phone_e164 LIKE ?'); args.push(`%${digits}%`);
  } else if (text) {
    for (const word of text.split(' ').slice(0, 5)) { where.push("(' ' || search_key) LIKE ?"); args.push(`% ${word}%`); }
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM client ${w}`).get(...args).n;
  const items = db.prepare(`SELECT * FROM client ${w} ORDER BY active DESC, search_key LIMIT ? OFFSET ?`).all(...args, limit, offset).map(view);
  return { items, total };
}

export function getClient(db, id) { return view(db.prepare('SELECT * FROM client WHERE id=?').get(id) ?? missing('Cliente')); }

export function createClient(db, actor, body) {
  const f = clientFields(body ?? {});
  const dup = phoneOwner(db, f.phone_e164);
  if (dup && body.allowDuplicatePhone !== true) conflict(`Este celular já é de "${dup.name}". Confirme se é outra pessoa.`, 'PHONE_TAKEN');
  const id = randomUUID(), t = now();
  db.prepare('INSERT INTO client(id,name,search_key,phone_e164,phone_display,email,birthdate,notes,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, f.name, f.search_key, f.phone_e164, f.phone_display, f.email, f.birthdate, f.notes, f.active, t, t);
  audit(db, id, 'CLIENT_CREATED', { name: f.name, duplicatePhone: !!dup }, actor.id);
  return getClient(db, id);
}

export function updateClient(db, actor, id, body) {
  const cur = db.prepare('SELECT * FROM client WHERE id=?').get(id) ?? missing('Cliente');
  checkRevision(cur, body?.revision);
  const f = clientFields(body, cur);
  const dup = f.phone_e164 !== cur.phone_e164 ? phoneOwner(db, f.phone_e164, id) : null;
  if (dup && body.allowDuplicatePhone !== true) conflict(`Este celular já é de "${dup.name}". Confirme se é outra pessoa.`, 'PHONE_TAKEN');
  db.prepare('UPDATE client SET name=?,search_key=?,phone_e164=?,phone_display=?,email=?,birthdate=?,notes=?,active=?,revision=revision+1,updated_at=? WHERE id=?')
    .run(f.name, f.search_key, f.phone_e164, f.phone_display, f.email, f.birthdate, f.notes, f.active, now(), id);
  // Só os nomes dos campos vão para a auditoria; os valores pessoais ficam fora dela.
  const changed = ['name', 'phone_e164', 'email', 'birthdate', 'notes', 'active'].filter(k => f[k] !== cur[k]);
  audit(db, id, f.active !== cur.active ? (f.active ? 'CLIENT_ENABLED' : 'CLIENT_DISABLED') : 'CLIENT_UPDATED', { name: f.name, changed }, actor.id);
  return getClient(db, id);
}

/* ---------- Importação CSV ---------- */

/** CSV simples com aspas. Detecta ";" (Excel em português) ou ",". */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

const HEADERS = {
  name: ['nome', 'cliente', 'name'],
  phone: ['celular', 'telefone', 'fone', 'whatsapp', 'phone'],
  email: ['email', 'e-mail'],
  birthdate: ['nascimento', 'data de nascimento', 'aniversario', 'birthdate'],
  notes: ['observacoes', 'observacao', 'obs', 'notas', 'notes'],
};

export function importClients(db, actor, body) {
  const rows = parseCsv(body?.csv);
  if (rows.length < 2) bad('A planilha precisa de um cabeçalho e pelo menos uma linha', 'EMPTY_CSV');
  if (rows.length - 1 > MAX_IMPORT) bad(`No máximo ${MAX_IMPORT} clientes por importação`, 'CSV_TOO_LARGE');
  const head = rows[0].map(searchKey);
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, names]) => [k, head.findIndex(h => names.includes(h))]));
  if (col.name < 0) bad('Coluna "nome" não encontrada no cabeçalho', 'CSV_NO_NAME');
  const dryRun = body.dryRun !== false;
  const seenPhones = new Map();
  const result = [];
  const t = now();
  const ins = db.prepare('INSERT INTO client(id,name,search_key,phone_e164,phone_display,email,birthdate,notes,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?,?)');
  rows.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const pick = k => col[k] >= 0 ? (cells[col[k]] ?? '').trim() : undefined;
    try {
      const f = clientFields({ name: pick('name'), phone: pick('phone'), email: pick('email'), birthdate: pick('birthdate'), notes: pick('notes') });
      const dup = phoneOwner(db, f.phone_e164);
      if (dup) return result.push({ line, name: f.name, phone: f.phone_display, status: 'duplicate', message: `Celular já cadastrado para "${dup.name}"` });
      if (f.phone_e164 && seenPhones.has(f.phone_e164)) return result.push({ line, name: f.name, phone: f.phone_display, status: 'duplicate', message: `Celular repetido na linha ${seenPhones.get(f.phone_e164)}` });
      if (f.phone_e164) seenPhones.set(f.phone_e164, line);
      if (!dryRun) ins.run(randomUUID(), f.name, f.search_key, f.phone_e164, f.phone_display, f.email, f.birthdate, f.notes, t, t);
      result.push({ line, name: f.name, phone: f.phone_display ?? '', status: 'ok' });
    } catch (e) {
      if (!e.status) throw e;
      result.push({ line, name: pick('name') ?? '', phone: pick('phone') ?? '', status: 'error', message: e.message });
    }
  });
  const count = s => result.filter(r => r.status === s).length;
  const summary = { ok: count('ok'), duplicate: count('duplicate'), error: count('error') };
  if (!dryRun) audit(db, 'clients', 'CLIENTS_IMPORTED', { created: summary.ok, skipped: summary.duplicate + summary.error }, actor.id);
  return { dryRun, summary, rows: result };
}

/* ---------- Aniversariantes ---------- */

/**
 * days: próximos N dias a partir de hoje (0 = só hoje). month: 1 a 12 = o mês inteiro.
 * Cada um vem com o link do WhatsApp e a mensagem pronta das Configurações (nada é enviado sozinho).
 */
export function birthdays(db, { days, month } = {}) {
  const st = db.prepare("SELECT display_name, birthday_message FROM shop_settings WHERE id='local'").get();
  const today = localDay(clockNow());
  const rows = db.prepare('SELECT id, name, phone_display, phone_e164, birthdate FROM client WHERE active=1 AND birthdate IS NOT NULL').all();
  let list;
  if (month !== undefined) {
    if (!Number.isInteger(month) || month < 1 || month > 12) bad('Mês inválido');
    list = birthdaysOfMonth(rows, month, Number(today.slice(0, 4)));
  } else {
    if (!Number.isInteger(days) || days < 0 || days > 60) bad('Período inválido');
    list = upcomingBirthdays(rows, today, days);
  }
  const visits = db.prepare("SELECT MAX(closed_at) AS last FROM comanda WHERE client_id=? AND status='closed'");
  return {
    today, message: st.birthday_message,
    items: list.map(c => {
      const text = fillMessage(st.birthday_message, { name: c.name, shop: st.display_name });
      return { id: c.id, name: c.name, phone: c.phone_display ?? '', birthdate: c.birthdate, date: c.date, inDays: c.inDays ?? null, isToday: c.date === today,
        age: c.age, lastVisitAt: visits.get(c.id).last, whatsapp: whatsappLink(c.phone_e164, text) };
    }),
  };
}
