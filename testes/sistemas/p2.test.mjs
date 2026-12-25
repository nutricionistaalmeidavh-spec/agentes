import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bancada } from '../apoio.mjs';
import * as sistemas from '../../src/sistemas.mjs';
import { AGENTES } from '../../src/index.mjs';
import { conectarCampo } from '../../src/conectores/index.mjs';
import { createMemoryStockRepository } from '../../sistemas/Almoxarifado/src/domain/stock/repository.mjs';
import { criarModeloBim } from '../../sistemas/CompatibilizaBIM/src/bim/compatibility.js';
import { openProductPersistence } from '../../sistemas/frota-e-manutencao/shared/persistence-node.mjs';
import { createFleetMaintenancePresentation } from '../../sistemas/frota-e-manutencao/src/presentation.js';
const A = Object.fromEntries(AGENTES.map((a) => [a.numero, a]));

test('5 Diário: organiza o relato com a regra da Obra e grava rascunho só aprovado', async () => {
  const gravados = [], ia = { run: async (_, e) => e.audio ? { text: 'Concretamos a laje' } : { response: { note: 'Laje concretada', occurrences: [{ text: 'Chuva à tarde' }], issues: [] } } };
  const obra = await sistemas.obra({ ia, gravarRascunhoDiario: async (d) => { gravados.push(d); return { id: 1 }; } }), b = bancada(A[5], { obra });
  const r = await b.usar('organizar_relato', { relato: 'Concretamos a laje, choveu à tarde' }); assert.equal(r.note, 'Laje concretada'); assert.equal(r.occurrences.length, 1);
  assert.match((await b.usar('transcrever_audio', { audioBase64: 'A'.repeat(4000), tipo: 'audio/ogg' })).texto, /laje/);
  const p = await b.usar('gravar_diario', { obraId: 7, data: '2026-12-24', nota: r.note, ocorrencias: ['Chuva à tarde'], pendencias: [] }); assert.equal(gravados.length, 0);
  assert.equal((await b.aprovarEExecutar(p)).status, 'concluida'); assert.equal(gravados.length, 1);
});
test('6 Compras: solicitação nasce no Almoxarifado', async () => {
  const repositorio = createMemoryStockRepository({ suppliers: [], products: [{ id: 'p1', sku: 'P1', name: 'Tubo', unit: 'un', active: true, minimumStock: 5 }], warehouses: [{ id: 'w1', code: 'A', name: 'Principal', active: true }], users: [{ id: 'u1', name: 'Ana', login: 'ana', role: 'ADMIN', active: true }] });
  const a = await sistemas.almoxarifado({ repositorio, usuarioId: 'u1' }), b = bancada(A[6], { almoxarifado: a });
  for (const [f, e] of [['o_que_repor', { dias: 30, seguranca: 5 }], ['curva_abc', {}], ['material_parado', { dias: 30 }], ['perdas', {}]]) assert.ok(await b.usar(f, e));
  const e = { depositoId: 'w1', itens: [{ materialId: 'p1', quantidade: 10 }], motivo: 'Reposição' };
  await assert.rejects(b.usar('solicitar_compra', { ...e, itens: [{ materialId: 'nao', quantidade: 1 }] }), /não encontrado/);
  const r = await b.aprovarEExecutar(await b.usar('solicitar_compra', e)); assert.equal(r.status, 'concluida', JSON.stringify(r.erro)); assert.equal(r.resultado.items[0].quantity, 10);
});
test('7 Orçamento: calcula com o motor 5D em Python e avisa item sem preço', async () => {
  const dados = { quantitativos: async () => ({ groups: [{ discipline: 'HID', ifc_class: 'IfcPipeSegment', kind: 'length', quantity_name: 'Length', unit: 'm', value: 100, element_count: 10 }, { discipline: 'HID', ifc_class: 'IfcValve', kind: 'count', quantity_name: 'Count', unit: 'un', value: 2, element_count: 2 }] }),
    tabelaDePrecos: async () => ({ schema_version: 1, currency: 'BRL', bdi_percent: 25, compositions: [{ code: 'T1', description: 'Tubo', unit: 'm', components: [{ code: 'x', unit: 'm', coefficient: 1, unit_cost: 10 }] }], mappings: [{ composition_code: 'T1', ifc_class: 'IfcPipeSegment', quantity_kind: 'length' }] }),
    financeiroDaObra: async () => ({ entries: [{ obra_id: 'o1', tipo: 'receita', valor: 1000, status: 'recebido' }] }), etapas: async () => [{ percentual_concluido: 50, percentual_peso: 1 }, { percentual_concluido: 100, percentual_peso: 1 }] };
  const b = bancada(A[7], { bim: await sistemas.bim({ dados }) }), r = await b.usar('orcar_projeto', { projetoId: 'x' });
  assert.equal(r.total_cost, 1250); assert.equal(r.completo, false);
  assert.equal((await b.usar('financeiro_da_obra', { obraId: 'o1' })).receitasRecebidas, 1000); assert.equal((await b.usar('avanco_fisico', { obraId: 'o1' })).value, 75);
});
test('8 Compatibilização: acha o conflito e registra a pendência uma vez', async () => {
  const caixa = (id, x) => ({ globalId: id, ifcClass: 'IfcPipeSegment', bbox: { min: [x, 0, 0], max: [x + 1, 1, 1] } }), pend = [];
  const modelos = [criarModeloBim({ id: 'h', nome: 'Hidráulica', elementos: [caixa('H1', 0)] }), criarModeloBim({ id: 'e', nome: 'Estrutura', elementos: [caixa('E1', 0.5), caixa('E2', 9)] })];
  const b = bancada(A[8], { bim: { ...(await sistemas.bim({ dados: { modelos: async () => modelos } })), gravarPendencia: async (p) => { pend.push(p); return { id: 1 }; } } });
  if (b.agente.ferramentas.includes('listar_modelos')) assert.equal((await b.usar('listar_modelos', { projetoId: 'x' })).length, 2); else assert.fail('listar_modelos indisponível');
  const r = await b.usar('verificar_conflitos', { projetoId: 'x', modeloA: 'h', modeloB: 'e', modo: 'intersection' }); assert.equal(r.total, 1); assert.equal(r.mostrados[0].elementoB, 'E1');
  const e = { obraId: 'o', titulo: 'Tubo na viga', descricao: 'Rever', elementoA: 'H1', elementoB: 'E1' }; await b.aprovarEExecutar(await b.usar('registrar_pendencia', e));
  await assert.rejects(b.usar('registrar_pendencia', { ...e, elementoA: 'E1', elementoB: 'H1' }), /Já existe/); assert.equal(pend.length, 1);
});
async function frota(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'frota-')), db = await openProductPersistence({ dbPath: path.join(dir, 'f.sqlite'), productId: 'fleet-maintenance' });
  t.after(async () => { await db.close(); rmSync(dir, { recursive: true, force: true }); });
  const p = createFleetMaintenancePresentation({ persistence: db }); await p.action('fleet', 'save', { assetId: 'M1', plate: 'ABC1D23', odometer: 1000, hourmeter: 12 });
  return { p, f: await sistemas.frota({ persistencia: db }) };
}
test('9 Frota: custo, consumo e abastecimento fora do normal', async (t) => {
  const { p, f } = await frota(t); let km = 1000;
  for (const [i, litros] of [50, 50, 50, 50, 50, 100].entries()) { km += 500; await p.action('fuelings', 'create', { id: `F${i}`, assetId: 'M1', liters: litros, unitPriceMinor: 600, odometer: km, fullTank: true, occurredAt: `2026-11-${10 + i}T10:00:00Z` }); }
  const b = bancada(A[9], { frota: f }), c = await b.usar('custo_e_ocupacao', { de: '2026-11-01', ate: '2026-11-30' }); assert.equal(c.vehicles.length, 1); assert.ok(c.vehicles[0].expenseMinor > 0);
  const d = await b.usar('consumo_e_desvios'); assert.equal(d.desvios.length, 1); assert.equal(d.desvios[0].abastecimentoId, 'F5');
  assert.ok(await b.usar('preco_minimo', { custoCentavos: 70000, margemPercentual: 30, unidades: 100 }));
});
test('10 Manutenção: abre a OS do plano vencido e não abre outra', async (t) => {
  const { p, f } = await frota(t); await p.action('preventive-plans', 'create', { id: 'OIL', assetId: 'M1', name: 'Óleo', trigger: { metric: 'odometer', interval: 100, baseline: 800 } });
  const b = bancada(A[10], { frota: f }); assert.equal((await b.usar('preventivas'))[0].situacao.due, true);
  const r = await b.aprovarEExecutar(await b.usar('abrir_ordem_preventiva', { planoId: 'OIL', observacao: 'Trocar óleo' })); assert.equal(r.status, 'concluida', JSON.stringify(r.erro));
  assert.equal((await b.usar('ordens_abertas')).length, 1); await assert.rejects(b.usar('abrir_ordem_preventiva', { planoId: 'OIL', observacao: 'x' }), /Já existe/);
});
test('11 Despacho: usa a API do Campo e não força conflito de agenda', async () => {
  // Respostas no formato de api/rotas do Rastreio-Frota. O servidor real não roda neste teste.
  const chamadas = [], o = { id: 'o1', numero: 9, cliente_id: 'c', local_id: 'l', tipo: 'visita', prioridade: 'normal', status: 'aberta', descricao: '', dados: {}, revisao: 3, inicio_previsto: null, fim_previsto: null, tecnico_id: null };
  const pedir = async (m, c, corpo) => { chamadas.push([m, c, corpo]); if (m === 'PUT') return { ok: true }; if (c.startsWith('/api/agenda')) return { marcadas: [], semData: [o], cortada: false }; if (c === '/api/responsaveis') return { pessoas: [{ id: 't1', nome: 'Léo', perfil: 'tecnico' }, { id: 'a', nome: 'Adm', perfil: 'admin' }] }; if (c === '/api/rastreio/agora') return { pessoas: [{ id: 't1', estado: 'ao_vivo', posicao: { em: '2026-12-25T14:55:00Z', lat: -21, lng: -47 } }] }; return o; };
  const b = bancada(A[11], { campo: conectarCampo({ pedir }) }); assert.equal((await b.usar('ordens_do_dia', { dia: '2026-12-25' })).length, 1);
  const s = await b.usar('sugerir_tecnico', { ordemId: 'o1' }); assert.equal(s.tecnicos.length, 1); assert.equal(s.tecnicos[0].distanciaKm, null, 'a API ainda não devolve a posição do cliente');
  const r = await b.aprovarEExecutar(await b.usar('designar_tecnico', { ordemId: 'o1', tecnicoId: 't1', dia: '2026-12-26', hora: '09:00' })); assert.equal(r.status, 'concluida', JSON.stringify(r.erro));
  const put = chamadas.find((x) => x[0] === 'PUT')[2]; assert.equal(put.revisao, 3); assert.equal(put.inicio_previsto, '2026-12-26T12:00:00.000Z'); assert.ok(!('aceitar_conflito' in put));
});
test('12 Rotas: respeita carga, mostra o que ficou fora e grava só aprovado', async () => {
  const gravadas = [], e = (id, lat, extra = {}) => ({ id, lat, lng: -47.8, pesoKg: 100, ...extra });
  const entregas = { deposito: async () => ({ lat: -21.17, lng: -47.8 }), doDia: async () => [e('a', -21.2), e('b', -21.3), e('c', -21.25), e('d', undefined)], veiculos: async () => [{ id: 'v1', capacidadeKg: 1000 }], gravar: async (r) => { gravadas.push(r); return { ok: true }; } };
  const b = bancada(A[12], { entregas }), r = await b.usar('planejar_rotas', { dia: '2026-12-26' }); assert.equal(r.naoAtendidas[0].entregaId, 'd'); assert.equal(r.rotas.length, 1);
  const c = await b.usar('comparar_com_atual', { dia: '2026-12-26', veiculo: 'v1', sequenciaAtual: ['b', 'a', 'c'] }); assert.equal(c.comparavel, true); assert.ok(c.economiaKm >= 0);
  await assert.rejects(b.usar('gravar_rotas', { dia: '2026-12-26', rotas: [{ veiculoId: 'v1', entregas: ['a', 'a'] }] }), /repetid/);
  await b.aprovarEExecutar(await b.usar('gravar_rotas', { dia: '2026-12-26', rotas: [{ veiculoId: 'v1', entregas: ['a', 'c', 'b'] }] })); assert.equal(gravadas.length, 1);
});
