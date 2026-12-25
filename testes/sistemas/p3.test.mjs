import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { bancada, dono } from '../apoio.mjs';
import * as sistemas from '../../src/sistemas.mjs';
import { AGENTES } from '../../src/index.mjs';
import { saveToken } from '../../sistemas/MercadoLivre/cloudflare/src/repository.mjs';
import { createEmptySnapshot, addCustomer, addVehicle } from '../../sistemas/locadoracarros/src/domain/rental.mjs';
import { createClient } from '../../sistemas/sistema-barbearia/apps/server/src/clients.mjs';
import { createBarber, createService } from '../../sistemas/sistema-barbearia/apps/server/src/catalog.mjs';
const A = Object.fromEntries(AGENTES.map((a) => [a.numero, a]));
function loja(t) {
  const pdv = sistemas.pdv({ usuarioId: 'u1', now: () => '2026-12-25T15:00:00.000Z' }), r = pdv.runtime, ator = { userId: 'u1', profileId: 'profile-manager', terminalId: 'T1' }; t.after(() => r.close());
  r.catalog.createUser({ id: 'u1', username: 'gerente', name: 'Gerente', profileId: 'profile-manager', password: 'senha-forte-123' }, ator);
  r.catalog.upsertSupplier({ id: 's1', name: 'Fornecedor' }, ator);
  r.catalog.upsertProduct({ id: 'p1', name: 'Marmita', salePriceCents: 2500, costCents: 900, trackStock: true, minimumStock: 5, menuEnabled: true }, ator);
  r.inventory.move({ productId: 'p1', type: 'opening', quantityDelta: 2 }, ator);
  return { ...pdv, ator };
}
test('13 Loja: sugere, e o pedido nasce em rascunho', async (t) => {
  const pdv = loja(t), b = bancada(A[13], { pdv }); assert.equal((await b.usar('estoque_baixo')).length, 1); assert.equal((await b.usar('fornecedores'))[0].fornecedorId, 's1');
  const s = await b.usar('sugestao_de_compra', { diasDeVenda: 30, cobertura: 15, prazoEntrega: 5 }); assert.equal(s.itens[0].comprar, 3); assert.equal(s.totalEstimadoCentavos, 2700);
  const r = await b.aprovarEExecutar(await b.usar('criar_pedido_de_compra', { fornecedorId: 's1', itens: [{ produtoId: 'p1', quantidade: 3, custoCentavos: 900 }] })); assert.equal(r.status, 'concluida', JSON.stringify(r.erro)); assert.equal(pdv.compras.getPurchaseOrder(r.resultado.id).status, 'DRAFT');
});
test('14 Restaurante: preço vem do cardápio, nunca da IA', async (t) => {
  const pdv = loja(t); const adm = { userId: 'adm', profileId: 'profile-administrator', terminalId: 'T1' }; pdv.runtime.catalog.createUser({ id: 'adm', username: 'adm', name: 'Adm', profileId: 'profile-administrator', password: 'senha-forte-123' }, adm); pdv.runtime.modules.setEnabled('FOOD', true, adm); pdv.runtime.kitchen.configureProductRoute('p1', { mode: 'DIRECT' }, adm); const b = bancada(A[14], { pdv }); assert.equal((await b.usar('cardapio'))[0].precoCentavos, 2500);
  const e = { cliente: 'Ana', telefone: '16988881234', tipo: 'DELIVERY', endereco: { rua: 'Rua A', numero: '10', bairro: 'Centro' }, itens: [{ produtoId: 'p1', quantidade: 2 }] };
  await assert.rejects(b.usar('registrar_pedido', { ...e, itens: [{ produtoId: 'p1', quantidade: 2, preco: 1 }] })); await assert.rejects(b.usar('registrar_pedido', { cliente: e.cliente, tipo: e.tipo, itens: e.itens }), /endereço/);
  const p = await b.usar('registrar_pedido', e); assert.match(p.resumo, /50,00/); const r = await b.aprovarEExecutar(p); assert.equal(r.status, 'concluida', JSON.stringify(r.erro));
  assert.equal(r.resultado.items[0].unitPriceCents, 2500); assert.equal((await b.usar('situacao_do_pedido', { pedidoId: r.resultado.id })).status, 'NEW');
});
async function ml(t, { modo = 'production', status = 'paid', envio = 200 } = {}) {
  const db = new DatabaseSync(':memory:'), pasta = sistemas.pastaDoSistema('MercadoLivre/cloudflare/migrations'); for (const f of readdirSync(pasta).sort()) db.exec(readFileSync(`${pasta}/${f}`, 'utf8'));
  const preparar = (sql) => { let a = []; const s = { bind: (...x) => { a = x; return s; }, all: async () => ({ results: db.prepare(sql).all(...a) }), first: async () => db.prepare(sql).get(...a) ?? null, run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...a).changes) } }) }; return s; };
  const env = { DB: { prepare: preparar }, TOKEN_ENCRYPTION_KEY: 'chave-de-teste', ML_AUTOMATION_MODE: modo }; await saveToken(env, { user_id: 99, access_token: 'a', refresh_token: 'r', expires_at: Date.now() + 9e6 });
  const envios = [], original = globalThis.fetch; t.after(() => { globalThis.fetch = original; db.close(); });
  globalThis.fetch = async (u, o = {}) => { const j = (d, s = 200) => new Response(JSON.stringify(d), { status: s }); if (o.method === 'POST') { envios.push(JSON.parse(o.body)); return j({ id: 'm1' }, envio); } if (u.includes('/orders/')) return j({ id: 123, pack_id: 10, status, seller: { id: 99 }, buyer: { id: 5, first_name: 'Ana' }, payments: [{ status: status === 'paid' ? 'approved' : 'cancelled' }], order_items: [{ item: { id: 'MLB1' } }] }); if (u.includes('caps_available')) return j({ options: [{ option_id: 'OTHER', cap_available: 1 }] }); return j({ options: [{ option_id: 'OTHER', char_limit: 350 }] }); };
  return { b: bancada(A[15], { ml: await sistemas.mercadoLivre({ env, vendedorId: '99' }) }), envios };
}
const msg = { pedidoId: '123', mensagem: 'Olá! Sua compra já está liberada.' };
test('15 Pós-venda: envia uma vez, só aprovado, pelas regras da automação', async (t) => {
  const { b, envios } = await ml(t); assert.deepEqual(await b.usar('vendas_com_problema'), []); assert.equal((await b.usar('conferir_venda', { pedidoId: '123' })).apta, true);
  await assert.rejects(b.usar('enviar_mensagem', { ...msg, mensagem: 'Me chame no 16 98888-1234' }), /telefone/);
  const p = await b.usar('enviar_mensagem', msg); assert.equal(envios.length, 0); const r = await b.aprovarEExecutar(p); assert.equal(r.status, 'concluida', JSON.stringify(r.erro)); await b.usar('enviar_mensagem', msg); assert.equal(envios.length, 1);
});
test('15 Pós-venda: cancelada é recusada, modo de teste não envia e erro 500 fica incerto', async (t) => {
  const c = await ml(t, { status: 'cancelled' }); await assert.rejects(c.b.usar('enviar_mensagem', msg), /não pode receber/);
  const s = await ml(t, { modo: 'dry-run' }); assert.equal((await s.b.aprovarEExecutar(await s.b.usar('enviar_mensagem', msg))).status, 'falhou'); assert.equal(s.envios.length, 0);
  const x = await ml(t, { envio: 500 }); assert.equal((await x.b.aprovarEExecutar(await x.b.usar('enviar_mensagem', msg))).status, 'incerta'); assert.equal(x.envios.length, 1);
});
test('16 Agenda: marca na Barbearia, recusa horário ocupado e chama com aprovação', async (t) => {
  const db = await sistemas.criarBancoBarbearia(':memory:'), enviadas = []; t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=OFF"); const usuario = { id: 'u1', role: 'admin', displayName: 'Dono' };
  const corte = createService(db, usuario, { name: 'Corte', priceCents: 4500, durationMin: 30 }), rafa = createBarber(db, usuario, { name: 'Rafael', color: '#e8590c', schedule: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: 540, end: 1140 })) }), joao = createClient(db, usuario, { name: 'João', phone: '(31) 98765-4321' });
  const agenda = await sistemas.barbearia({ db, usuario, hoje: () => '2026-12-25', agora: () => new Date(2026, 11, 25, 12) }), b = bancada(A[16], { agenda, whatsapp: { sendTextMessage: async (m) => { enviadas.push(m); } } });
  assert.equal((await b.usar('buscar_cliente', { busca: 'João' }))[0].telefone, 'final 4321'); assert.equal((await b.usar('servicos_oferecidos')).length >= 1, true);
  const livres = await b.usar('horarios_livres', { profissionalId: rafa.id, dia: '2026-12-29', servicos: [corte.id] }); assert.ok(livres.horarios.length > 0); assert.equal(livres.duracaoMin, 30);
  const e = { clienteId: joao.id, profissionalId: rafa.id, dia: '2026-12-29', hora: '09:00', servicos: [corte.id] }, p1 = await b.usar('marcar_horario', e), p2 = await b.usar('marcar_horario', e);
  const r = await b.aprovarEExecutar(p1); assert.equal(r.status, 'concluida', JSON.stringify(r.erro)); assert.equal((await b.aprovarEExecutar(p2)).status, 'falhou'); assert.equal((await b.usar('agenda_do_dia', { dia: '2026-12-29' })).appointments.length, 1);
  db.prepare("UPDATE appointment SET status='done', date='2026-10-01'").run(); assert.equal((await b.usar('clientes_sumidos', { dias: 30 }))[0].nome, 'João');
  await b.aprovarEExecutar(await b.usar('chamar_cliente', { clienteId: joao.id, mensagem: 'Oi João, vamos marcar?' })); assert.equal(enviadas[0].to, '+5531987654321');
});
test('17 Locadora: reserva real e conflito recusado', async () => {
  let dados = addVehicle(addCustomer(createEmptySnapshot(), { name: 'Ana', document: '12345678909', phone: '16988881234', license: '12345678900', licenseExpiresAt: '2030-01-01' }, 'u'), { model: 'Onix', plate: 'ABC1D23', year: 2024, dailyRate: 150, mileage: 0 }, 'u'), revisao = 1;
  const l = await sistemas.locadora({ usuarioId: 'u', ler: async () => ({ dados, revisao }), gravar: async (d, r) => { if (r !== revisao) throw new Error('mudou'); dados = d; revisao++; return { revisao }; } }), b = bancada(A[17], { locadora: l });
  const per = { retirada: '2027-01-05T09:00:00-03:00', devolucao: '2027-01-08T09:00:00-03:00' }; assert.equal((await b.usar('veiculos_disponiveis', per)).veiculos.length, 1); await b.usar('alertas_da_locadora'); await b.usar('inadimplencia');
  const e = { veiculoId: dados.vehicles[0].id, clienteId: dados.customers[0].id, ...per, diariaCentavos: 15000 }, p = await b.usar('reservar_veiculo', e); assert.match(p.resumo, /450,00/);
  const r = await b.aprovarEExecutar(p); assert.equal(r.status, 'concluida', JSON.stringify(r.erro)); assert.equal(dados.rentals.length, 1); assert.equal((await b.usar('veiculos_disponiveis', per)).veiculos.length, 0); await assert.rejects(b.usar('reservar_veiculo', e), /já está reservado/);
});
