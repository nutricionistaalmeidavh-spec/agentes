/**
 * Atualiza as cópias em `sistemas/` a partir de clones locais dos sistemas.
 *   node scripts/atualizar-sistemas.mjs <pasta com os clones> [sistema...]
 * Copia só os arquivos alcançados pelos pontos de entrada. Nunca edite `sistemas/` à mão: a próxima atualização sobrescreve.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

const FIN = 'electron/services';
const semRecurso = (nomes, motivo) => `'use strict';\n// Substituído no agentes: ${motivo}\nconst indisponivel = () => { throw new Error(${JSON.stringify(motivo)}); };\nmodule.exports = { ${nomes.map((n) => `${n}: indisponivel`).join(', ')} };\n`;
export const SISTEMAS = {
  sistemafinanceiro: { entradas: ['database', 'finance-service', 'cashflow-service', 'analytics-service', 'alert-service', 'registry-service', 'planning-service', 'recurrence-service', 'statement-import-service'].map((n) => `${FIN}/${n}.cjs`), extras: ['database/migrations'],
    trocas: { [`${FIN}/open-document-suite.cjs`]: semRecurso(['parseStatementXlsx', 'inspectStatementXlsx'], 'Extrato em XLSX só pelo Financeiro.'), [`${FIN}/open-format-service.cjs`]: semRecurso(['parseStatementOds', 'inspectStatementOds', 'parseQif'], 'Extrato em ODS ou QIF só pelo Financeiro.') } },
  utilidades: { entradas: ['modules/artisys-finance-domain/src/index.mjs'], extras: ['modules/artisys-finance-domain/LICENSE'] },
  WppProspector: { entradas: ['apps/server/src/crm/crm-store.ts', 'apps/server/src/shared/persistence/sqlite/open-database.ts'], extras: ['apps/server/src/shared/persistence/sqlite/migrations', 'LICENSE'] },
  OBRANAMAOCOMERCIAL: { entradas: ['packages/domain-core/index.cjs', 'packages/domain-core/received-notes.cjs', 'packages/domain-core/nfe-xml.mjs', 'apps/web/backend/field-voice.ts'] },
  Almoxarifado: { entradas: ['stock/repository', 'stock/stock-service', 'purchasing/purchasing-service', 'costs/cost-service', 'analytics/analytics-service'].map((n) => `src/domain/${n}.mjs`) },
  CompatibilizaBIM: { entradas: ['src/bim/compatibility.js', 'src/bim/explanation.js', 'src/domain/workProgress.js', 'src/domain/financialReconciliation.js'], extras: ['modules/compatibilizabim/__init__.py', 'modules/compatibilizabim/budget.py', 'modules/compatibilizabim/budget_cli.py'] },
  'frota-e-manutencao': { entradas: ['src/presentation.js', 'src/analytics.js', 'shared/persistence-node.mjs'] },
  'PDV-ARTISYS': { entradas: ['js/core/pdv-runtime.js'],
    trocas: { 'js/domains/printing/receipt-renderer.js': null, 'js/domains/finance/workspace-xlsx.js': null } },
  MercadoLivre: { entradas: ['automation', 'mercadolivre', 'alerts', 'repository'].map((n) => `cloudflare/src/${n}.mjs`), extras: ['cloudflare/migrations'] },
  'sistema-barbearia': { entradas: ['db', 'agenda', 'clients', 'catalog', 'commands'].map((n) => `apps/server/src/${n}.mjs`), extras: ['apps/server/migrations', 'LICENSE'] },
  locadoracarros: { entradas: ['rental', 'commercial', 'alerts'].map((n) => `src/domain/${n}.mjs`) },
};

const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"])(\.{1,2}\/[^'"\n]+)\2/gm;
const arquivo = (b) => [b, ...['.js', '.cjs', '.mjs', '.ts', '.json', '/index.js', '/index.cjs', '/index.mjs', '/index.ts'].map((x) => b + x), b.replace(/\.js$/, '.ts')].find((x) => fs.existsSync(x) && fs.statSync(x).isFile());
const destino = (f) => f.replace(/\.ts$/, '.mjs');
const nomesExportados = (s) => /module\.exports\s*=\s*\{([^}]*)\}/.exec(s)[1].split(',').map((x) => x.split(':')[0].trim()).filter(Boolean);

const [pasta, ...so] = process.argv.slice(2);
if (!pasta) { console.error('Informe a pasta com os clones.'); process.exit(2); }
const saida = path.resolve('sistemas'), origemJson = path.join(saida, 'ORIGEM.json');
const origem = fs.existsSync(origemJson) ? JSON.parse(fs.readFileSync(origemJson, 'utf8')) : {};
for (const [nome, cfg] of Object.entries(SISTEMAS)) {
  if (so.length && !so.includes(nome)) continue;
  const raiz = path.resolve(pasta, nome), alvo = path.join(saida, nome), vistos = new Map(), fila = cfg.entradas.map((e) => path.join(raiz, e));
  while (fila.length) {
    const f = fila.pop(), rel = path.relative(raiz, f);
    if (vistos.has(rel)) continue;
    if (rel.startsWith('..')) throw new Error(`${nome}: ${rel} fica fora do repositório`);
    let s = fs.readFileSync(f, 'utf8');
    if (cfg.trocas && rel in cfg.trocas) s = cfg.trocas[rel] ?? semRecurso(nomesExportados(s), `Recurso disponível só no ${nome}.`);
    else if (f.endsWith('.ts')) s = stripTypeScriptTypes(s, { mode: 'transform' });
    s = s.replace(IMPORT, (tudo, antes, aspas, esp) => {
      const r = arquivo(path.resolve(path.dirname(f), esp));
      if (!r) throw new Error(`${nome}: ${rel} importa ${esp}, que não existe`);
      fila.push(r);
      if (!r.endsWith('.ts')) return tudo;
      const novo = path.relative(path.dirname(f), destino(r)).split(path.sep).join('/');
      return `${antes}${aspas}${novo.startsWith('.') ? novo : `./${novo}`}${aspas}`;
    });
    vistos.set(rel, s);
  }
  fs.rmSync(alvo, { recursive: true, force: true });
  for (const [rel, s] of vistos) { const d = path.join(alvo, destino(rel)); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.writeFileSync(d, s); }
  for (const x of cfg.extras ?? []) fs.cpSync(path.join(raiz, x), path.join(alvo, x), { recursive: true });
  const manifesto = path.join(raiz, 'package.json'), pkg = fs.existsSync(manifesto) ? JSON.parse(fs.readFileSync(manifesto, 'utf8')) : { type: 'module' };
  fs.writeFileSync(path.join(alvo, 'package.json'), `${JSON.stringify({ private: true, type: pkg.type ?? 'commonjs' }, null, 2)}\n`);
  const arquivos = fs.readdirSync(alvo, { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => path.join(x.parentPath, x.name)).sort();
  const resumo = createHash('sha256'); for (const f of arquivos) resumo.update(path.relative(alvo, f)).update(fs.readFileSync(f));
  origem[nome] = { commit: execFileSync('git', ['-C', raiz, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), arquivos: arquivos.length, sha256: resumo.digest('hex'), ...(cfg.trocas ? { substituidos: Object.keys(cfg.trocas) } : {}) };
  console.log(`${nome}: ${arquivos.length} arquivos`);
}
fs.writeFileSync(origemJson, `${JSON.stringify(origem, null, 2)}\n`);
