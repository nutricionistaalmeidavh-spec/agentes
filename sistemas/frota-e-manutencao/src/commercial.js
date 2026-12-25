import { preventiveAlert, warningLead, reportFilter } from './refinements.js';
import { createEntityRepository } from '../shared/core.mjs';
import { createQueries } from '../shared/query.mjs';
import { hasPeriod, periodWhere } from './periods.js';
const str = (x, label) => {
  if (typeof x !== 'string' || !x.trim()) throw Error('Informe ' + label + '.');
  return x.trim();
};
const num = (x, label) => {
  if (x == null || x === '' || !Number.isFinite(Number(x)) || Number(x) < 0)
    throw Error('Valor inválido: ' + label + '.');
  return Number(x);
};
const cents = (x, label) => {
  const n = num(x, label);
  if (!Number.isSafeInteger(n)) throw Error('Valor monetário inválido.');
  return n;
};
const iso = (x, label) => {
  if (typeof x !== 'string' || !Number.isFinite(Date.parse(x))) throw Error('Data inválida: ' + label + '.');
  return new Date(x).toISOString();
};
const must = (x, label) => {
  if (!x) throw Error(label + ' não encontrado.');
  return x;
};
const status = (p, ...allowed) => {
  if (!allowed.includes(p.status)) throw Error('Etapa não permitida para esta ordem.');
};
const version = (r, v) => {
  if (v != null && Number(v) !== (r?.version ?? 0)) throw Error('Registro atualizado. Reabra antes de salvar.');
};
const optional = (x) => (typeof x === 'string' ? x.trim() : '');
export function createCommercialServices({ persistence, fleet, getCompany = async () => null }) {
  const customers = createEntityRepository(persistence, { collection: 'commercial.customers' });
  const people = createEntityRepository(persistence, { collection: 'commercial.people' });
  const equipment = createEntityRepository(persistence, { collection: 'fleet.equipment' });
  const plans = createEntityRepository(persistence, { collection: 'fleet.equipment-plans' });
  const jobs = createEntityRepository(persistence, { collection: 'commercial.service-orders' });
  const blobs = createEntityRepository(persistence, { collection: 'commercial.evidence-blobs' });
  const queries = createQueries(persistence);
  const jobsWith = (...statuses) =>
    queries.select('commercial.service-orders', { where: [['status', 'in', statuses]] });
  let tail = Promise.resolve();
  const serial = (fn) => {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  };
  async function save(repo, i, make) {
    const id = str(i.id, 'código'),
      prior = await repo.get(id);
    version(prior, i.expectedVersion);
    return repo.save(await make({ ...prior?.payload, ...i, id }), { expectedVersion: prior?.version ?? 0 });
  }
  async function mutate(i, fn) {
    const r = must(await jobs.get(str(i.id, 'ordem')), 'Ordem comercial');
    version(r, i.expectedVersion);
    return jobs.save(await fn(r.payload), { expectedVersion: r.version });
  }
  function totals(p) {
    const settledMinor = (p.settlements ?? []).reduce((n, s) => n + s.amountMinor, 0);
    return {
      amountMinor: p.priceMinor,
      settledMinor,
      balanceMinor: p.priceMinor - settledMinor,
      marginMinor: p.priceMinor - p.actualCostMinor,
    };
  }
  async function receivables(period) {
    const found = await queries.select('commercial.service-orders', {
      where: [['status', 'eq', 'completed'], ...(hasPeriod(period) ? periodWhere('completedAt', period) : [])],
    });
    return found.map((r) => ({ ...r, payload: { ...r.payload, ...totals(r.payload) } }));
  }
  async function equipmentPlanRow(r) {
    const p = r.payload,
      e = must(await equipment.get(p.equipmentId), 'Equipamento').payload;
    const current = p.metric === 'hourmeter' ? e.hourmeter : Date.now();
    const next = p.metric === 'hourmeter' ? p.baseline + p.interval : Date.parse(p.baseline) + p.interval * 86400000;
    const remaining = p.metric === 'hourmeter' ? next - current : Math.ceil((next - current) / 86400000);
    return {
      ...r,
      payload: {
        ...p,
        assetId: e.assetId,
        current,
        due: current >= next,
        ...preventiveAlert({
          metric: p.metric,
          interval: p.interval,
          remaining,
          due: current >= next,
          lead: p.warningLead,
        }),
        next: p.metric === 'hourmeter' ? next : new Date(next).toISOString(),
      },
    };
  }
  function billing(i) {
    const mode = i.billingMode ?? 'fixed';
    if (!['fixed', 'hour', 'day', 'km'].includes(mode)) throw Error('Modalidade inválida.');
    const rateMinor = cents(i.rateMinor ?? i.priceMinor, 'tarifa'),
      estimatedUnits = mode === 'fixed' ? 1 : num(i.estimatedUnits, 'quantidade estimada');
    if (rateMinor <= 0 || estimatedUnits <= 0 || !Number.isSafeInteger(Math.round(rateMinor * estimatedUnits)))
      throw Error('Tarifa e quantidade devem ser positivas.');
    return { billingMode: mode, rateMinor, estimatedUnits, priceMinor: Math.round(rateMinor * estimatedUnits) };
  }
  async function equipmentCosts() {
    const result = [];
    for (const r of await plans.list())
      for (const e of r.payload.history ?? []) {
        if (!(e.costMinor > 0)) continue;
        const id = 'equipment-maintenance:' + e.id;
        result.push({
          id,
          derived: true,
          version: r.version,
          payload: {
            id,
            direction: 'expense',
            amountMinor: e.costMinor,
            description: 'Manutenção equipamento ' + r.payload.equipmentId,
            allocation: { kind: 'vehicle', id: e.assetId },
            metadata: { category: 'maintenance', equipmentId: r.payload.equipmentId },
            occurredAt: e.occurredAt ?? e.performedAt ?? e.createdAt ?? null,
            status: 'open',
            settlements: [],
          },
        });
      }
    return result;
  }
  async function financeRecords(period) {
    const result = [];
    for (const r of await receivables(period)) {
      const p = r.payload;
      const entry = (id, direction, amountMinor, description, settlements) => ({
        collection: 'commercial.service-orders',
        version: r.version,
        derived: true,
        id,
        payload: {
          id,
          direction,
          amountMinor,
          description,
          allocation: { kind: 'vehicle', id: p.assetId },
          metadata: { category: 'commercial', serviceOrderId: p.id, equipmentId: p.equipmentId },
          occurredAt: p.completedAt,
          dueDate: p.dueDate,
          status: direction === 'income' ? (p.balanceMinor === 0 ? 'settled' : 'open') : 'open',
          settlements,
        },
      });
      result.push(
        entry('commercial-income:' + p.id, 'income', p.priceMinor, 'Receita OS ' + p.id, p.settlements ?? []),
      );
      if (p.actualCostMinor > 0)
        result.push(entry('commercial-cost:' + p.id, 'expense', p.actualCostMinor, 'Custo direto OS ' + p.id, []));
    }
    return [...result, ...(await equipmentCosts())];
  }
  /** Valores dos serviços concluídos, sem abrir evidências, equipe e demais dados da OS. */
  async function receivableBalances() {
    const found = await queries.select('commercial.service-orders', {
      fields: ['id', 'description', 'priceMinor', 'actualCostMinor', 'settlements', 'dueDate'],
      where: [['status', 'eq', 'completed']],
    });
    return found.map((p) => {
      const settlements = typeof p.settlements === 'string' ? JSON.parse(p.settlements) : p.settlements;
      return { ...p, ...totals({ ...p, settlements }) };
    });
  }
  const screens = {
    'service-team': {
      kind: 'table-form',
      load: async () => ({ rows: await people.list() }),
      actions: {
        save: (i) =>
          save(people, i, (p) => {
            const role = p.role ?? 'operator';
            if (!['operator', 'helper', 'both'].includes(role)) throw Error('Função inválida.');
            return {
              id: p.id,
              name: str(p.name, 'nome'),
              role,
              phone: optional(p.phone),
              qualification: optional(p.qualification),
              qualificationExpiresAt: p.qualificationExpiresAt ? iso(p.qualificationExpiresAt, 'validade') : null,
              active: p.active !== false && p.active !== 'no',
            };
          }),
      },
    },
    'equipment-plans': {
      kind: 'table-form',
      load: async () => ({ rows: await Promise.all((await plans.list()).map(equipmentPlanRow)) }),
      actions: {
        save: (i) =>
          serial(async () => {
            const id = str(i.id, 'código'),
              old = await plans.get(id);
            version(old, i.expectedVersion);
            const equipmentId = str(i.equipmentId ?? old?.payload.equipmentId, 'equipamento'),
              e = must(await equipment.get(equipmentId), 'Equipamento').payload;
            const metric = i.metric ?? old?.payload.metric;
            if (!['hourmeter', 'calendar-days'].includes(metric)) throw Error('Critério inválido.');
            if (old && (old.payload.equipmentId !== equipmentId || old.payload.metric !== metric))
              throw Error('Equipamento e critério não podem ser alterados.');
            const interval = num(i.interval ?? old?.payload.interval, 'intervalo');
            if (interval <= 0) throw Error('Intervalo deve ser positivo.');
            const baseline = old?.payload.baseline ?? (metric === 'hourmeter' ? e.hourmeter : new Date().toISOString());
            return plans.save(
              {
                id,
                equipmentId,
                name: str(i.name ?? old?.payload.name, 'nome'),
                metric,
                interval,
                baseline,
                warningLead: warningLead(metric, interval, i.warningLead ?? old?.payload.warningLead),
                history: old?.payload.history ?? [],
              },
              { expectedVersion: old?.version ?? 0 },
            );
          }),
        perform: (i) =>
          serial(async () => {
            const r = must(await plans.get(str(i.id, 'plano')), 'Plano');
            version(r, i.expectedVersion);
            const p = r.payload,
              e = must(await equipment.get(p.equipmentId), 'Equipamento').payload,
              now = new Date().toISOString();
            return plans.save(
              {
                ...p,
                baseline: p.metric === 'hourmeter' ? e.hourmeter : now,
                history: [
                  ...(p.history ?? []),
                  {
                    id: crypto.randomUUID(),
                    assetId: e.assetId,
                    occurredAt: now,
                    hourmeter: e.hourmeter,
                    costMinor: cents(i.costMinor ?? 0, 'custo'),
                    notes: str(i.notes, 'serviço realizado'),
                  },
                ],
              },
              { expectedVersion: r.version },
            );
          }),
      },
    },
    customers: {
      kind: 'table-form',
      load: async () => ({ rows: await customers.list() }),
      actions: {
        save: (i) =>
          save(customers, i, (p) => ({
            id: p.id,
            name: str(p.name, 'nome'),
            taxId: optional(p.taxId),
            phone: optional(p.phone),
            email: optional(p.email),
            address: optional(p.address),
          })),
      },
    },
    equipment: {
      kind: 'table-form',
      load: async () => ({ rows: await equipment.list() }),
      actions: {
        save: (i) =>
          save(equipment, i, async (p) => {
            await must(await fleet.vehicles.get(str(p.assetId, 'veículo')), 'Veículo');
            const prev = await equipment.get(p.id),
              hourmeter = num(p.hourmeter ?? 0, 'horímetro');
            if (prev && hourmeter < prev.payload.hourmeter) throw Error('Horímetro não pode diminuir.');
            if (prev && prev.payload.assetId !== p.assetId)
              throw Error('Não altere o veículo de um equipamento existente.');
            return {
              id: p.id,
              assetId: p.assetId,
              name: str(p.name, 'equipamento'),
              serialNumber: str(p.serialNumber, 'série'),
              manufacturer: optional(p.manufacturer),
              model: optional(p.model),
              capacityKg: num(p.capacityKg ?? 0, 'capacidade'),
              reachM: num(p.reachM ?? 0, 'alcance'),
              hourmeter,
              inspectionDue: p.inspectionDue ? iso(p.inspectionDue, 'inspeção') : null,
              notes: optional(p.notes),
              inspectionStatus: prev?.payload.inspectionStatus ?? null,
              inspections: prev?.payload.inspections ?? [],
            };
          }),
        inspect: (i) =>
          serial(async () => {
            const r = must(await equipment.get(str(i.id, 'equipamento')), 'Equipamento');
            version(r, i.expectedVersion);
            const p = r.payload;
            if (!['ok', 'attention', 'blocked'].includes(i.result)) throw Error('Resultado inválido.');
            const when = iso(i.performedAt, 'data da inspeção'),
              next = iso(i.inspectionDue, 'próxima inspeção');
            if (next <= when) throw Error('Próxima inspeção deve ser posterior à execução.');
            const inspection = {
              id: crypto.randomUUID(),
              result: i.result,
              performedAt: when,
              inspector: str(i.inspector, 'responsável'),
              notes: str(i.notes, 'observações'),
            };
            return equipment.save(
              {
                ...p,
                inspectionDue: next,
                inspectionStatus: i.result,
                inspections: [...(p.inspections ?? []), inspection],
              },
              { expectedVersion: r.version },
            );
          }),
      },
    },
    'service-orders': {
      kind: 'table-form',
      load: async () => ({ rows: await jobs.list(), company: await getCompany() }),
      actions: {
        create: (i) =>
          serial(async () => {
            const id = str(i.id, 'OS'),
              customerId = str(i.customerId, 'cliente'),
              assetId = str(i.assetId, 'veículo');
            await must(await customers.get(customerId), 'Cliente');
            await must(await fleet.vehicles.get(assetId), 'Veículo');
            const equipmentId = optional(i.equipmentId);
            if (equipmentId && must(await equipment.get(equipmentId), 'Equipamento').payload.assetId !== assetId)
              throw Error('Equipamento não pertence ao veículo.');
            const operatorId = optional(i.operatorId),
              helperIds = Array.isArray(i.helperIds)
                ? i.helperIds
                : optional(i.helperIds)
                    .split(',')
                    .map((x) => x.trim())
                    .filter(Boolean);
            const operatorRecord = operatorId ? must(await people.get(operatorId), 'Operador').payload : null;
            if (operatorRecord && (!operatorRecord.active || !['operator', 'both'].includes(operatorRecord.role)))
              throw Error('Operador inativo ou função incompatível.');
            if (new Set(helperIds).size !== helperIds.length || (operatorId && helperIds.includes(operatorId)))
              throw Error('Equipe duplicada.');
            const helpers = [];
            for (const hid of helperIds) {
              const h = must(await people.get(hid), 'Ajudante').payload;
              if (!h.active || !['helper', 'both'].includes(h.role))
                throw Error('Ajudante inativo ou função incompatível.');
              helpers.push(h.name);
            }
            const scheduledAt = iso(i.scheduledAt, 'agendamento'),
              scheduledEnd = i.scheduledEnd ? iso(i.scheduledEnd, 'fim') : null;
            if (scheduledEnd && scheduledEnd <= scheduledAt) throw Error('Fim deve ser posterior ao início.');
            const quote = billing(i);
            return jobs.save(
              {
                id,
                customerId,
                assetId,
                equipmentId,
                description: str(i.description, 'serviço'),
                address: str(i.address, 'endereço'),
                operator: operatorRecord?.name ?? str(i.operator, 'operador'),
                operatorId,
                helperIds,
                helpers: helpers.length ? helpers.join(', ') : optional(i.helpers),
                scheduledAt,
                scheduledEnd,
                ...quote,
                status: 'draft',
                createdAt: new Date().toISOString(),
                settlements: [],
              },
              { expectedVersion: 0 },
            );
          }),
        attach: (i) =>
          serial(() =>
            mutate(i, async (p) => {
              status(p, 'in-progress');
              if (!['photo', 'signature'].includes(i.kind)) throw Error('Tipo de evidência inválido.');
              if (
                typeof i.data !== 'string' ||
                i.data.length > 100000 ||
                !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(i.data)
              )
                throw Error('Imagem inválida ou acima do limite.');
              const [, encoded] = i.data.split(',');
              let binary;
              try {
                binary = atob(encoded);
              } catch {
                throw Error('Imagem inválida.');
              }
              const png = i.data.startsWith('data:image/png') && binary.startsWith('\x89PNG\r\n\x1a\n'),
                jpeg = i.data.startsWith('data:image/jpeg') && binary.startsWith('\xff\xd8\xff');
              if (!png && !jpeg) throw Error('Formato de imagem inválido.');
              const evidence = p.evidence ?? [];
              if (i.kind === 'photo' && evidence.filter((e) => e.kind === 'photo').length >= 5)
                throw Error('Limite de cinco fotos por OS.');
              if (i.kind === 'signature' && evidence.some((e) => e.kind === 'signature'))
                throw Error('Assinatura já registrada.');
              const signer = i.kind === 'signature' ? str(i.signer, 'nome do assinante') : null;
              const sha256 = Array.from(
                new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(i.data))),
                (x) => x.toString(16).padStart(2, '0'),
              ).join('');
              const blobId = p.id + ':' + sha256;
              if (!(await blobs.get(blobId)))
                await blobs.save(
                  { id: blobId, orderId: p.id, assetId: p.assetId, sha256, data: i.data },
                  { expectedVersion: 0 },
                );
              return {
                ...p,
                evidence: [
                  ...evidence,
                  {
                    id: crypto.randomUUID(),
                    kind: i.kind,
                    blobId,
                    sha256,
                    signer,
                    createdAt: new Date().toISOString(),
                  },
                ],
              };
            }),
          ),
        evidence: async (i) => {
          const p = must(await jobs.get(str(i.id, 'ordem')), 'Ordem comercial').payload;
          return Promise.all(
            (p.evidence ?? []).map(async (e) => {
              if (e.data) return e;
              const b = must(await blobs.get(e.blobId), 'Evidência').payload;
              if (b.orderId !== p.id || b.sha256 !== e.sha256) throw Error('Evidência incompatível.');
              const hash = Array.from(
                new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(b.data))),
                (x) => x.toString(16).padStart(2, '0'),
              ).join('');
              if (hash !== e.sha256) throw Error('Evidência corrompida.');
              return { ...e, data: b.data };
            }),
          );
        },
        revise: (i) =>
          serial(() =>
            mutate(i, (p) => {
              status(p, 'draft');
              return { ...p, ...billing(i) };
            }),
          ),
        authorize: (i) =>
          serial(() =>
            mutate(i, async (p) => {
              status(p, 'draft');
              const active = (await jobsWith('authorized', 'in-progress'))
                .map((r) => r.payload)
                .filter((x) => x.id !== p.id);
              const end = (x) => x.scheduledEnd ?? new Date(Date.parse(x.scheduledAt) + 86400000).toISOString();
              const team = (x) => new Set([x.operatorId || 'name:' + x.operator.toLowerCase(), ...(x.helperIds ?? [])]);
              if (
                active.some(
                  (x) =>
                    (x.assetId === p.assetId || [...team(x)].some((id) => team(p).has(id))) &&
                    x.scheduledAt < end(p) &&
                    p.scheduledAt < end(x),
                )
              )
                throw Error('Veículo ou operador reservado no intervalo.');
              return { ...p, status: 'authorized', authorizedAt: new Date().toISOString() };
            }),
          ),
        start: (i) =>
          serial(() =>
            mutate(i, async (p) => {
              status(p, 'authorized');
              await must(await fleet.vehicles.get(p.assetId), 'Veículo');
              if (p.equipmentId) {
                const e = must(await equipment.get(p.equipmentId), 'Equipamento').payload;
                if (e.inspectionStatus === 'blocked') throw Error('Equipamento bloqueado pela inspeção.');
                if (!e.inspectionStatus || !e.inspectionDue || Date.parse(e.inspectionDue) < Date.now())
                  throw Error('Inspeção do equipamento ausente ou vencida.');
              }
              for (const id of [p.operatorId, ...(p.helperIds ?? [])].filter(Boolean)) {
                const person = must(await people.get(id), 'Integrante da equipe').payload;
                if (!person.active) throw Error('Integrante da equipe inativo.');
                if (person.qualificationExpiresAt && Date.parse(person.qualificationExpiresAt) < Date.now())
                  throw Error('Qualificação do integrante vencida.');
              }
              if (
                (await jobsWith('in-progress')).some(
                  (r) =>
                    r.payload.id !== p.id &&
                    (r.payload.assetId === p.assetId ||
                      (r.payload.operatorId && r.payload.operatorId === p.operatorId) ||
                      r.payload.operator.toLowerCase() === p.operator.toLowerCase() ||
                      [r.payload.operatorId, ...(r.payload.helperIds ?? [])]
                        .filter(Boolean)
                        .some((id) => [p.operatorId, ...(p.helperIds ?? [])].includes(id))),
                )
              )
                throw Error('Veículo ou operador em atendimento.');
              return { ...p, status: 'in-progress', startedAt: new Date().toISOString() };
            }),
          ),
        complete: (i) =>
          serial(() =>
            mutate(i, (p) => {
              status(p, 'in-progress');
              const workedHours = num(i.workedHours, 'horas trabalhadas');
              if (workedHours <= 0) throw Error('Horas devem ser positivas.');
              const mode = p.billingMode ?? 'fixed',
                units =
                  mode === 'hour' ? workedHours : mode === 'fixed' ? 1 : num(i.actualUnits, 'quantidade faturável');
              if (units <= 0) throw Error('Quantidade faturável deve ser positiva.');
              const priceMinor = mode === 'fixed' ? p.priceMinor : Math.round(p.rateMinor * units);
              if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) throw Error('Total inválido.');
              return {
                ...p,
                quotedPriceMinor: p.priceMinor,
                priceMinor,
                actualUnits: units,
                status: 'completed',
                completedAt: new Date().toISOString(),
                workedHours,
                actualCostMinor: cents(i.actualCostMinor, 'custo direto'),
                dueDate: iso(i.dueDate, 'vencimento'),
                executionNotes: optional(i.executionNotes),
                proofRef: optional(i.proofRef),
              };
            }),
          ),
        cancel: (i) =>
          serial(() =>
            mutate(i, (p) => {
              status(p, 'draft', 'authorized', 'in-progress');
              return {
                ...p,
                status: 'cancelled',
                cancelReason: str(i.reason, 'motivo'),
                cancelledAt: new Date().toISOString(),
              };
            }),
          ),
      },
    },
    receivables: {
      kind: 'table-form',
      load: async (context = {}) => {
        const scope = reportFilter(context);
        return {
          rows: (await receivables(scope)).filter(
            (r) => scope.vehicle(r.payload.assetId) && scope.date(r.payload.completedAt),
          ),
        };
      },
      actions: {
        settle: (i) =>
          serial(() =>
            mutate(i, (p) => {
              status(p, 'completed');
              const amountMinor = cents(i.amountMinor, 'recebimento');
              if (amountMinor <= 0 || amountMinor > totals(p).balanceMinor)
                throw Error('Valor excede o saldo ou é inválido.');
              return {
                ...p,
                settlements: [
                  ...(p.settlements ?? []),
                  { id: crypto.randomUUID(), amountMinor, receivedAt: new Date().toISOString() },
                ],
              };
            }),
          ),
      },
    },
  };
  return Object.freeze({ screens, receivables, receivableBalances, financeRecords, equipmentCosts });
}
