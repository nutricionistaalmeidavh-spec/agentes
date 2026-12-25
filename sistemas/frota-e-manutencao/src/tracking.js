import { telemetryMetrics } from './telemetry-metrics.js';
import { writeLocks } from './write-locks.js';
import { createWatch, signalState, eventBatches } from './watch.js';
import { hardwareProfile, telemetry, warning, fingerprint, starterProfile, assertParked } from './hardware.js';
import { trackingSummary } from './dashboard.js';
import { createEntityRepository } from '../shared/core.mjs';
const need = (x, msg) => {
  if (!x) throw Error(msg);
  return x;
};
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const date = (x) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? new Date(x).toISOString() : null);
export function positionView(p) {
  if (
    !p ||
    p.valid !== true ||
    !finite(p.latitude) ||
    !finite(p.longitude) ||
    Math.abs(p.latitude) > 90 ||
    Math.abs(p.longitude) > 180
  )
    return null;
  const fixTime = date(p.fixTime);
  if (!fixTime) return null;
  const serverTime = date(p.serverTime);
  return {
    ...telemetry(p),
    id: p.id,
    deviceId: p.deviceId,
    latitude: p.latitude,
    longitude: p.longitude,
    course: finite(p.course) && p.course >= 0 && p.course <= 360 ? p.course % 360 : null,
    fixTime,
    serverTime,
    speedKmh: Math.round(Math.max(0, finite(p.speed) ? p.speed : 0) * 185.2) / 100,
    battery: finite(p.attributes?.batteryLevel) ? Math.max(0, Math.min(100, p.attributes.batteryLevel)) : null,
    delayed: !!serverTime && Date.parse(serverTime) - Date.parse(fixTime) > 30000,
    address: typeof p.address === 'string' && p.address.trim() ? p.address.trim().slice(0, 240) : null,
  };
}
// Fresh device IDs have no previous link history; a first buffered report may have an older fix.
// Rotated IDs must never display a fix belonging to an earlier association.
export function positionForLink(position, link) {
  if (!position || position.deviceId !== link.deviceId) return null;
  const reused = (link.periods ?? []).some((period) => period.deviceId === link.deviceId);
  if (reused && position.fixTime < link.linkedAt) return null;
  if (position.serverTime && position.serverTime < link.linkedAt) return null;
  if (link.revokedAt && (position.fixTime > link.revokedAt || position.serverTime > link.revokedAt)) return null;
  return position;
}
const R = 6371000,
  rad = (x) => (x * Math.PI) / 180;
