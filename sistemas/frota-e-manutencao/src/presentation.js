import { meterTimeline, gpsMeterSuggestion, correctMeter } from './meter-history.js';
import { createDossierService } from './dossier.js';
import { exportDossier } from './dossier-export.js';
import { createReportingCenter } from './reporting-center.js';
import { buildReportData } from './reporting-data.js';
import { PAGED_COLLECTIONS, PAGED_LEDGERS, pageLedger } from './ux-performance.js';
import { companyIdentity, financeAsset, financialDate, reportFilter } from './refinements.js';
import { createFieldService } from './field.js';
import { quoteMinimum } from './analytics.js';
import { createEconomics } from './economics.js';
import { writeKeys, writeLocks } from './write-locks.js';
import { createFleetImport } from './fleet-import.js';
import { createLedger } from './ledger.js';
import { createMaintenanceService } from './maintenance-service.js';
import { createOperationGuard } from './operation-guard.js';
import { createOverview } from './overview.js';
import { createSchedule } from './schedule.js';
import { createTrackingService } from './tracking.js';
import { createCommercialServices } from './commercial.js';
import { createVehicleService } from './vehicles.js';
import { createFunctionalPresentation, createEntityRepository } from '../shared/core.mjs';
import { createQueries } from '../shared/query.mjs';
import { createFleetMaintenanceShellModel } from './ui.js';
import { createFleetRepositories } from './catalog.js';
import { createFleetExpense } from './finance.js';
import { createInventoryService } from './inventory.js';
import { createDocumentService } from './documents.js';
import { createSecurityService } from './security.js';
import { createTransportIntegration } from './transportes/integration.mjs';
import { createDriverWorkspace } from './driver-workspace.js';
import { createFleetAdministration } from './fleet-administration.js';
import { createOperationalServices } from './fleet-operations.js';

const rows = (records) => records.map((x) => x.payload);
// Abas da ficha do veículo: só os registros dele, sem baixar a coleção inteira.
const PAGED_ASSET_SCREENS = ['fuelings', 'tires', 'documents', 'work-orders', 'checklists'];
const AUTOMATIC_ENTRY =
  /^(fuel:|maintenance:|commercial-income:|commercial-cost:|equipment-maintenance:|freight-income:|obligation:|rental:)/;

