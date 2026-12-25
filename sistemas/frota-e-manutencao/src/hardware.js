// Ports from Traccar's device catalog. Activation is a separate desktop action.
export const ports = Object.freeze({ gt06: 5023, teltonika: 5027 });
export function hardwareProfile({ imei, manufacturer, model, protocol }) {
  if (
    typeof imei !== 'string' ||
    !/^\d{15}$/.test(imei) ||
    /^0+$/.test(imei) ||
    [...imei].reduce((s, x, i) => {
      const n = Number(x) * (1 + (i % 2));
      return s + (n % 10) + Math.floor(n / 10);
    }, 0) % 10
  )
    throw Error('IMEI inválido. Confira os 15 dígitos e o verificador.');
  if (!Object.hasOwn(ports, protocol) || typeof protocol !== 'string') throw Error('Protocolo desconhecido.');
  const clean = (x) => {
    if (typeof x !== 'string' || !x.trim() || x.length > 60 || /[\x00-\x1f]/.test(x))
      throw Error('Confira fabricante e modelo.');
    return x.trim();
  };
  return { manufacturer: clean(manufacturer), model: clean(model), protocol, ending: imei.slice(-4) };
}
export function telemetry(p) {
  const a = p.attributes ?? {};
  return {
    protocol: typeof p.protocol === 'string' ? p.protocol : null,
    ignition: typeof a.ignition === 'boolean' ? a.ignition : null,
    motion: typeof a.motion === 'boolean' ? a.motion : null,
    voltage: Number.isFinite(a.power) ? a.power : null,
    batteryVolts: Number.isFinite(a.battery) ? a.battery : null,
    alarm: typeof a.alarm === 'string' ? a.alarm.trim().slice(0, 512) || null : null,
  };
}
export const alarmText = (value) =>
  [
    ...new Set(
      String(value ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ]
    .map((x) => (Object.hasOwn(alarms, x) ? alarms[x] : 'Alarme do rastreador (' + x + ')'))
    .join(' · ');
const alarms = {
  jamming: 'Interferência de sinal',
  powerOff: 'Desligamento',
  accident: 'Acidente',
  lowBattery: 'Bateria baixa',
  sos: 'SOS',
  tow: 'Possível reboque',
  powerCut: 'Alimentação interrompida',
  vibration: 'Vibração',
  tampering: 'Possível violação',
  movement: 'Movimento',
};
export function warning(link, pos, live) {
  if (!live || !pos) return null;
  if (link.hardware && pos.protocol !== link.hardware.protocol) return 'Protocolo divergente';
  if (pos.alarm) return alarmText(pos.alarm);
  if (link.guardedAt && pos.fixTime >= link.guardedAt) {
    if (pos.speedKmh >= 3 || pos.motion === true) return 'Movimento com vigilância ativa';
    if (pos.ignition === true) return 'Ignição com vigilância ativa';
  }
  if (pos.ignition === false && pos.speedKmh >= 5) return 'Possível reboque';
  return null;
}
export async function fingerprint(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('');
}
export function starterProfile(link) {
  return (
    link.active &&
    link.hardware?.protocol === 'teltonika' &&
    /^teltonika(?: telematics)?$/i.test(link.hardware.manufacturer) &&
    /^FMB920$/i.test(link.hardware.model)
  );
}
export async function assertParked(link, device, raw) {
  const recent = (t) => Date.now() - Date.parse(t) >= 0 && Date.now() - Date.parse(t) <= 30000;
  if (
    !starterProfile(link) ||
    device?.id !== link.deviceId ||
    device.disabled ||
    device.status !== 'online' ||
    !recent(device.lastUpdate) ||
    device.positionId !== raw?.id ||
    !raw?.id ||
    !Number.isFinite(raw.latitude) ||
    Math.abs(raw.latitude) > 90 ||
    !Number.isFinite(raw.longitude) ||
    Math.abs(raw.longitude) > 180 ||
    raw.deviceId !== device.id ||
    raw.protocol !== 'teltonika' ||
    raw.valid !== true ||
    !recent(raw.fixTime) ||
    !recent(raw.serverTime) ||
    raw.speed !== 0 ||
    raw.attributes?.ignition !== false ||
    raw.attributes?.motion !== false ||
    (await fingerprint(device.uniqueId)) !== link.identity
  )
    throw Error('Exige vínculo confirmado, GPS válido, parado, sem movimento e ignição desligada nos últimos 30 s.');
}
