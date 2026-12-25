import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bancada } from '../apoio.mjs';
import * as sistemas from '../../src/sistemas.mjs';
import { AGENTES } from '../../src/index.mjs';
const [caixa, atendimento, gerente, notas] = AGENTES;
const ator = { id: 'local-admin', role: 'ADMIN' }, now = () => '2026-12-25T15:00:00.000Z';
function financeiro(t) {
  const pasta = mkdtempSync(path.join(tmpdir(), 'fin-')), b = sistemas.criarBancoFinanceiro({ pasta, abrirBanco: (f) => new DatabaseSync(f) });
  t.after(() => { b.fechar(); rmSync(pasta, { recursive: true, force: true }); });
  const f = sistemas.financeiro({ db: b.db, now });
  return { f, conta: f.finance.createAccount({ name: 'Banco', type: 'BANK' }, ator) };
}
const receber = (f, conta, c, extra = {}) => f.finance.createEntry({ id: 'r1', kind: 'RECEIVABLE', description: 'Medição 3', amountCents: 125000, dueAt: '2026-12-10', accountId: conta.id, customerId: c.id, ...extra }, ator);

test('1 Caixa: lê o Financeiro e só cobra depois da aprovação', async (t) => {
  const { f, conta } = financeiro(t), enviadas = [];
  f.cashflow.createManualMovement({ accountId: conta.id, type: 'OPENING', amountCents: 500000, occurredAt: '2026-12-01' }, ator);
  receber(f, conta, f.registry.saveCustomer({ name: 'Construtora Alfa', phone: '(16) 98888-1234' }, ator));
  const b = bancada(caixa, { financeiro: f, whatsapp: { sendTextMessage: async (m) => { enviadas.push(m); } } });
  assert.match(JSON.stringify(await b.usar('resumo_do_caixa')), /500000/);
  const atraso = JSON.stringify(await b.usar('clientes_em_atraso')); assert.match(atraso, /125000/); assert.doesNotMatch(atraso, /98888/);
  await b.usar('projecao_do_caixa', { meses: 3 }); assert.match(JSON.stringify(await b.usar('alertas_financeiros')), /OVERDUE/);
  const pedido = { lancamentoId: 'r1', mensagem: 'Olá! A medição 3, de R$ 1.250,00, venceu em 10/12.' }, p = await b.usar('cobrar_cliente', pedido);
  assert.equal(enviadas.length, 0); assert.match(p.resumo, /Construtora Alfa/);
  assert.equal((await b.aprovarEExecutar(p)).status, 'concluida'); assert.equal(enviadas[0].to, '+5516988881234');
  assert.equal((await b.usar('cobrar_cliente', pedido)).status, 'concluida'); assert.equal(enviadas.length, 1, 'uma cobrança por dia');
});
test('1 Caixa: conta paga depois da proposta não é cobrada', async (t) => {
  const { f, conta } = financeiro(t), enviadas = []; receber(f, conta, f.registry.saveCustomer({ name: 'Beta', phone: '16988881234' }, ator));
  const b = bancada(caixa, { financeiro: f, whatsapp: { sendTextMessage: async (m) => enviadas.push(m) } }), p = await b.usar('cobrar_cliente', { lancamentoId: 'r1', mensagem: 'A conta de R$ 1.250,00 venceu.' });
  f.finance.settleEntry('r1', { accountId: conta.id, amountCents: 125000, settledAt: '2026-12-25' }, ator);
  assert.equal(f.finance.getEntry('r1').status, 'SETTLED');
  assert.equal((await b.aprovarEExecutar(p)).status, 'falhou'); assert.equal(enviadas.length, 0);
});
test('1 Caixa: extrato OFX entra uma vez só', async (t) => {
  const { f, conta } = financeiro(t), b = bancada(caixa, { financeiro: f });
  const conteudo = '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL<BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261220<TRNAMT>-50.00<FITID>A1<MEMO>Posto</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>';
  const e = { contaId: conta.id, formato: 'OFX', conteudo }, antes = await b.usar('previa_do_extrato', e); assert.equal(antes.summary.accepted, 1);
  assert.equal((await b.aprovarEExecutar(await b.usar('importar_extrato', e))).status, 'concluida');
  assert.equal((await b.usar('previa_do_extrato', e)).summary.accepted, 0);
});
test('2 Atendimento: orçamento no CRM, sem duplicar', async () => {
  const db = await sistemas.criarBancoCrm(':memory:'), crm = await sistemas.crm({ db });
  db.prepare("INSERT INTO leads(phone,display_name,company,prospecting_state,created_at,updated_at) VALUES('+5516988881234','Ana','Loja Ana','new',?,?)").run(now(), now());
  const o = crm.createOpportunity({ companyId: crm.createCompany({ name: 'Loja Ana' }).id, leadPhone: '+5516988881234', title: 'Sistema', estimatedValue: 1000 });
  const b = bancada(atendimento, { crm, whatsapp: { sendTextMessage: async () => {} } }), e = { oportunidadeId: o.id, itens: [{ descricao: 'Sistema', quantidade: 1, precoEmReais: 1500 }], observacoes: 'À vista' };
  await b.usar('funil_de_vendas'); const p = await b.usar('criar_orcamento', e); assert.equal(crm.listQuotes(10).length, 0);
  const r = await b.aprovarEExecutar(p); assert.equal(r.status, 'concluida', JSON.stringify(r.erro)); assert.equal(crm.listQuotes(10).length, 1);
  await assert.rejects(b.usar('criar_orcamento', e), /já tem orçamento/);
  await assert.rejects(b.usar('responder_cliente', { oportunidadeId: o.id, mensagem: 'Oi' }), /ainda não tem conversa/);
  assert.equal((await b.aprovarEExecutar(await b.usar('agendar_retorno', { oportunidadeId: o.id, tipo: 'CALL', assunto: 'Ligar', quando: '2026-12-28' }))).status, 'concluida'); assert.equal((await b.usar('retornos_pendentes')).length, 1);
});
test('3 Gerente: DRE do Financeiro e vendas do PDV; ferramenta sem sistema some', async (t) => {
  const { f } = financeiro(t), pdv = sistemas.pdv({ usuarioId: 'x' }); t.after(() => pdv.runtime.close());
  const b = bancada(gerente, { financeiro: f, pdv });
  for (const base of ['realized', 'accrual']) assert.ok(await b.usar('dre', { de: '2026-12-01', ate: '2026-12-31', base }));
  await b.usar('painel_financeiro', { ano: 2026 }); await b.usar('vendas', { de: '2026-12-01', ate: '2026-12-31' }); await b.usar('estoque');
  assert.ok(!b.agente.ferramentas.includes('obras'));
});
test('4 Notas: soma errada é recusada; nota certa vira conta a pagar uma vez', async (t) => {
  const { f } = financeiro(t), k = f.registry.saveCreditor({ name: 'Casa do Tubo', document: '11222333000181' }, ator), b = bancada(notas, { financeiro: f });
  assert.match(JSON.stringify(await b.usar('buscar_fornecedor', { busca: 'Tubo' })), /Casa do Tubo/);
  const nota = { credorId: k.id, numero: '0123', emissao: '2026-12-20', vencimento: '2027-01-20', itens: [{ descricao: 'Tubo 100', quantidade: 10, unitarioCentavos: 4500, totalCentavos: 45000 }], acrescimosCentavos: 2000, totalCentavos: 47000 };
  await assert.rejects(b.usar('lancar_nota', { ...nota, totalCentavos: 48000 }), /Confira o documento/);
  const r = await b.aprovarEExecutar(await b.usar('lancar_nota', nota)); assert.equal(r.status, 'concluida', JSON.stringify(r.erro));
  await assert.rejects(b.usar('lancar_nota', { ...nota, numero: '123' }), /já está lançada/);
  const l = f.finance.listEntries({ kind: 'PAYABLE' }); assert.equal(l.length, 1); assert.equal(l[0].amountCents, 47000);
});
