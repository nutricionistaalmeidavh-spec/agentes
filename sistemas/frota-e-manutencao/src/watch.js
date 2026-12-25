import { createQueries } from '../shared/query.mjs';
import { alarmText } from './hardware.js';

export function signalState(link, device, last, now = Date.now()) {
  const age = now - Date.parse(last?.fixTime);
  const contact = Date.parse(device?.lastUpdate);
  const connected = !!(link.active && device?.status === 'online' && !device.disabled);
  const parked =
    connected &&
    last?.ignition === false &&
    last.motion === false &&
    last.speedKmh < 3 &&
    contact <= now &&
    now - contact < 180000;
  const live = connected && age >= 0 && age <= 180000;
  const known = Date.parse(link.lastContact);
  const since = Math.max(Date.parse(link.guardedAt), contact <= now ? contact : 0, known <= now ? known : 0);
  const lost =
    link.active &&
    link.guardedAt &&
    now - since >= (link.timeoutMinutes ?? 3) * 60000 &&
    !(live && !Number.isFinite(contact));
  return {
    live: live && !lost,
    parked: parked && !lost,
    lossAt: lost ? new Date(since + (link.timeoutMinutes ?? 3) * 60000).toISOString() : null,
  };
}

export async function eventBatches(ids, range, fetchBatch) {
  const result = [];
  for (let start = 0; start < ids.length; start += 80) {
    result.push(...(await fetchBatch(ids.slice(start, start + 80), range)));
  }
  return result;
}

