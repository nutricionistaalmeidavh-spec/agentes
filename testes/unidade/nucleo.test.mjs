import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ArmazenamentoMemoria, ArmazenamentoSqlite, Executor, ErroTransitorio, ModeloClaude, Orcamento, definirAgente, ferramenta } from '../../src/index.mjs';
import { objeto, texto } from '../../src/nucleo/esquema.mjs';
import { valoresSemOrigem } from '../../src/nucleo/dinheiro.mjs';
import { telefoneE164 } from '../../src/agentes/comum.mjs';
import { bancada, dono } from '../apoio.mjs';

const robo = { id: 'ia', tipo: 'agente', permissoes: ['*'] };
for (const [nome, criar] of [['memória', () => new ArmazenamentoMemoria()], ['SQLite', () => new ArmazenamentoSqlite(new DatabaseSync(':memory:'))]]) {
  const novo = (acao, o = {}) => { const e = new Executor({ armazenamento: criar(), esperar: async () => {}, ...o }); e.registrar({ nome: 'x', risco: 'critica', ...acao }); return e; };
  const propor = (e, extra = {}) => e.propor({ id: 'c1', acao: 'x', entrada: { v: 1 }, solicitadoPor: robo, ...extra });
  test(`${nome}: nada executa sem uma pessoa aprovar`, async () => {
    let n = 0; const e = novo({ executar: async () => ++n }); await propor(e);
    await assert.rejects(e.executar({ id: 'c1', ator: dono }), /aguardando/); await assert.rejects(e.decidir({ id: 'c1', ator: robo, aprovar: true }), /Somente uma pessoa/); assert.equal(n, 0);
    await e.decidir({ id: 'c1', ator: dono, aprovar: true }); await e.executar({ id: 'c1', ator: dono }); await e.executar({ id: 'c1', ator: dono }); assert.equal(n, 1);
  });
  test(`${nome}: dois cliques ao mesmo tempo executam uma vez`, async () => {
    let n = 0; const e = novo({ executar: async () => { n++; await new Promise((r) => setTimeout(r, 5)); } }); await propor(e); await e.decidir({ id: 'c1', ator: dono, aprovar: true });
    await Promise.allSettled([1, 2, 3].map(() => e.executar({ id: 'c1', ator: dono }))); assert.equal(n, 1);
  });
  test(`${nome}: rejeitado não executa e conteúdo diferente não reaproveita o pedido`, async () => {
    const e = novo({ executar: async () => assert.fail() }); await propor(e); await assert.rejects(propor(e, { entrada: { v: 2 } }), /conteúdo diferente/);
    await e.decidir({ id: 'c1', ator: dono, aprovar: false }); await assert.rejects(e.executar({ id: 'c1', ator: dono }), /rejeitada/);
  });
  test(`${nome}: resultado desconhecido fica incerto; erro passageiro tenta de novo`, async () => {
    const a = novo({ executar: async () => { throw new Error('caiu'); } }); await propor(a); await a.decidir({ id: 'c1', ator: dono, aprovar: true }); assert.equal((await a.executar({ id: 'c1', ator: dono })).status, 'incerta');
    assert.equal((await a.resolver({ id: 'c1', ator: dono, aconteceu: true, comentario: 'vi no sistema' })).status, 'concluida');
    let n = 0; const b = novo({ executar: async () => { if (++n < 3) throw new ErroTransitorio('x', 'y'); } }); await propor(b); await b.decidir({ id: 'c1', ator: dono, aprovar: true }); assert.equal((await b.executar({ id: 'c1', ator: dono })).status, 'concluida'); assert.equal(n, 3);
  });
  test(`${nome}: limite de gasto barra chamadas simultâneas`, async () => {
    const o = new Orcamento({ armazenamento: criar(), limiteUsd: 1 }), r = await Promise.allSettled([1, 2, 3].map(() => o.reservar(400_000))); assert.equal(r.filter((x) => x.status === 'fulfilled').length, 2);
    await r.find((x) => x.status === 'fulfilled').value.acertar(1000); assert.equal((await o.situacao()).gastoUsd, 0.401);
  });
}
test('ação crítica não aceita aprovação automática', () => assert.throws(() => new Executor({ armazenamento: new ArmazenamentoMemoria(), autoAprovar: ['x'] }).registrar({ nome: 'x', risco: 'critica', executar() {} }), /crítica/));
const claude = (respostas) => { const pedidos = [], orcamento = new Orcamento({ armazenamento: new ArmazenamentoMemoria(), limiteUsd: 5 }); return { pedidos, orcamento, m: new ModeloClaude({ chave: 'segredo-x', orcamento, esperar: async () => {}, buscar: async (u, o) => { pedidos.push(o); const [s, d] = respostas.shift(); return new Response(JSON.stringify(d), { status: s }); } }) }; };
const ok = [200, { content: [{ type: 'text', text: 'oi' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 2 } }];
test('Claude: repete no 429, cobra o uso real e não expõe a chave', async () => {
  const c = claude([[429, {}], ok]); assert.equal((await c.m.conversar({ sistema: 's', mensagens: [] })).parada, 'end_turn'); assert.equal(c.pedidos.length, 2); assert.equal((await c.orcamento.situacao()).gastoUsd, 0.000002); assert.doesNotMatch(JSON.stringify(c.m), /segredo/);
});
test('Claude: pedido inválido não repete nem gasta', async () => { const c = claude([[400, { error: { type: 'invalid_request_error' } }]]); await assert.rejects(c.m.conversar({ sistema: 's', mensagens: [] }), /400/); assert.equal((await c.orcamento.situacao()).gastoUsd, 0); });

const def = definirAgente({ id: 't', numero: 99, nome: 'T', papel: 'p', ferramentas: [
  ferramenta({ nome: 'saldo', descricao: 'd', entrada: objeto(), requer: ['s'], executar: () => ({ saldoCentavos: 123456 }) }),
  ferramenta({ nome: 'enviar', descricao: 'd', risco: 'critica', entrada: objeto({ m: texto('m') }), requer: ['s'], resumo: (e) => e.m, executar: (e, { servicos }) => servicos.s.push(e.m) })] });
const falso = (...passos) => ({ vistos: [], async conversar(p) { this.vistos.push(structuredClone(p.mensagens)); return passos.shift(); } });
const usar = (name, input) => ({ parada: 'tool_use', conteudo: [{ type: 'tool_use', id: 'u1', name, input }] }), fala = (text) => ({ parada: 'end_turn', conteudo: [{ type: 'text', text }] });
test('IA: consulta, responde e só propõe a ação', async () => {
  const s = [], b = bancada(def, { s }, { modelo: falso(usar('enviar', { m: 'oi' }), fala('Proposta criada.')) }), r = await b.agente.perguntar('avise', { ator: dono }); assert.equal(s.length, 0); assert.equal(r.propostas[0].status, 'aguardando_aprovacao');
});
test('IA: valor inventado vira aviso; valor do sistema não', async () => {
  const p = async (t) => (await bancada(def, { s: [] }, { modelo: falso(usar('saldo', {}), fala(t)) }).agente.perguntar('saldo?', { ator: dono })).avisos.length; assert.equal(await p('Saldo de R$ 1.234,56.'), 0); assert.equal(await p('Saldo de R$ 9.999,00.'), 1);
});
test('IA: ferramenta inexistente ou entrada errada volta como erro para ela corrigir', async () => { const m = falso(usar('apagar', {}), fala('não deu')); await bancada(def, { s: [] }, { modelo: m }).agente.perguntar('x', { ator: dono }); assert.equal(m.vistos[1].at(-1).content[0].is_error, true); });
test('IA: resposta cortada não é tratada como resposta', async () => assert.rejects(bancada(def, { s: [] }, { modelo: falso({ parada: 'max_tokens', conteudo: [{ type: 'text', text: 'Sal' }] }) }).agente.perguntar('x', { ator: dono }), /incompleta/));
test('sem permissão de leitura não consulta', async () => assert.rejects(bancada(def, { s: [] }).agente.usar('saldo', {}, { ator: { id: 'z', tipo: 'humano', permissoes: [] } }), /Sem permissão/));
test('telefone sem DDD é recusado', () => { assert.equal(telefoneE164('98888-1234'), null); assert.equal(telefoneE164('(16) 98888-1234'), '+5516988881234'); });
test('valores aproximados são aceitos', () => assert.deepEqual(valoresSemOrigem('Cerca de R$ 50 mil', [{ v: 5012345 }]), []));
