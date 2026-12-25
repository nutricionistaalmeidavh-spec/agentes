import { createEntityRepository } from '../shared/core.mjs';
import { createQueries } from '../shared/query.mjs';
const required = (v, label, max = 200) => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw Error('Informe ' + label + ' válido.');
  return v.trim();
};
const iso = (v) => {
  if (typeof v !== 'string' || !Number.isFinite(Date.parse(v)) || Date.parse(v) > Date.now() + 300000)
    throw Error('Horário de captura inválido.');
  return new Date(v).toISOString();
};
const digest = async (v) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');
export function createFieldService({ persistence, fleet, checklists }) {
  const queries = createQueries(persistence);
  const templates = createEntityRepository(persistence, { collection: 'field.templates' });
  const closeouts = createEntityRepository(persistence, { collection: 'field.closeouts' });
  // Nenhuma coleção de histórico é lida inteira: só a última inspeção por veículo e modelo.
  async function latestInspections(assetId) {
    const map = new Map();
    const newest = await queries.latest('fleet-maintenance.checklists', {
      partition: ['assetId', 'templateId'],
      by: 'capturedAt',
      where: [['fieldInspection', 'eq', true], ...(assetId == null ? [] : [['assetId', 'eq', assetId]])],
    });
    for (const { payload: p } of newest) {
      const key = p.assetId + '|' + p.templateId,
        old = map.get(key);
      if (!old || String(p.receivedAt) > String(old.receivedAt)) map.set(key, p);
    }
    return [...map.values()];
  }
  const failed = (inspection) => inspection.items.some((i) => i.critical && i.answer === 'fail');
  const blocked = async (assetId) => (await latestInspections(assetId)).some(failed);

  async function availability(vehicleRecords, inspections) {
    const running = (collection, key, status) =>
      queries.select(collection, { fields: [key], where: [['status', 'eq', status]] });
    const [v, work, services, freights, equipment, latest, rents] = await Promise.all([
      vehicleRecords ?? fleet.vehicles.list(),
      running('maintenance.work-orders', 'assetId', 'in-progress'),
      running('commercial.service-orders', 'assetId', 'in-progress'),
      running('freight.orders', 'vehicleAssetId', 'in-transit'),
      persistence.listRecords('fleet.equipment'),
      inspections ?? latestInspections(),
      queries.select('fleet.rentals', {
        fields: ['assetId'],
        where: [
          ['status', 'eq', 'active'],
          ['from', 'lte', new Date().toISOString().slice(0, 10)],
        ],
      }),
    ]);
    const now = Date.now();
    const busy = new Set(
      [...work, ...services]
        .map((x) => x.assetId)
        .concat(
          freights.map((x) => x.vehicleAssetId),
          rents.map((x) => x.assetId),
        ),
    );
    const rejected = new Set(latest.filter(failed).map((x) => x.assetId));
    const overdue = new Set(
      equipment
        .map((r) => r.payload)
        .filter((e) => e.inspectionStatus === 'blocked' || !e.inspectionDue || Date.parse(e.inspectionDue) < now)
        .map((e) => e.assetId),
    );
    return v.map(({ payload: p }) => {
      const reasons = [];
      if (p.archivedAt) reasons.push('Veículo arquivado');
      if (rejected.has(p.assetId)) reasons.push('Checklist crítico reprovado');
      if (overdue.has(p.assetId)) reasons.push('Equipamento com inspeção pendente ou bloqueada');
      return {
        assetId: p.assetId,
        plate: p.plate,
        state: reasons.length ? 'blocked' : busy.has(p.assetId) ? 'busy' : 'available',
        reasons,
      };
    });
  }
  async function load(context = {}) {
    const active = (collection, fields) =>
      queries.select(collection, {
        fields: ['$id', 'status', ...fields],
        where: [['status', 'in', ['authorized', 'in-progress', 'in-transit']]],
      });
    const inspections = await latestInspections();
    const [vehicles, t, work, services, freights] = await Promise.all([
      availability(undefined, inspections),
      templates.list(),
      active('maintenance.work-orders', ['assetId', 'title']),
      active('commercial.service-orders', ['assetId', 'description', 'operator', 'scheduledAt']),
      active('freight.orders', ['vehicleAssetId', 'cargoDescription', 'driverPartyId']),
    ]);
    const jobs = [
      ...work.map((p) => ({ id: p.$id, kind: 'maintenance', assetId: p.assetId, title: p.title, status: p.status })),
      ...services.map((p) => ({
        id: p.$id,
        kind: 'service',
        assetId: p.assetId,
        title: p.description,
        status: p.status,
        operator: p.operator,
        scheduledAt: p.scheduledAt,
      })),
      ...freights.map((p) => ({
        id: p.$id,
        kind: 'freight',
        assetId: p.vehicleAssetId,
        title: p.cargoDescription,
        status: p.status,
        driver: p.driverPartyId,
      })),
    ];
    const execution = (await queries.select('field.closeouts', { orderBy: 'receivedAt', desc: true, limit: 100 })).map(
      (r) => r.payload,
    );
    return {
      vehicles,
      execution,
      templates: t.map((r) => ({ ...r.payload, version: r.version })),
      jobs,
      inspections: inspections.map((p) => ({
        id: p.id,
        assetId: p.assetId,
        title: p.title,
        status: p.status,
        capturedAt: p.capturedAt,
      })),
      role: context.actor?.roles ?? [],
    };
  }
  async function saveTemplate(i) {
    const id = required(i.id, 'código'),
      title = required(i.title, 'título'),
      prior = await templates.get(id);
    if (
      (prior && i.expectedVersion !== prior.version) ||
      (!prior && i.expectedVersion != null && i.expectedVersion !== 0)
    )
      throw Error('Modelo atualizado. Reabra antes de salvar.');
    if (!Array.isArray(i.items) || !i.items.length || i.items.length > 50) throw Error('Informe entre 1 e 50 itens.');
    const items = i.items.map((x) => ({
      id: required(x.id, 'código do item', 80),
      label: required(x.label, 'descrição do item'),
      critical: x.critical === true,
    }));
    if (new Set(items.map((x) => x.id)).size !== items.length) throw Error('Códigos de itens duplicados.');
    return templates.save({ id, title, items }, { expectedVersion: prior?.version ?? 0 });
  }
  async function submit(i, context = {}) {
    const id = required(i.id, 'identificador'),
      assetId = required(i.assetId, 'veículo'),
      templateId = required(i.templateId, 'modelo'),
      capturedAt = iso(i.capturedAt);
    const actorId = context.actor?.id ?? 'local-internal',
      notes = typeof i.notes === 'string' ? i.notes.trim().slice(0, 2000) : '';
    if (!i.answers || typeof i.answers !== 'object' || Array.isArray(i.answers))
      throw Error('Responda todos os itens.');
    const signature = await digest(
      JSON.stringify([
        assetId,
        templateId,
        i.templateVersion,
        capturedAt,
        notes,
        Object.entries(i.answers).sort(),
        actorId,
      ]),
    );
    const old = await checklists.get(id, { includeDeleted: true });
    if (old) {
      if (!old.deletedAt && old.payload.fieldInspection && old.payload.requestHash === signature) return old;
      throw Error('Identificador em conflito com outra inspeção.');
    }
    const v = await fleet.vehicles.get(assetId);
    if (!v || v.payload.archivedAt) throw Error('Veículo inexistente ou arquivado.');
    const model = await templates.get(templateId);
    if (!model || model.version !== i.templateVersion)
      throw Error('Modelo alterado. Atualize o checklist antes de enviar.');
    if (Object.keys(i.answers).length !== model.payload.items.length) throw Error('Responda todos os itens.');
    const items = model.payload.items.map((x) => {
      const answer = i.answers[x.id];
      if (!['pass', 'fail', 'na'].includes(answer) || (x.critical && answer === 'na'))
        throw Error('Resposta inválida: ' + x.label);
      return { ...x, answer };
    });
    if (items.some((x) => x.answer === 'fail') && !notes) throw Error('Informe observações sobre a reprovação.');
    return checklists.save(
      {
        id,
        assetId,
        templateId,
        templateVersion: model.version,
        title: model.payload.title,
        items,
        notes,
        status: items.some((x) => x.answer === 'fail') ? 'attention' : 'ok',
        capturedAt,
        receivedAt: new Date().toISOString(),
        actorId,
        fieldInspection: true,
        requestHash: signature,
      },
      { expectedVersion: 0 },
    );
  }
  async function logExecution(i, context = {}) {
    const id = required(i.id, 'identificador'),
      jobId = required(i.jobId, 'serviço'),
      kind = i.jobKind;
    const collections = {
      service: 'commercial.service-orders',
      maintenance: 'maintenance.work-orders',
      freight: 'freight.orders',
    };
    if (!Object.hasOwn(collections, kind)) throw Error('Tipo de atividade inválido.');
    const startedAt = iso(i.startedAt),
      endedAt = iso(i.endedAt),
      workedHours = (Date.parse(endedAt) - Date.parse(startedAt)) / 3600000;
    if (!(workedHours > 0 && workedHours <= 24)) throw Error('Informe um intervalo de até 24 horas.');
    const notes = required(i.notes, 'relato', 2000),
      actorId = context.actor?.id ?? 'local-internal',
      hash = await digest(JSON.stringify([kind, jobId, startedAt, endedAt, notes, actorId]));
    const old = await closeouts.get(id);
    if (old) {
      if (old.payload.requestHash === hash) return old;
      throw Error('Identificador em conflito.');
    }
    const rec = await persistence.getRecord(collections[kind], jobId);
    if (!rec || !['in-progress', 'in-transit', 'completed'].includes(rec.payload.status))
      throw Error('Atividade precisa estar iniciada.');
    const job = rec.payload,
      assetId = job.assetId ?? job.vehicleAssetId,
      actualStart = Date.parse(job.startedAt ?? job.departedAt),
      actualEnd = Date.parse(job.completedAt ?? new Date().toISOString());
    if (
      (Number.isFinite(actualStart) && Date.parse(startedAt) < actualStart - 60000) ||
      (Number.isFinite(actualEnd) && Date.parse(endedAt) > actualEnd + 60000)
    )
      throw Error('Horário fora da execução registrada.');
    return closeouts.save(
      {
        id,
        jobId,
        jobKind: kind,
        assetId,
        startedAt,
        endedAt,
        workedHours,
        notes,
        actorId,
        receivedAt: new Date().toISOString(),
        requestHash: hash,
      },
      { expectedVersion: 0 },
    );
  }
  return {
    screens: { field: { kind: 'workspace', load, actions: { saveTemplate, submit, logExecution } } },
    blocked,
    availability,
  };
}