export function alertSeverity(alert) {
  const text = String(alert?.alert ?? '');
  if (
    /SOS|Acidente|Interferência|Alimentação interrompida|Desligamento|violação|reboque|Perda de sinal sob vigilância/i.test(
      text,
    )
  )
    return 'critical';
  if (/Movimento|Ignição|Bateria baixa|Protocolo divergente|Perda de conexão|Vibração/i.test(text)) return 'warning';
  return 'info';
}
const decorate = (item) => ({ ...item, severity: alertSeverity(item) });
const labels = {
  geofenceEnter: 'Entrada em cerca',
  geofenceExit: 'Saída de cerca',
  deviceOffline: 'Perda de conexão',
  ignitionOn: 'Ignição ligada',
  deviceMoving: 'Movimento',
};
export function createWatch(persistence, api) {
  const queries = createQueries(persistence);
  const contacts = 'tracking.contacts';
  /**
   * Guarda o último contato dos veículos vigiados, para detectar perda de sinal mesmo após reinício.
   * Uma leitura e uma transação por ciclo, sem histórico: antes era uma de cada por rastreador.
   */
  async function remember(links, deviceOf) {
    const guarded = links.filter((link) => link.active && link.guardedAt);
    if (!guarded.length) return new Map();
    const known = new Map(
      (await queries.select(contacts, { fields: ['$id', 'at'] })).map((contact) => [contact.$id, contact.at]),
    );
    const now = Date.now(),
      changed = [];
    for (const link of guarded) {
      const id = String(link.deviceId),
        last = deviceOf(link.deviceId)?.lastUpdate,
        previous = known.get(id);
      if (Date.parse(last) <= now && (!previous || Date.parse(last) > Date.parse(previous) + 15000)) {
        changed.push({ id, payload: { at: last } });
        known.set(id, last);
      }
    }
    await queries.putMany(contacts, changed);
    return new Map(guarded.map((link) => [link.deviceId, { ...link, lastContact: known.get(String(link.deviceId)) }]));
  }
  const collection = 'tracking.alerts',
    cursor = 'tracking.checkpoints';
  async function record(item) {
    if (await persistence.getRecord(collection, item.id)) return;
    await persistence.putRecord(collection, item.id, item, { expectedVersion: 0 });
  }
  async function sync(rows, online) {
    const active = rows.map((r) => r.payload).filter((r) => r.active);
    for (const p of active) {
      if (p.alert)
        await record({
          id: 'position-' + p.deviceId + '-' + (p.lossAt ?? p.position.id),
          assetId: p.assetId,
          at: p.lossAt ?? p.position.fixTime,
          alert: p.alert,
          deviceId: p.deviceId,
          positionId: p.lossAt ? null : p.position.id,
        });
    }
    if (!online || !active.length || !api.watchEvents) return;
    const devices = new Map(active.map((p) => [p.deviceId, p]));
    const previous = await persistence.getRecord(cursor, 'events');
    const now = Date.now();
    let start = Date.parse(previous?.payload.to) || Math.min(...active.map((p) => Date.parse(p.linkedAt) || now));
    if (start > now) start = now - 60000;
    // Replay overlap on restart and retry the complete window after partial failure.
    for (let i = 0; i < 8 && start < now; i++) {
      const end = Math.min(start + 86400000, now);
      const range = { from: new Date(start - 60000).toISOString(), to: new Date(end).toISOString() };
      const events = await eventBatches([...devices.keys()], range, api.watchEvents);
      for (const e of events) {
        const p = devices.get(e.deviceId);
        if (
          !p ||
          !e.id ||
          typeof e.type !== 'string' ||
          !Number.isFinite(Date.parse(e.eventTime)) ||
          Date.parse(e.eventTime) < Date.parse(p.linkedAt)
        )
          continue;
        const alarm = e.type === 'alarm';
        if (
          !alarm &&
          !e.type.startsWith('geofence') &&
          !(p.guardedAt && Date.parse(e.eventTime) >= Date.parse(p.guardedAt))
        )
          continue;
        const alert = alarm ? alarmText(e.attributes?.alarm) || 'Alarme GPS' : labels[e.type];
        if (!alert) continue;
        await record({
          id: 'event-' + e.deviceId + '-' + e.id,
          deviceId: e.deviceId,
          positionId: e.positionId,
          assetId: p.assetId,
          alert,
          type: e.type,
          geofenceId: e.geofenceId,
          eventId: e.id,
          at: new Date(e.eventTime).toISOString(),
        });
      }
      const current = await persistence.getRecord(cursor, 'events');
      if (!current || end - Date.parse(current.payload.to) >= 60000)
        await persistence.putRecord(cursor, 'events', { to: range.to }, { expectedVersion: current?.version ?? 0 });
      start = end;
    }
  }
  let recent = [];
  async function list() {
    // A tela mostra os 100 mais recentes; a folga absorve pares posição/evento que viram um só alerta.
    const [latest, window] = await Promise.all([
      queries.select(collection, { orderBy: 'at', desc: true, limit: 400 }),
      queries.select(collection, { where: [['at', 'gte', new Date(Date.now() - 900000).toISOString()]] }),
    ]);
    recent = window
      .map((r) => r.payload)
      .filter((x) => x.type?.startsWith('geofence'))
      .map((x) => ({ id: x.eventId, assetId: x.assetId, geofenceId: x.geofenceId, eventTime: x.at, type: x.type }))
      .sort((a, b) => b.eventTime.localeCompare(a.eventTime));
    const items = latest.map((r) => r.payload);
    const seen = new Set(
      items
        .filter((x) => x.positionId && x.id.startsWith('event-'))
        .map((x) => x.deviceId + '-' + x.positionId + '-' + x.alert),
    );
    return items
      .filter((x) => !x.id.startsWith('position-') || !seen.has(x.deviceId + '-' + x.positionId + '-' + x.alert))
      .slice(0, 100)
      .map(decorate);
  }
  async function search({ from, to, assetId, severity, text = '', offset = 0, limit = 50 } = {}) {
    const a = Date.parse(from),
      b = Date.parse(to);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a || b - a > 31 * 86400000)
      throw Error('Informe um período de até 31 dias.');
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw Error('Paginação inválida.');
    if (severity && !['critical', 'warning', 'info'].includes(severity)) throw Error('Severidade inválida.');
    const where = [
      ['at', 'gte', new Date(a).toISOString()],
      ['at', 'lte', new Date(b).toISOString()],
    ];
    if (assetId) where.push(['assetId', 'eq', String(assetId)]);
    const candidates = await queries.select(collection, { where, orderBy: 'at', desc: true, limit: 5001 });
    const q = String(text).trim().toLocaleLowerCase('pt-BR').slice(0, 120);
    const matched = candidates
      .slice(0, 5000)
      .map((r) => decorate(r.payload))
      .filter(
        (x) =>
          (!severity || x.severity === severity) &&
          (!q ||
            [x.alert, x.assetId, x.ack?.by].some((v) =>
              String(v ?? '')
                .toLocaleLowerCase('pt-BR')
                .includes(q),
            )),
      );
    return { rows: matched.slice(offset, offset + limit), total: matched.length, truncated: candidates.length > 5000 };
  }
  return { sync, list, search, remember, fences: () => recent };
}
