const iso = (v, l) => {
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new TypeError(`${l} must be a valid date.`);
  return new Date(t).toISOString();
};
export function fleetDocumentState(document, { on = new Date().toISOString() } = {}) {
  return Date.parse(document.expiresAt) < Date.parse(on)
    ? 'expired'
    : Date.parse(document.expiresAt) - Date.parse(on) <= 30 * 86400000
      ? 'expiring'
      : 'valid';
}
export function installFleetTire(tire, { assetId, position, odometer, installedAt = new Date().toISOString() } = {}) {
  if (!['stock', 'removed'].includes(tire.status)) throw new Error('Only stock or removed tire can be installed.');
  return Object.freeze({
    ...tire,
    assetId,
    position,
    status: 'installed',
    odometerAtInstall: odometer,
    installedAt: iso(installedAt, 'Installation date'),
  });
}
export function removeFleetTire(tire, { odometer, removedAt = new Date().toISOString(), reason = 'rotation' } = {}) {
  if (tire.status !== 'installed') throw new Error('Only installed tire can be removed.');
  if (odometer < tire.odometerAtInstall) throw new Error('Removal odometer cannot precede installation.');
  return Object.freeze({
    ...tire,
    status: 'removed',
    removedAt: iso(removedAt, 'Removal date'),
    odometerAtRemoval: odometer,
    removalReason: reason,
    distanceKm: odometer - tire.odometerAtInstall,
  });
}
