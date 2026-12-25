import { reportFilter, localReportDay, financeAsset } from './refinements.js';
import { fuelConsumption } from './analytics.js';
import { createQueries } from '../shared/query.mjs';
const collection = 'fleet.dossier-profile';
const optional = (x, label, { integer = false, max = Number.MAX_SAFE_INTEGER } = {}) => {
  if (x == null || x === '') return null;
  const n = Number(x);
  if (!Number.isFinite(n) || n < 0 || n > max || (integer && !Number.isSafeInteger(n)))
    throw Error('Valor inválido: ' + label);
  return n;
};
const day = (x) => {
  if (!x) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) throw Error('Informe uma data civil válida.');
  return localReportDay(x);
};
export function validatePatrimony(p = {}) {
  const acquiredOn = day(p.acquiredOn),
    acquisitionMinor = optional(p.acquisitionMinor, 'aquisição', { integer: true }),
    residualMinor = optional(p.residualMinor, 'residual', { integer: true }),
    usefulLifeMonths = optional(p.usefulLifeMonths, 'vida útil', { integer: true, max: 1200 }),
    capitalRatePercent = optional(p.capitalRatePercent, 'custo de capital anual', { max: 100 });
  if (acquisitionMinor != null && residualMinor != null && residualMinor > acquisitionMinor)
    throw Error('Valor residual superior à aquisição.');
  if (usefulLifeMonths === 0) throw Error('Vida útil deve ser positiva.');
  const financingPrincipalMinor = optional(p.financingPrincipalMinor, 'principal financiado', { integer: true }),
    financingRatePercent = optional(p.financingRatePercent, 'taxa anual do financiamento', { max: 100 }),
    financingMonths = optional(p.financingMonths, 'prazo do financiamento', { integer: true, max: 1200 });
  if (financingMonths === 0) throw Error('Prazo deve ser positivo.');
  if (financingPrincipalMinor != null && acquisitionMinor != null && financingPrincipalMinor > acquisitionMinor)
    throw Error('Principal superior à aquisição.');
  return {
    acquiredOn,
    acquisitionMinor,
    residualMinor,
    usefulLifeMonths,
    capitalRatePercent,
    financingPrincipalMinor,
    financingRatePercent,
    financingMonths,
    method: 'linear',
  };
}
const monthIndex = (d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
const monthFraction = (d) => {
  const y = Number(d.slice(0, 4)),
    m = Number(d.slice(5, 7));
  return monthIndex(d) + (Number(d.slice(8, 10)) - 1) / new Date(Date.UTC(y, m, 0)).getUTCDate();
};
const nextDay = (d) => new Date(Date.parse(d + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
export function patrimonyForPeriod(p, from, to) {
  const missing = ['acquiredOn', 'acquisitionMinor', 'residualMinor', 'usefulLifeMonths'].filter(
    (k) => p[k] == null || p[k] === '',
  );
  const empty = {
    depreciationMinor: null,
    bookValueMinor: null,
    capitalCostMinor: null,
    remainingLifeMonths: null,
    missing,
  };
  if (missing.length || !from || !to) return empty;
  const start = monthFraction(p.acquiredOn),
    a = Math.max(0, monthFraction(from) - start),
    b = Math.max(0, monthFraction(nextDay(to)) - start);
  if (b <= 0) return { ...empty, missing: [], notAcquired: true };
  const monthly = (p.acquisitionMinor - p.residualMinor) / p.usefulLifeMonths;
  const dep = (t) => Math.min(p.usefulLifeMonths, t) * monthly;
  const depreciationMinor = Math.round(dep(b)) - Math.round(dep(a)),
    bookValueMinor = p.acquisitionMinor - Math.round(dep(b));
  // Economic cost on average book value; after the useful life residual stays invested.
  const integral = (t) => {
    const u = Math.min(t, p.usefulLifeMonths);
    return p.acquisitionMinor * u - (monthly * u * u) / 2 + Math.max(0, t - u) * p.residualMinor;
  };
  const capitalCostMinor =
    p.capitalRatePercent == null ? null : Math.round(((integral(b) - integral(a)) * p.capitalRatePercent) / 1200);
  return {
    depreciationMinor,
    bookValueMinor,
    capitalCostMinor,
    remainingLifeMonths: Math.max(0, Math.ceil(p.usefulLifeMonths - b)),
    missing: p.capitalRatePercent == null ? ['capitalRatePercent'] : [],
  };
}
const sum = (a, k) => a.reduce((n, x) => n + (Number.isFinite(x[k]) ? x[k] : 0), 0);
const ratio = (n, d) => (d > 0 ? n / d : null);
export function weightedMetrics(rows) {
  const distance = rows.filter((r) => r.distanceKm > 0 && Number.isFinite(r.expenseMinor)),
    cycles = rows.filter((r) => r.cycleKm > 0 && r.cycleLiters > 0),
    hours = rows.filter((r) => r.workedHours > 0 && Number.isFinite(r.expenseMinor)),
    windows = rows.filter((r) => r.windowHours > 0 && Number.isFinite(r.productiveHours));
  return {
    sample: rows.length,
    distanceSample: distance.length,
    fuelSample: cycles.length,
    hourSample: hours.length,
    costPerKmMinor: ratio(sum(distance, 'expenseMinor'), sum(distance, 'distanceKm')),
    kmPerLiter: ratio(sum(cycles, 'cycleKm'), sum(cycles, 'cycleLiters')),
    costPerHourMinor: ratio(sum(hours, 'expenseMinor'), sum(hours, 'workedHours')),
    utilizationPercent: ratio(100 * sum(windows, 'productiveHours'), sum(windows, 'windowHours')),
    averageMarginMinor: ratio(sum(rows, 'marginMinor'), rows.length),
  };
}
const photo = (data) => {
  if (
    typeof data !== 'string' ||
    data.length > 1400000 ||
    !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    throw Error('Imagem inválida; use JPEG ou PNG de até 1 MB.');
  const b = Uint8Array.from(atob(data.split(',')[1]), (c) => c.charCodeAt(0));
  if (
    data.startsWith('data:image/png')
      ? ![137, 80, 78, 71, 13, 10, 26, 10].every((x, i) => b[i] === x)
      : !(b[0] === 255 && b[1] === 216 && b[2] === 255)
  )
    throw Error('Formato da imagem inválido.');
  return data;
};
const text = (v, n = 120) =>
  String(v ?? '')
    .trim()
    .slice(0, n);
const vehicleOf = (x) => x.assetId ?? x.vehicleAssetId;
/** Agrupa uma vez e devolve os registros de cada veículo na ordem original. */
const byVehicle = (records, key = vehicleOf) => {
  const groups = Map.groupBy(records, key);
  return (id) => groups.get(id) ?? [];
};
const fields = {
  acquiredOn: 'Data de aquisição',
  acquisitionMinor: 'Valor de aquisição',
  residualMinor: 'Valor residual',
  usefulLifeMonths: 'Vida útil',
  capitalRatePercent: 'Taxa de custo de capital',
};
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));
export function createDossierService({
  persistence,
  fleet,
  economics,
  ledger,
  livePlanRecords,
  transport,
  security,
  tracking,
}) {
  const queries = createQueries(persistence);
  const allowed = (ctx, permission) => !ctx?.actor || security.canAccess(ctx.actor.roles, permission);
  function requireAccess(ctx, p) {
    if (!allowed(ctx, p)) throw Error('Permissão insuficiente.');
  }
  async function save(i, ctx) {
    requireAccess(ctx, 'fleet:write');
    requireAccess(ctx, 'finance:write');
    const id = text(i.assetId);
    if (!(await fleet.vehicles.get(id))) throw Error('Veículo não encontrado.');
    const old = await persistence.getRecord(collection, id);
    if (i.expectedVersion != null && Number(i.expectedVersion) !== (old?.version ?? 0))
      throw Error('Dossiê atualizado; recarregue.');
    const p = old?.payload ?? { assetId: id, photos: [], patrimony: {} };
    const photos = [...(p.photos ?? [])];
    if (i.addPhoto) {
      if (photos.length >= 6) throw Error('Limite de seis fotos por veículo.');
      photos.push({ id: crypto.randomUUID(), data: photo(i.addPhoto), createdAt: new Date().toISOString() });
    }
    if (i.removePhotoId) {
      const index = photos.findIndex((x) => x.id === i.removePhotoId);
      if (index < 0) throw Error('Foto não encontrada.');
      photos.splice(index, 1);
    }
    const primaryId = i.primaryPhotoId ?? p.primaryPhotoId;
    if (i.primaryPhotoId && !photos.some((x) => x.id === primaryId)) throw Error('Foto principal não encontrada.');
    const next = {
      ...p,
      assetId: id,
      photos,
      primaryPhotoId: photos.some((x) => x.id === primaryId) ? primaryId : (photos[0]?.id ?? null),
      patrimony: validatePatrimony({ ...p.patrimony, ...i.patrimony }),
      category: i.category == null ? (p.category ?? '') : text(i.category),
      unit: i.unit == null ? (p.unit ?? '') : text(i.unit),
    };
    return persistence.putRecord(collection, id, next, { expectedVersion: old?.version ?? 0 });
  }
  async function build(i, ctx) {
    requireAccess(ctx, 'finance:read');
    const scope = reportFilter(i);
    if (!scope.from || !scope.to) throw Error('Informe início e fim do dossiê.');
    if (scope.to > localReportDay(new Date().toISOString()))
      throw Error('Selecione período até hoje para os valores realizados.');
    const vr = (await fleet.vehicles.list()).map((r) => r.payload),
      ids = i.assetIds ?? (i.assetId ? [i.assetId] : vr.map((v) => v.assetId));
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => !vr.some((v) => v.assetId === id)))
      throw Error('Seleção de veículos inválida.');
    const list = async (c) => (await persistence.listRecords(c)).map((r) => r.payload);
    const [eco, profiles, entryRecords, fuel, orders, plans, docs, tires, jobs, freights, checks, equipment, gps] =
      await Promise.all([
        economics(scope),
        queries.select(collection),
        ledger.entries(scope),
        list('fleet.fuelings'),
        list('maintenance.work-orders'),
        livePlanRecords(),
        list('fleet.documents'),
        list('fleet.tires'),
        list('commercial.service-orders'),
        transport.reportRows(),
        list('fleet-maintenance.checklists'),
        list('fleet.equipment'),
        allowed(ctx, 'tracking:read') && tracking ? tracking.load().catch(() => null) : null,
      ]);
    const current = localReportDay(new Date().toISOString());
    const of = {
      profile: new Map(profiles.map((r) => [r.id, r])),
      economics: new Map(eco.vehicles.map((x) => [x.assetId, x])),
      utilization: new Map(eco.utilization.map((x) => [x.assetId, x])),
      tracking: new Map((gps?.rows ?? []).map((r) => [r.payload.assetId, r.payload])),
      fuel: byVehicle(fuelConsumption(fuel).filter((x) => scope.date(x.occurredAt))),
      services: byVehicle(jobs.filter((x) => scope.date(x.completedAt ?? x.createdAt))),
      maintenance: byVehicle(orders.filter((x) => scope.date(x.completedAt ?? x.openedAt))),
      freights: byVehicle(freights.filter((x) => scope.date(x.completedAt ?? x.departedAt ?? x.createdAt))),
      finance: byVehicle(
        entryRecords.map((r) => r.payload).filter((x) => scope.date(x.occurredAt)),
        financeAsset,
      ),
      documents: byVehicle(docs),
      tires: byVehicle(tires),
      plans: byVehicle(plans, (x) => x.payload.assetId),
      checklists: byVehicle(checks.filter((x) => scope.date(x.capturedAt ?? x.receivedAt ?? x.occurredAt))),
      equipment: byVehicle(equipment),
    };
    const all = vr.map((v) => {
      const id = v.assetId,
        p = of.profile.get(id),
        profile = p?.payload ?? { photos: [], patrimony: {} },
        econ = of.economics.get(id) ?? {},
        util = of.utilization.get(id) ?? {},
        f = of.fuel(id),
        service = of.services(id),
        maintenance = of.maintenance(id),
        trips = of.freights(id),
        entries = of.finance(id),
        assetDocs = of.documents(id),
        assetTires = of.tires(id),
        assetPlans = of.plans(id).map((x) => ({ ...x.payload, ...x.due })),
        assetChecks = of.checklists(id),
        assetEquipment = of.equipment(id);
      const workedHours = sum(
          service.filter((x) => x.status === 'completed'),
          'workedHours',
        ),
        cycleKm = sum(f, 'traveledKm'),
        cycleLiters = sum(f, 'cycleLiters'),
        pat = patrimonyForPeriod(profile.patrimony, scope.from, scope.to);
      // Funding interest already booked remains a financial expense; economic capital charge is an alternative to that charge, not additive.
      const interestMinor = sum(
        entries.filter((x) => x.direction === 'expense' && x.metadata?.category === 'financing-interest'),
        'amountMinor',
      );
      const acquisitionChargesMinor = sum(
        entries.filter(
          (x) =>
            x.direction === 'expense' &&
            ['asset-acquisition', 'financing-principal', 'depreciation'].includes(x.metadata?.category),
        ),
        'amountMinor',
      );
      const operatingCostMinor = econ.expenseMinor - acquisitionChargesMinor,
        economicTcoMinor =
          pat.depreciationMinor == null || pat.capitalCostMinor == null
            ? null
            : operatingCostMinor - interestMinor + pat.depreciationMinor + pat.capitalCostMinor;
      const metrics = {
        ...econ,
        ...util,
        operatingCostMinor,
        workedHours,
        cycleKm,
        cycleLiters,
        kmPerLiter: ratio(cycleKm, cycleLiters),
        costPerHourMinor: ratio(operatingCostMinor, workedHours),
        ...pat,
        economicTcoMinor,
        economicMarginMinor: economicTcoMinor == null ? null : econ.revenueMinor - economicTcoMinor,
        interestMinor,
        acquisitionChargesMinor,
      };
      const gaps = [
        ...(!profile.photos?.length ? ['Foto principal'] : []),
        ...(!profile.category ? ['Categoria para comparação'] : []),
        ...Object.entries(fields)
          .filter(([k]) => profile.patrimony?.[k] == null)
          .map(([, v]) => v),
        ...(!assetDocs.length ? ['Documentos cadastrados'] : []),
        ...(!v.lastReadingAt ? ['Data da última leitura'] : []),
        ...(metrics.distanceKm == null ? ['Leituras válidas no período'] : []),
        ...(metrics.kmPerLiter == null ? ['Ciclo completo de abastecimento'] : []),
      ];
      const alerts = [
        ...assetDocs
          .filter((x) => x.expiresAt && localReportDay(x.expiresAt) < current)
          .map((x) => 'Documento vencido: ' + x.type),
        ...assetPlans.filter((x) => x.state === 'overdue').map((x) => 'Preventiva vencida: ' + x.name),
        ...(pat.remainingLifeMonths === 0 ? ['Vida útil estimada atingida'] : []),
      ];
      return {
        vehicle: pick(v, [
          'assetId',
          'plate',
          'manufacturer',
          'brand',
          'model',
          'year',
          'odometer',
          'hourmeter',
          'lastReadingAt',
          'archivedAt',
        ]),
        category: profile.category ?? '',
        unit: profile.unit ?? '',
        profile: { ...profile, patrimony: profile.patrimony ?? {} },
        version: p?.version ?? 0,
        metrics,
        gaps,
        completeness: Math.max(0, Math.round(((11 - gaps.length) / 11) * 100)),
        alerts,
        sections: {
          maintenance,
          preventive: assetPlans,
          fuel: f,
          documents: assetDocs,
          tires: assetTires,
          services: service,
          freights: trips,
          checklists: assetChecks.map((x) => pick(x, ['id', 'title', 'status', 'capturedAt'])),
          equipment: assetEquipment,
          finance: entries,
          tracking: of.tracking.get(id) ?? null,
        },
      };
    });
    const selected = all.filter((d) => ids.includes(d.vehicle.assetId));
    for (const d of selected) {
      const peers = all.filter(
        (x) =>
          x !== d &&
          !x.vehicle.archivedAt &&
          (!d.category || x.category === d.category) &&
          (!d.unit || x.unit === d.unit),
      );
      d.benchmark = weightedMetrics(peers.map((x) => x.metrics));
      if (
        d.metrics.kmPerLiter != null &&
        d.benchmark.kmPerLiter != null &&
        d.metrics.kmPerLiter < d.benchmark.kmPerLiter * 0.9
      )
        d.alerts.push('Consumo mais de 10% abaixo da média comparável.');
      if (
        d.metrics.costPerKmMinor != null &&
        d.benchmark.costPerKmMinor != null &&
        d.metrics.costPerKmMinor > d.benchmark.costPerKmMinor * 1.1
      )
        d.alerts.push('Custo por km mais de 10% acima da média comparável.');
    }
    return {
      from: scope.from,
      to: scope.to,
      vehicles: selected,
      averages: weightedMetrics(all.filter((x) => !x.vehicle.archivedAt).map((x) => x.metrics)),
      ranking: all
        .filter((x) => !x.vehicle.archivedAt)
        .map((x) => ({
          assetId: x.vehicle.assetId,
          plate: x.vehicle.plate,
          marginMinor: x.metrics.marginMinor,
          kmPerLiter: x.metrics.kmPerLiter,
          costPerKmMinor: x.metrics.costPerKmMinor,
        }))
        .sort((a, b) => b.marginMinor - a.marginMinor),
    };
  }
  return { save, build };
}
