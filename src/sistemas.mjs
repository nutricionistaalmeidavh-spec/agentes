/**
 * Liga os agentes às regras copiadas em `sistemas/`. Tudo roda daqui; nenhum outro repositório é necessário.
 * Cada função recebe o banco do sistema e devolve os serviços que os agentes esperam.
 * Quem cria e migra o banco é o próprio sistema. `criarBanco*` existe para banco novo e testes.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { SaxesParser } from 'saxes';
import * as contratos from './conectores/index.mjs';

const requerer = createRequire(import.meta.url);
export const pastaDoSistema = (...p) => fileURLToPath(new URL(['../sistemas', ...p].join('/'), import.meta.url));
const fin = (n) => requerer(pastaDoSistema('sistemafinanceiro/electron/services', n));

export function criarBancoFinanceiro({ pasta, abrirBanco }) {
  const s = new (fin('database.cjs').DatabaseService)({ dataDir: pasta, migrationsDir: pastaDoSistema('sistemafinanceiro/database/migrations'), databaseFactory: abrirBanco });
  s.open();
  return { db: s.connection(), fechar: () => s.close() };
}
export function financeiro({ db, now = () => new Date().toISOString() }) {
  const finance = fin('finance-service.cjs').createFinanceService({ db, now }), cashflow = fin('cashflow-service.cjs').createCashflowService({ db, now }), recurrence = fin('recurrence-service.cjs').createRecurrenceService({ db, finance, now });
  return {
    finance, cashflow, recurrence,
    analytics: fin('analytics-service.cjs').createAnalyticsService({ db, finance, cashflow, now }),
    alerts: fin('alert-service.cjs').createAlertService({ db, finance, cashflow, now }),
    registry: fin('registry-service.cjs').createRegistryService({ db, now }),
    planning: fin('planning-service.cjs').createPlanningService({ db, cashflow, finance, recurrence, now }),
    statementImport: fin('statement-import-service.cjs').createStatementImportService({ db, finance, now, domainLoader: () => import('../sistemas/utilidades/modules/artisys-finance-domain/src/index.mjs') }),
  };
}

export async function criarBancoCrm(caminho) {
  return (await import('../sistemas/WppProspector/apps/server/src/shared/persistence/sqlite/open-database.mjs')).openDatabase(caminho);
}
export async function crm({ db, relogio }) {
  return new (await import('../sistemas/WppProspector/apps/server/src/crm/crm-store.mjs')).CrmStore(db, relogio);
}

/** Abre o PDV completo no caminho dado, com as migrações desta cópia. `usuarioId` precisa existir no PDV. */
export function pdv({ usuarioId, terminalId = 'AGENTES', runtime = null, ...opcoes }) {
  const r = runtime ?? requerer(pastaDoSistema('PDV-ARTISYS/js/core/pdv-runtime.js')).createPdvRuntime(opcoes);
  return { runtime: r, catalogo: r.catalog, estoque: r.inventory, compras: r.procurement, relatorios: r.reports, entregas: r.delivery, ator: { userId: usuarioId, profileId: r.catalog.listUsers?.().find((u) => u.id === usuarioId)?.profileId, terminalId } };
}

export async function almoxarifado({ repositorio, usuarioId, now, idFactory }) {
  const d = '../sistemas/Almoxarifado/src/domain';
  const [{ createStockService }, { createPurchasingService }, { createCostService }, { createAnalyticsService }] = await Promise.all([import(`${d}/stock/stock-service.mjs`), import(`${d}/purchasing/purchasing-service.mjs`), import(`${d}/costs/cost-service.mjs`), import(`${d}/analytics/analytics-service.mjs`)]);
  const o = { repository: repositorio, ...(now ? { now } : {}), ...(idFactory ? { idFactory } : {}) }, estoque = createStockService(o);
  return { repositorio, usuarioId, estoque, compras: createPurchasingService({ ...o, stock: estoque }), custos: createCostService(o), analises: createAnalyticsService(o) };
}

export async function obra({ db = null, ia = null, gravarRascunhoDiario = null }) {
  const [{ default: dominio }, { default: notas }, xml, voz] = await Promise.all([import('../sistemas/OBRANAMAOCOMERCIAL/packages/domain-core/index.cjs'), import('../sistemas/OBRANAMAOCOMERCIAL/packages/domain-core/received-notes.cjs'), import('../sistemas/OBRANAMAOCOMERCIAL/packages/domain-core/nfe-xml.mjs'), import('../sistemas/OBRANAMAOCOMERCIAL/apps/web/backend/field-voice.mjs')]);
  return contratos.conectarObra({ db, dominio: { ...dominio, ...notas }, lerXml: (t) => xml.parseNfeXml(t, SaxesParser), voz: ia ? voz : null, ia, gravarRascunhoDiario });
}

/** `dados` lê do sistema: modelos, quantitativos, tabelaDePrecos, financeiroDaObra, etapas e gravarPendencia. */
export async function bim({ dados, python }) {
  const b = '../sistemas/CompatibilizaBIM/src', partes = await Promise.all(['bim/compatibility', 'bim/explanation', 'domain/workProgress', 'domain/financialReconciliation'].map((n) => import(`${b}/${n}.js`)));
  return { ...dados, regras: Object.assign({}, ...partes), orcar: contratos.orcadorBim({ raiz: pastaDoSistema('CompatibilizaBIM'), python }) };
}

export async function frota({ persistencia, capacidades, contexto }) {
  const [{ createFleetMaintenancePresentation }, regras] = await Promise.all([import('../sistemas/frota-e-manutencao/src/presentation.js'), import('../sistemas/frota-e-manutencao/src/analytics.js')]);
  return contratos.conectarFrota({ apresentacao: createFleetMaintenancePresentation({ persistence: persistencia, ...(capacidades ? { capabilities: capacidades } : {}) }), persistencia, regras, contexto });
}

export async function mercadoLivre({ env, vendedorId }) {
  const m = await Promise.all(['mercadolivre', 'automation', 'alerts', 'repository'].map((n) => import(`../sistemas/MercadoLivre/cloudflare/src/${n}.mjs`)));
  return contratos.conectarMercadoLivre({ env, vendedorId, modulos: { mercadolivre: m[0], automacao: m[1], alertas: m[2], repositorio: m[3] } });
}

const bar = (n) => import(`../sistemas/sistema-barbearia/apps/server/src/${n}.mjs`);
export const criarBancoBarbearia = async (caminho) => (await bar('db')).openDatabase(caminho);
export async function barbearia({ db, usuario, hoje, agora }) {
  const [agenda, clientes, catalogo, comandos] = await Promise.all(['agenda', 'clients', 'catalog', 'commands'].map(bar));
  return contratos.conectarBarbearia({ db, usuario, hoje, agora, modulos: { agenda, clientes, catalogo, comandos } });
}

/** `ler()` devolve {dados, revisao}; `gravar(dados, revisao)` recusa se a revisão mudou. */
export async function locadora({ ler, gravar, usuarioId }) {
  const partes = await Promise.all(['rental', 'commercial', 'alerts'].map((n) => import(`../sistemas/locadoracarros/src/domain/${n}.mjs`)));
  return { ler, gravar, usuarioId, regras: Object.assign({}, ...partes) };
}
