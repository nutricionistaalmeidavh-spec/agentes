// Independent writes share no promise. Cross-collection operations take a barrier.
export function writeLocks() {
  const tails = new Map();
  let barrier = Promise.resolve();
  return function run(keys, fn) {
    const all = !keys.length;
    const wait = all ? [...tails.values()] : keys.map((k) => tails.get(k));
    const next = Promise.all([barrier, ...wait]).then(fn);
    const settled = next.catch(() => {});
    if (all) barrier = settled;
    else
      for (const k of keys) {
        tails.set(k, settled);
        settled.then(() => {
          if (tails.get(k) === settled) tails.delete(k);
        });
      }
    return next;
  };
}
export function writeKeys(screen, action, input = {}) {
  if (['fleet-import', 'settings', 'fleet-administration'].includes(screen)) return [];
  if (screen === 'tracking')
    return [...(['link', 'revoke'].includes(action) ? ['tracking-identity'] : []), 'vehicle:' + input.assetId];
  if (
    [
      'fleet',
      'readings',
      'fuelings',
      'tires',
      'work-orders',
      'service-orders',
      'freights',
      'driver-workspace',
      'inventory',
      'field',
      'checklists',
      'equipment',
    ].includes(screen)
  ) {
    // Uniqueness, allocations and availability span multiple tables.
    if (screen === 'fleet' || screen === 'readings') return ['dispatch', 'vehicle:' + (input.assetId ?? input.id)];
    return ['dispatch'];
  }
  return [screen + ':' + (input.id ?? input.partyId ?? input.assetId ?? 'collection')];
}