/** Composição dos serviços em telas. Regras de negócio ficam nos módulos importados acima. */
export function createFleetMaintenancePresentation({
  persistence,
  localRuntime = null,
  recovery = null,
  capabilities = [],
  trackingApi,
} = {}) {
  const queries = createQueries(persistence),
    fleet = createFleetRepositories(persistence),
    checklists = createEntityRepository(persistence, { collection: 'fleet-maintenance.checklists' }),
    finance = createEntityRepository(persistence, { collection: 'fleet-maintenance.finance' }),
    payments = createEntityRepository(persistence, { collection: 'finance.payments' }),
    companyRepo = createEntityRepository(persistence, { collection: 'fleet-maintenance.company' }),
    inventory = createInventoryService(persistence),
    documents = createDocumentService(persistence),
    security = createSecurityService(persistence);
  const getCompany = async () => (await companyRepo.get('company'))?.payload ?? null;
  const vehicles = createVehicleService({ persistence, fleet }),
    { assertVehicle } = vehicles;
  const operational = createOperationalServices({ persistence, fleet, inventory, assertVehicle });
  const maintenance = createMaintenanceService({
    persistence,
    fleet,
    assertVehicle,
    verifyParts: operational.verifyParts,
  });
  const { orders, livePlanRecords } = maintenance;
  const commercial = createCommercialServices({ persistence, fleet, getCompany });
  const transport = createTransportIntegration({ persistence, fleet, finance });
  const driverWorkspace = createDriverWorkspace({ persistence, security, transport });
  const field = createFieldService({ persistence, fleet, checklists });
  const ledger = createLedger({ persistence, payments, commercial, transport });
  const { economics, reportRows } = createEconomics({ persistence, fleet, ledger, commercial, transport });
  const trackingService = createTrackingService({ persistence, fleet, security, api: trackingApi });
  const dossier = createDossierService({
    persistence,
    fleet,
    economics,
    ledger,
    livePlanRecords,
    transport,
    security,
    tracking: trackingService.screens.tracking,
  });
  const reporting = createReportingCenter({
    persistence,
    getCompany,
    security,
    buildData: (input) =>
      buildReportData({
        input,
        reportRows,
        ledger,
        economics,
        persistence,
        commercial,
        transport,
        operational,
        livePlanRecords,
      }),
  });
  /** Lançamentos dentro do veículo e do período pedidos pela tela. */
  async function scopedEntries(read, context) {
    const scope = reportFilter(context);
    return (await read(scope)).filter(
      (x) => scope.vehicle(financeAsset(x.payload)) && scope.date(financialDate(x.payload)),
    );
  }
  const screens = {
    overview: createOverview({
      persistence,
      fleet,
      ledger,
      commercial,
      transport,
      field,
      livePlanRecords,
      can: (context, permission) => !context.actor || security.canAccess(context.actor.roles, permission),
    }),
    fleet: {
      kind: 'table-form',
      load: async () => ({ rows: await fleet.vehicles.list() }),
      actions: {
        save: vehicles.save,
        remove: vehicles.archive,
        purge: vehicles.purge,
        reactivate: vehicles.reactivate,
      },
    },
    readings: {
      kind: 'table-form',
      load: async (ctx = {}) => {
        const rows = await fleet.vehicles.list();
        if (!ctx.assetId) return { rows };
        if (!rows.some((r) => r.id === ctx.assetId)) throw Error('Veículo não encontrado.');
        const canGPS = ctx.actor && security.canAccess(ctx.actor.roles, 'tracking:read');
        return {
          rows,
          timeline: await meterTimeline(persistence, ctx.assetId),
          suggestion: canGPS ? await gpsMeterSuggestion(trackingApi, persistence, ctx.assetId) : null,
        };
      },
      actions: { save: vehicles.recordReading, correct: (i, { actor } = {}) => correctMeter(persistence, i, actor) },
    },
    ...maintenance.screens,
    'fleet-administration': createFleetAdministration({ persistence, assertVehicle }),
    'driver-workspace': driverWorkspace.screen,
    schedule: createSchedule({ persistence, transport }),
    inventory: {
      kind: 'inventory',
      load: () => operational.stockSnapshot(),
      actions: {
        receive: (i) => operational.applyStock(i, 'in'),
        consume: (i) => operational.applyStock(i, 'out'),
        reserve: ({ sku, quantity, ...m }) => operational.reserveStock(sku, quantity, m),
        release: ({ sku, quantity, ...m }) => inventory.release(sku, quantity, m),
      },
    },
    checklists: {
      kind: 'table-form',
      load: async () => ({ rows: await checklists.list() }),
      actions: {
        save: async (input) => {
          const { expectedVersion, ...changes } = input ?? {};
          const prior = changes.id ? await checklists.get(changes.id) : null;
          await assertVehicle(changes.assetId ?? prior?.payload.assetId);
          if (prior?.payload.fieldInspection) throw Error('Inspeção de campo é imutável. Registre uma nova inspeção.');
          if (changes.fieldInspection || changes.requestHash) throw Error('Use o painel de campo.');
          if (prior && expectedVersion != null && Number(expectedVersion) !== prior.version)
            throw new Error('Checklist alterado em outra operação. Reabra o registro.');
          return checklists.save({ ...prior?.payload, ...changes }, { expectedVersion: prior?.version ?? 0 });
        },
      },
    },
    finance: {
      kind: 'finance',
      load: async (context = {}) => ({ rows: await scopedEntries(ledger.entries, context) }),
      actions: {
        addExpense: async (i) => {
          await assertVehicle(i?.assetId);
          if (AUTOMATIC_ENTRY.test(i.id)) throw Error('Código reservado a lançamento automático.');
          return finance.save(createFleetExpense(i), { expectedVersion: 0 });
        },
      },
    },
    payables: {
      kind: 'table-form',
      load: async (context = {}) => ({ rows: await scopedEntries(ledger.payables, context) }),
      actions: { settle: ledger.settle },
    },
    analytics: { kind: 'workspace', load: economics, actions: { query: economics, quote: quoteMinimum } },
    reports: {
      kind: 'reports',
      load: async (ctx) => ({ definitions: documents.definitions, ...(await reporting.load(ctx)) }),
      actions: {
        csv: async ({ type, ...input }) => documents.buildCsv(type, await reportRows(type, input)),
        issue: async ({ type, id, ...input }, ctx) =>
          reporting.issueLegacy(
            documents.buildCsv(type, await reportRows(type, input)),
            id,
            { assetId: input.assetId ?? null, from: input.from ?? null, to: input.to ?? null },
            ctx,
          ),
        preview: reporting.preview,
        emit: reporting.emit,
        download: reporting.download,
        saveFavorite: reporting.saveFavorite,
        removeFavorite: reporting.removeFavorite,
        dossier: dossier.build,
        saveDossier: dossier.save,
        emitDossier: async (i, ctx) => {
          const format = i.format ?? 'pdf',
            mode = i.mode ?? 'executive';
          if (!['pdf', 'xlsx', 'csv'].includes(format) || !['executive', 'technical'].includes(mode))
            throw Error('Formato ou modelo inválido.');
          const data = await dossier.build(i, ctx);
          return reporting.storeDossier(
            {
              bytes: await exportDossier(data, await getCompany(), format, mode),
              format,
              mode,
              filters: { from: data.from, to: data.to, assetIds: data.vehicles.map((x) => x.vehicle.assetId) },
            },
            ctx,
          );
        },
      },
    },
    settings: {
      kind: 'settings',
      load: async (ctx = {}) => ({
        auditWrites: await persistence.auditRecords?.(ctx.audit),
        signed: await recovery?.signed?.status(),
        accounts: await security.accounts(),
        driverAssignments: await driverWorkspace.assignments(),
        audit: rows(await queries.select('security-audit', { orderBy: 'at', desc: true, limit: 50 })),
        local: { mode: 'local-first', networkRequired: false },
        company: await getCompany(),
        backups: recovery ? await recovery.listBackups() : [],
      }),
      actions: {
        signedDocument: (i, context) => recovery.signed.register(i, context),
        account: (i, { actor }) => security.changeAccount(i, actor),
        assignDriver: driverWorkspace.assign,
        saveCompany: async (i) => {
          const old = await companyRepo.get('company');
          if (i.expectedVersion != null && i.expectedVersion !== (old?.version ?? 0))
            throw Error('Configuração alterada.');
          return companyRepo.save({ ...companyIdentity(i), id: 'company' }, { expectedVersion: old?.version ?? 0 });
        },
        backup: (i = {}) => recovery.createBackup(i),
        restore: ({ id, ...o }) => recovery.restoreBackup(id, o),
      },
    },
  };
  const presentation = createFunctionalPresentation({
    shell: createFleetMaintenanceShellModel({ capabilities }),
    screens: {
      ...screens,
      ...transport.screens,
      ...operational.screens,
      ...commercial.screens,
      ...field.screens,
      ...trackingService.screens,
      'fleet-import': createFleetImport({ fleet, saveVehicle: vehicles.save, orders, finance }),
    },
    services: { security, localRuntime, recovery, getCompany },
  });
  const guard = createOperationGuard({ persistence, assertVehicle, blocked: field.blocked });
  const writes = writeLocks();
  return Object.freeze({
    ...presentation,
    async load(screen, context = {}) {
      if (context.page && Object.hasOwn(PAGED_COLLECTIONS, screen) && persistence.pageRecords) {
        const result = await persistence.pageRecords(PAGED_COLLECTIONS[screen], context.page);
        return { rows: result.rows, pagination: { total: result.total, offset: result.offset, limit: result.limit } };
      }
      if (!context.page && context.assetId && PAGED_ASSET_SCREENS.includes(screen))
        return {
          rows: await queries.select(PAGED_COLLECTIONS[screen], { where: [['assetId', 'eq', context.assetId]] }),
        };
      const result = await presentation.load(screen, context);
      return context.page && PAGED_LEDGERS.includes(screen) ? pageLedger(result.rows, context.page) : result;
    },
    action(screen, action, input, context) {
      const execute = async () => {
        await guard(screen, action, input ?? {});
        const result = await presentation.action(screen, action, input, context);
        if (context?.actor) {
          const { username, roles } = context.actor;
          await persistence.putRecord(
            'security-audit',
            crypto.randomUUID(),
            {
              username,
              roles,
              origin: context.origin ?? 'local',
              at: new Date().toISOString(),
              screen,
              action,
              target: String(input?.id ?? input?.assetId ?? input?.username ?? '').slice(0, 120),
            },
            { expectedVersion: 0 },
          );
        }
        return result;
      };
      if (
        screen === 'tracking' &&
        ['history', 'starterLog', 'orderHistory', 'export', 'searchAlerts', 'telemetryReport'].includes(action)
      )
        return execute();
      return writes(writeKeys(screen, action, input), execute);
    },
  });
}
