export async function meterFacts(p, assetId = null) {
  const select = async (c, field) =>
    assetId && p.select ? p.select(c, { where: [[field, 'eq', assetId]] }) : p.listRecords(c);
  const [fuel, freights, orders, plans] = await Promise.all([
    select('fleet.fuelings', 'assetId'),
    select('freight.orders', 'vehicleAssetId'),
    select('maintenance.work-orders', 'assetId'),
    select('maintenance.plans', 'assetId'),
  ]);
  const planById = new Map(plans.map((r) => [r.id, r.payload])),
    facts = [];
  const add = (r, id, metric, value, at, source) => {
    if (
      !id ||
      (assetId && id !== assetId) ||
      !['odometer', 'hourmeter'].includes(metric) ||
      !Number.isFinite(value) ||
      value < 0
    )
      return;
    facts.push({
      id: r.id,
      version: r.version,
      assetId: id,
      metric,
      value,
      at: at ?? r.updatedAt,
      source,
      correction: r.payload.meterCorrection ?? r.payload.correction ?? null,
    });
  };
  for (const r of fuel) {
    const f = r.payload;
    add(r, f.assetId, 'odometer', f.odometer, f.occurredAt, 'fuel');
  }
  for (const r of freights) {
    const f = r.payload;
    if (f.departedAt) add(r, f.vehicleAssetId, 'odometer', f.odometerStart, f.departedAt, 'freight-start');
    if (f.status === 'completed') add(r, f.vehicleAssetId, 'odometer', f.odometerEnd, f.completedAt, 'freight-end');
  }
  for (const r of orders) {
    const o = r.payload,
      plan = planById.get(o.sourceRef);
    if (o.status === 'completed' && o.type === 'preventive')
      add(
        r,
        o.assetId,
        o.meterMetric ?? (plan?.assetId === o.assetId ? plan.trigger?.metric : null),
        o.meterReading,
        o.completedAt,
        'maintenance',
      );
  }
  return facts;
}
export async function meterTimeline(p, assetId) {
  const facts = await meterFacts(p, assetId),
    history = await p.recordHistory('fleet.vehicles', assetId);
  let previous = {};
  for (const r of history) {
    for (const metric of ['odometer', 'hourmeter']) {
      const value = r.payload?.[metric];
      if (Number.isFinite(value) && value >= 0 && value !== previous[metric])
        facts.push({
          id: assetId,
          version: r.version,
          metric,
          value,
          assetId,
          at: r.occurredAt,
          source: 'manual',
          actor: r.actor ?? null,
          correction: r.payload.meterCorrection ?? null,
        });
    }
    previous = r.payload ?? {};
  }
  return facts.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 200);
}
export async function gpsMeterSuggestion(api, p, assetId, now = Date.now()) {
  if (!api?.positions || !api?.devices) return null;
  const link = (await p.getRecord('tracking.links', assetId))?.payload;
  if (!link?.active || !link.hardware) return null;
  try {
    const [devices, points] = await Promise.all([api.devices(), api.positions()]);
    const d = devices.find((x) => x.id === link.deviceId && !x.disabled),
      x = points.find((x) => x.deviceId === d?.id && x.id === d?.positionId);
    const age = now - Date.parse(x?.fixTime),
      metres = x?.attributes?.odometer;
    if (
      !x?.valid ||
      x.protocol !== link.hardware.protocol ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > 180000 ||
      !Number.isFinite(metres) ||
      metres < 0
    )
      return null;
    return { value: Math.round(metres / 10) / 100, at: x.fixTime, deviceId: d.id };
  } catch {
    return null;
  }
}
export async function correctMeter(p, { assetId, source, id, metric, value, expectedVersion, reason }, actor) {
  if (!actor?.roles?.includes('admin')) throw Error('Somente administrador.');
  if (
    !['odometer', 'hourmeter'].includes(metric) ||
    !Number.isFinite(value) ||
    value < 0 ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 500
  )
    throw Error('Informe leitura válida e justificativa.');
  const map = {
      manual: 'fleet.vehicles',
      fuel: 'fleet.fuelings',
      'freight-start': 'freight.orders',
      'freight-end': 'freight.orders',
      maintenance: 'maintenance.work-orders',
    },
    collection = map[source];
  if (!collection) throw Error('Origem inválida.');
  const row = await p.getRecord(collection, source === 'manual' ? assetId : id);
  if (!row || row.version !== expectedVersion || (row.payload.assetId ?? row.payload.vehicleAssetId) !== assetId)
    throw Error('Registro atualizado ou inválido.');
  const data = { ...row.payload };
  let field = metric;
  if (source === 'fuel') {
    if (metric !== 'odometer') throw Error('Métrica inválida.');
    field = 'odometer';
  }
  if (source.startsWith('freight-')) {
    if (metric !== 'odometer' || !data.departedAt) throw Error('Métrica inválida.');
    field = source === 'freight-start' ? 'odometerStart' : 'odometerEnd';
    if (field === 'odometerEnd' && data.status !== 'completed') throw Error('Frete não concluído.');
    const start = field === 'odometerStart' ? value : data.odometerStart,
      end = field === 'odometerEnd' ? value : data.odometerEnd;
    if (Number.isFinite(end) && end < start) throw Error('Leitura final inferior à inicial.');
    if (data.status === 'completed') data.distanceKm = end - start;
  }
  if (source === 'maintenance') {
    const plan = (await p.getRecord('maintenance.plans', data.sourceRef ?? ''))?.payload;
    if (
      data.status !== 'completed' ||
      data.type !== 'preventive' ||
      (data.meterMetric ?? plan?.trigger?.metric) !== metric
    )
      throw Error('Métrica da OS inválida.');
    field = 'meterReading';
    data.meterMetric = metric;
  }
  data.meterCorrection = {
    source,
    metric,
    previous: data[field],
    value,
    reason: reason.trim(),
    by: actor.username,
    at: new Date().toISOString(),
  };
  data[field] = value;
  return p.putRecord(collection, row.id, data, { expectedVersion: row.version });
}