export function distanceMeters(a, b) {
  const dLat = rad(b.latitude - a.latitude),
    dLon = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/* Nome legível da posição: endereço do Traccar quando o geocodificador está ativo; senão a cerca cadastrada mais próxima que contém o ponto. */
export function placeOf(position, areas = []) {
  if (!position) return null;
  if (position.address) return position.address;
  let best = null;
  for (const a of areas) {
    const f = a?.payload ?? a;
    if (!finite(f?.latitude) || !finite(f?.longitude) || !finite(f?.radius)) continue;
    // Diferença de latitude já maior que o raio: fora da cerca, sem trigonometria.
    if (Math.abs(position.latitude - f.latitude) * 111000 > f.radius) continue;
    const d = distanceMeters(position, f);
    if (d <= f.radius && (!best || d < best.d)) best = { d, name: f.name };
  }
  return best ? String(best.name) : null;
}
export function trackingRange({ from, to } = {}) {
  const a = date(from),
    b = date(to);
  if (!a || !b || b <= a) throw Error('Informe o período inicial e final.');
  if (Date.parse(b) - Date.parse(a) > 31 * 86400000) throw Error('Consulte até 31 dias por vez.');
  return { from: a, to: b };
}
const identifier = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
const unavailable = { status: async () => ({ configured: false, online: false, publicUrl: '' }) };
const csvCell = (x) => '"' + String(x ?? '').replaceAll('"', '""') + '"';
const exportCsv = (header, rows) => ({
  filename: 'rastreamento.csv',
  content: [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\n'),
});
export function createTrackingService({ persistence, fleet, security, api = unavailable }) {
  const logs = createEntityRepository(persistence, { collection: 'tracking.starter-log' });
  const links = createEntityRepository(persistence, { collection: 'tracking.links', idOf: (x) => x.assetId });
  const fences = createEntityRepository(persistence, { collection: 'tracking.geofences' });
  const associations = createEntityRepository(persistence, { collection: 'tracking.service-links' });
  const queues = writeLocks();
  const serial = (i, fn) => queues(['vehicle:' + i.assetId], fn);
  const requireApi = async () => {
    const s = await api.status();
    if (!s.online) throw Error('Configure e inicie o Traccar antes de continuar.');
    return s;
  };
  const linkFor = async (id) => need(await links.get(String(id ?? '')), 'Dispositivo não vinculado.');

  const watch = createWatch(persistence, api);
  let loading;
  /** `{ summary: true }` devolve só a contagem usada no painel, sem posições nem vínculos. */
  async function load(context = {}) {
    const result = await current();
    return context?.summary ? { summary: trackingSummary(result) } : result;
  }
  function current() {
    if (!loading)
      loading = read().finally(() => {
        loading = null;
      });
    return loading;
  }
  async function read() {
    let [status, records, vehicles, areas, os] = await Promise.all([
      api.status({ includeDevices: true }),
      links.list(),
      fleet.vehicles.plates(),
      fences.list(),
      associations.list(),
    ]);
    const cached = status.devices;
    if (cached) {
      status = { ...status };
      delete status.devices;
    }
    let devices = [],
      positions = [],
      error = '';
    if (status.online) {
      try {
        [devices, positions] = await Promise.all([cached ?? api.devices(), api.positions()]);
      } catch (e) {
        error = e.message;
      }
    }
    let recentEvents = [];
    if (status.online && !error && api.recentEvents && !api.watchEvents) {
      const ids = records.filter((r) => r.payload.active).map((r) => r.payload.deviceId);
      if (ids.length)
        try {
          const to = new Date(),
            from = new Date(to.getTime() - 15 * 60000);
          const list = await eventBatches(ids, { from: from.toISOString(), to: to.toISOString() }, api.recentEvents);
          const assets = new Map(records.map((r) => [r.payload.deviceId, r.payload.assetId]));
          recentEvents = list
            .filter((e) => assets.has(e.deviceId) && ['geofenceEnter', 'geofenceExit'].includes(e.type))
            .map((e) => ({
              id: e.id,
              type: e.type,
              eventTime: date(e.eventTime),
              geofenceId: e.geofenceId,
              assetId: assets.get(e.deviceId),
            }))
            .sort((a, b) => String(b.eventTime).localeCompare(String(a.eventTime)))
            .slice(0, 50);
        } catch {}
    }
    const byAsset = new Map(vehicles.map((v) => [v.assetId, v]));
    const byDevice = new Map(devices.map((d) => [d.id, d]));
    const pos = new Map(
      positions
        .map(positionView)
        .filter(Boolean)
        .sort((a, b) => a.fixTime.localeCompare(b.fixTime))
        .map((p) => [p.deviceId, p]),
    );
    const byContact = await watch.remember(
      records.map((r) => r.payload),
      (deviceId) => byDevice.get(deviceId),
    );
    const everLinked = new Set(records.map((r) => r.payload.assetId));
    const result = {
      status,
      rows: records.map((r) => {
        const p = r.payload,
          d = byDevice.get(p.deviceId),
          v = byAsset.get(p.assetId),
          last = positionForLink(pos.get(p.deviceId), p);
        const { live, parked, lossAt } = signalState(
          byContact.get(p.deviceId) ?? p,
          status.online && !error ? d : null,
          last,
        );
        const alert = lossAt ? 'Perda de sinal sob vigilância' : warning(p, last, live);
        return {
          id: r.id,
          version: r.version,
          payload: {
            alert,
            live,
            lossAt,
            linkedAt: p.linkedAt,
            timeoutMinutes: p.timeoutMinutes,
            hardware: p.hardware,
            guardedAt: p.guardedAt,
            assetId: p.assetId,
            deviceId: p.deviceId,
            active: p.active,
            plate: v?.plate ?? p.assetId,
            position: last,
            place: placeOf(last, areas),
            state: !p.active
              ? 'revoked'
              : !status.online || error
                ? 'unavailable'
                : !d
                  ? 'missing'
                  : parked
                    ? 'stopped'
                    : !live
                      ? 'offline'
                      : last.speedKmh >= 3
                        ? 'moving'
                        : 'stopped',
            lastUpdate: date(d?.lastUpdate),
          },
        };
      }),
      vehicles: vehicles
        .filter((v) => !v.archivedAt || everLinked.has(v.assetId))
        .map((v) => ({ assetId: v.assetId, plate: v.plate, archived: !!v.archivedAt })),
      geofences: areas.map((r) => r.payload),
      associations: os.map((r) => r.payload),
      recentEvents,
      error,
    };
    try {
      await watch.sync(result.rows, status.online && !error);
    } catch {
      result.error = 'Falha ao atualizar alertas. Nova tentativa automática.';
    }
    result.alertHistory = await watch.list();
    if (api.watchEvents) result.recentEvents = await watch.fences();
    return result;
  }
  async function history(input) {
    await requireApi();
    const range = trackingRange(input),
      link = (await linkFor(input.assetId)).payload;
    const result = { range, points: [], trips: [], stops: [], events: [], truncated: false };
    for (const period of [...(link.periods ?? []), link]) {
      const from = period.linkedAt > range.from ? period.linkedAt : range.from;
      const to = period.revokedAt && period.revokedAt < range.to ? period.revokedAt : range.to;
      if (from >= to) continue;
      const part = await segment(period.deviceId, { from, to });
      for (const key of ['points', 'trips', 'stops', 'events']) result[key].push(...part[key]);
      result.truncated ||= part.truncated;
    }
    result.points.sort((a, b) => a.fixTime.localeCompare(b.fixTime));
    result.truncated ||= result.points.length > 10000;
    if (result.truncated) result.points = result.points.slice(0, 10000);
    result.telemetry = telemetryMetrics(result.points);
    return result;
  }
  async function segment(deviceId, range) {
    const [raw, trips, stops, events] = await Promise.all([
      api.history(deviceId, range),
      api.trips(deviceId, range),
      api.stops(deviceId, range),
      api.events(deviceId, range),
    ]);
    const points = raw
      .filter((x) => x.deviceId === deviceId)
      .map(positionView)
      .filter(Boolean)
      .sort((a, b) => a.fixTime.localeCompare(b.fixTime));
    const unique = [...new Map(points.map((p) => [p.id, p])).values()];
    const safeReport = (r) => ({
      startTime: date(r.startTime),
      endTime: date(r.endTime),
      durationMs: finite(r.duration) ? r.duration : 0,
      distanceKm: finite(r.distance) ? r.distance / 1000 : 0,
      averageSpeedKmh: finite(r.averageSpeed) ? r.averageSpeed * 1.852 : null,
      latitude: finite(r.latitude) ? r.latitude : null,
      longitude: finite(r.longitude) ? r.longitude : null,
      address: typeof r.address === 'string' ? r.address.slice(0, 240) : null,
      startAddress: typeof r.startAddress === 'string' ? r.startAddress.slice(0, 240) : null,
      endAddress: typeof r.endAddress === 'string' ? r.endAddress.slice(0, 240) : null,
    });
    return {
      range,
      points: unique,
      trips: trips.filter((r) => r.deviceId === deviceId).map(safeReport),
      stops: stops.filter((r) => r.deviceId === deviceId).map(safeReport),
      events: events
        .filter((r) => r.deviceId === deviceId && ['geofenceEnter', 'geofenceExit'].includes(r.type))
        .map((r) => ({ id: r.id, type: r.type, eventTime: date(r.eventTime), geofenceId: r.geofenceId })),
      truncated: raw.length >= 10000,
    };
  }
  const actions = {
    searchAlerts: (i) => watch.search(i),
    telemetryReport: async (i) => {
      const r = await history(i);
      if (r.truncated) throw Error('Reduza o período para emitir o relatório completo.');
      return {
        ...exportCsv(
          [
            'veículo',
            'início',
            'fim',
            'condução (min)',
            'marcha lenta (min)',
            'estacionado (min)',
            'indeterminado (min)',
          ],
          [
            [
              i.assetId,
              r.range.from,
              r.range.to,
              ...['movingMs', 'idleMs', 'parkedMs', 'unknownMs'].map((k) => Math.round(r.telemetry[k] / 6000) / 10),
            ],
          ],
        ),
        filename: 'telemetria.csv',
      };
    },
    acknowledge: async (i, { actor } = {}) => {
      if (!actor?.roles?.includes('admin')) throw Error('Somente administrador.');
      const row = await persistence.getRecord('tracking.alerts', String(i.id));
      if (!row) throw Error('Alerta inexistente.');
      if (row.payload.ack) return row.payload.ack;
      const ack = { at: new Date().toISOString(), by: actor.username };
      await persistence.putRecord('tracking.alerts', row.id, { ...row.payload, ack }, { expectedVersion: row.version });
      return ack;
    },
    guard: (i) =>
      serial(i, async () => {
        const r = await linkFor(i.assetId);
        if (!r.payload.active || typeof i.enabled !== 'boolean' || r.payload.deviceId !== i.deviceId)
          throw Error('Atualize o vínculo.');
        const timeoutMinutes = Number(i.timeoutMinutes ?? 3);
        if (!Number.isInteger(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 120)
          throw Error('Informe de 1 a 120 minutos.');
        await links.save(
          { ...r.payload, timeoutMinutes, guardedAt: i.enabled ? new Date().toISOString() : null },
          { expectedVersion: r.version },
        );
        return { enabled: i.enabled };
      }),
    manualRelease: (i, { actor } = {}) =>
      serial(i, async () => {
        if (!actor?.roles?.includes('admin') || !security) throw Error('Administrador necessário.');
        await security.confirmPassword(actor, i.password);
        const link = (await linkFor(i.assetId)).payload;
        const vehicle = (await fleet.vehicles.get(i.assetId))?.payload;
        if (
          !starterProfile(link) ||
          link.deviceId !== i.deviceId ||
          !vehicle?.plate ||
          vehicle.plate !== i.plate ||
          !i.technician?.trim() ||
          !i.reason?.trim()
        )
          throw Error('Confira vínculo, placa e laudo.');
        const entry = {
          id: crypto.randomUUID(),
          action: 'release',
          at: new Date().toISOString(),
          actor: actor.username,
          actorId: actor.id,
          deviceId: link.deviceId,
          assetId: link.assetId,
          identity: link.identity,
          technician: i.technician.trim().slice(0, 120),
          reason: i.reason.trim().slice(0, 500),
          result: 'Liberação presencial registrada',
        };
        await logs.save(entry, { expectedVersion: 0 });
        return { id: entry.id };
      }),
    starterLog: async (i, { actor } = {}) => {
      if (!actor?.roles?.includes('admin')) throw Error('Somente administrador.');
      return (await logs.list())
        .map((x) => x.payload)
        .filter((x) => x.assetId === i.assetId)
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, 20);
    },
    starter: (i, { actor } = {}) =>
      serial(i, async () => {
        const assetId = String(i.assetId ?? '');
        const action = ['inhibit', 'release'].includes(i.mode) ? i.mode : 'invalid';
        const audit = {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          assetId,
          action,
          actor: actor?.username,
          actorId: actor?.id,
          deviceId: Number.isSafeInteger(i.deviceId) ? i.deviceId : null,
        };
        const pending = await logs.save({ ...audit, result: 'Pendente de verificação' }, { expectedVersion: 0 });
        let result = 'Recusado',
          sent = false;
        try {
          if (
            !actor?.roles?.includes('admin') ||
            !security ||
            action === 'invalid' ||
            typeof i.password !== 'string' ||
            !i.password
          )
            throw Error('Operação administrativa inválida.');
          try {
            await security.confirmPassword(actor, i.password);
          } catch {
            throw Error('Confirmação de senha recusada. Verifique as credenciais ou aguarde cinco minutos.');
          }
          const link = (await linkFor(assetId)).payload;
          const v = (await fleet.vehicles.get(assetId))?.payload;
          if (
            !v ||
            v.archivedAt ||
            !v.plate ||
            i.plate !== v.plate ||
            i.deviceId !== link.deviceId ||
            !starterProfile(link) ||
            !api.prepareStarter ||
            !api.sendStarter
          )
            throw Error('Confira a placa e o vínculo FMB920 no desktop.');
          const previous = (await logs.list()).some(
            (x) =>
              x.id !== pending.id &&
              x.payload.deviceId === link.deviceId &&
              x.payload.result !== 'Recusado' &&
              Date.now() - Date.parse(x.payload.at) < 30000,
          );
          if (previous) throw Error('Aguarde 30 segundos e confira o veículo antes de repetir.');
          const verify = async () => {
            const [devices, positions] = await Promise.all([api.devices(), api.positions()]);
            const d = devices.find((x) => x.id === link.deviceId);
            await assertParked(
              link,
              d,
              positions.find((x) => x.deviceId === link.deviceId && x.id === d?.positionId),
            );
          };
          await verify();
          const ticket = await api.prepareStarter({ deviceId: link.deviceId, identity: link.identity, mode: action });
          await verify();
          sent = true;
          const reply = await api.sendStarter(ticket);
          result = reply?.result ?? 'Enviado · confirmação física pendente';
          return { result };
        } catch (e) {
          if (sent) result = 'Resultado incerto · verifique o veículo';
          throw sent ? Error(result) : e;
        } finally {
          await logs.save(
            { ...audit, result, finishedAt: new Date().toISOString() },
            { expectedVersion: pending.version },
          );
        }
      }),

    link: (i) =>
      serial(i, async () => {
        const s = await requireApi(),
          assetId = String(i.assetId ?? '');
        const vehicle = need(await fleet.vehicles.get(assetId), 'Veículo não encontrado.').payload,
          old = await links.get(assetId);
        if (vehicle.archivedAt) throw Error('Veículo arquivado não pode receber um novo rastreador.');
        if (old?.payload.active) throw Error('Veículo já vinculado.');
        const hardware = i.hardware ? hardwareProfile(i.hardware) : null;
        const secret = hardware ? i.hardware.imei : identifier(),
          name = vehicle.plate + ' · ' + assetId;
        if (hardware && (await api.devices()).some((d) => d.uniqueId === secret))
          throw Error('IMEI já registrado no Traccar.');
        const identity = hardware ? await fingerprint(secret) : undefined;
        if (identity && (await links.list()).some((r) => r.payload.active && r.payload.identity === identity))
          throw Error('IMEI já vinculado a outro veículo. Revogue o vínculo anterior primeiro.');
        const remote =
          old && !hardware && !old.payload.hardware
            ? await api.updateDevice(old.payload.deviceId, { uniqueId: secret, disabled: false, name })
            : await api.createDevice({
                name,
                uniqueId: secret,
                disabled: false,
                ...(hardware ? { model: hardware.model } : {}),
              });
        const periods = old
          ? [
              ...(old.payload.periods ?? []),
              { deviceId: old.payload.deviceId, linkedAt: old.payload.linkedAt, revokedAt: old.payload.revokedAt },
            ]
          : [];
        try {
          await links.save(
            {
              assetId,
              periods,
              hardware,
              identity,
              deviceId: remote.id,
              active: true,
              linkedAt: new Date().toISOString(),
            },
            { expectedVersion: old?.version ?? 0 },
          );
        } catch (e) {
          await api.updateDevice(remote.id, { disabled: true, uniqueId: identifier() }).catch(() => {});
          throw e;
        }
        if (hardware) return { assetId, deviceId: remote.id, hardware };
        return { assetId, identifier: secret, serverUrl: s.publicUrl || '', deviceId: remote.id };
      }),
    revoke: (i) =>
      serial(i, async () => {
        await requireApi();
        const r = await linkFor(i.assetId);
        if (!r.payload.active) return { revoked: true };
        if (starterProfile(r.payload)) {
          const entry = (await logs.list())
            .map((x) => x.payload)
            .filter((x) => x.deviceId === r.payload.deviceId && x.result !== 'Recusado')
            .sort((a, b) => b.at.localeCompare(a.at))[0];
          if (
            entry &&
            (entry.action !== 'release' ||
              !['Liberação presencial registrada', 'Saída confirmada'].includes(entry.result))
          )
            throw Error('Libere a partida e verifique o veículo antes de revogar.');
        }
        await api.updateDevice(r.payload.deviceId, { uniqueId: identifier(), disabled: true });
        await links.save(
          { ...r.payload, active: false, revokedAt: new Date().toISOString() },
          { expectedVersion: r.version },
        );
        return { revoked: true };
      }),
    history,
    export: async (i) => {
      const r = await history(i);
      if (r.truncated) throw Error('Período contém mais de 10 mil posições. Reduza o intervalo.');
      return exportCsv(
        ['data GPS', 'latitude', 'longitude', 'km/h', 'bateria', 'recebimento'],
        r.points.map((p) => [p.fixTime, p.latitude, p.longitude, p.speedKmh, p.battery, p.serverTime]),
      );
    },
    geofence: (i) =>
      serial(i, async () => {
        await requireApi();
        const r = await linkFor(i.assetId);
        if (!r.payload.active) throw Error('Dispositivo revogado.');
        const name = String(i.name ?? '').trim(),
          lat = Number(i.latitude),
          lon = Number(i.longitude),
          radius = Number(i.radius);
        if (
          !name ||
          name.length > 120 ||
          i.latitude === '' ||
          i.longitude === '' ||
          !finite(lat) ||
          !finite(lon) ||
          Math.abs(lat) > 90 ||
          Math.abs(lon) > 180 ||
          !finite(radius) ||
          radius < 50 ||
          radius > 10000
        )
          throw Error('Informe nome, coordenadas e raio entre 50 e 10.000 metros.');
        const remote = await api.createGeofence({ name, area: 'CIRCLE (' + lat + ' ' + lon + ', ' + radius + ')' });
        try {
          await api.assignGeofence(r.payload.deviceId, remote.id);
          return await fences.save(
            {
              id: String(remote.id),
              geofenceId: remote.id,
              assetId: r.payload.assetId,
              name,
              latitude: lat,
              longitude: lon,
              radius,
            },
            { expectedVersion: 0 },
          );
        } catch (e) {
          await api.deleteGeofence(remote.id).catch(() => {});
          throw e;
        }
      }),
    associate: (i) =>
      serial(i, async () => {
        const r = await linkFor(i.assetId),
          order = need(
            await persistence.getRecord('commercial.service-orders', String(i.orderId ?? '')),
            'OS comercial não encontrada.',
          ).payload;
        if (order.assetId !== r.payload.assetId) throw Error('A OS pertence a outro veículo.');
        const prior = await associations.get(order.id);
        let geofenceId = null;
        if (i.geofenceId) {
          const f = need(await fences.get(String(i.geofenceId)), 'Cerca não encontrada.').payload;
          if (f.assetId !== order.assetId) throw Error('A cerca pertence a outro veículo.');
          geofenceId = f.geofenceId;
        }
        return associations.save(
          { id: order.id, assetId: order.assetId, deviceId: r.payload.deviceId, orderId: order.id, geofenceId },
          { expectedVersion: prior?.version ?? 0 },
        );
      }),
    orderHistory: async (i) => {
      const a = need(await associations.get(String(i.orderId ?? '')), 'Vincule a OS ao rastreamento.').payload;
      const order = need(
        await persistence.getRecord('commercial.service-orders', a.orderId),
        'OS não encontrada.',
      ).payload;
      if (order.assetId !== a.assetId) throw Error('Vínculo inválido.');
      const from = order.startedAt,
        to = order.completedAt ?? new Date().toISOString();
      if (!from) throw Error('Inicie a OS para consultar o trajeto.');
      const r = await history({ assetId: a.assetId, from, to });
      const events = a.geofenceId ? r.events.filter((e) => e.geofenceId === a.geofenceId) : [];
      return {
        ...r,
        order: {
          id: order.id,
          arrival: events.find((e) => e.type === 'geofenceEnter')?.eventTime ?? null,
          departure: [...events].reverse().find((e) => e.type === 'geofenceExit')?.eventTime ?? null,
          estimatedDistanceKm: r.trips.reduce((n, t) => n + t.distanceKm, 0),
        },
      };
    },
  };
  return Object.freeze({ screens: { tracking: { kind: 'workspace', load, actions } } });
}
