import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { data, inteiro, lista, numero, objeto, texto } from '../nucleo/esquema.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { reais } from '../nucleo/dinheiro.mjs';
import { sugerirCompra } from '../calculo/reposicao.mjs';
import { exigir } from './comum.mjs';

const produto = ({ servicos }, id) => { const p = exigir(servicos.pdv.catalogo.getProduct(id), `Produto ${id} não encontrado.`); return p.active === false ? falhar('INATIVO', `${p.name} está inativo.`) : p; };
const diaAntes = (hoje, n) => new Date(Date.parse(`${hoje}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

export const compradorLoja = definirAgente({
  id: 'loja', numero: 13, nome: 'Comprador da Loja',
  papel: 'Dizer o que comprar, quanto e por quê, e apontar produto parado ou com margem baixa. O pedido nasce como rascunho no PDV. Se a sugestão não tiver custo cadastrado, avise.',
  ferramentas: [
    ferramenta({ nome: 'estoque_baixo', descricao: 'Produtos no mínimo ou abaixo.', entrada: objeto(), requer: ['pdv.estoque'], executar: (_, { servicos }) => servicos.pdv.estoque.listLowStock() }),
    ferramenta({ nome: 'sugestao_de_compra', descricao: 'Quanto comprar de cada produto pela venda real, descontando saldo e pedidos a caminho.', entrada: objeto({ diasDeVenda: inteiro('Dias de venda analisados', { minimum: 7, maximum: 180 }), cobertura: inteiro('Dias que a compra deve durar', { minimum: 1, maximum: 120 }), prazoEntrega: inteiro('Dias para o fornecedor entregar', { minimum: 0, maximum: 90 }) }), requer: ['pdv.estoque', 'pdv.relatorios', 'pdv.compras'],
      executar: (e, { servicos: { pdv }, hoje }) => {
        const de = diaAntes(hoje(), e.diasDeVenda), ate = diaAntes(hoje(), 1), v = pdv.relatorios.buildSalesSummary({ from: de, to: ate });
        const pedidos = ['ORDERED', 'PARTIALLY_RECEIVED'].flatMap((status) => pdv.compras.listPurchaseOrders({ status })).flatMap((p) => p.items.map((i) => ({ productId: i.productId, pendente: Math.max(0, i.quantity - (i.receivedQuantity ?? 0)) })));
        const itens = sugerirCompra({ saldos: pdv.estoque.listBalances({ aggregate: true }).filter((s) => s.trackStock !== false && s.trackStock !== 0), vendas: (v.products ?? []).map((p) => ({ productId: p.productId, quantidade: p.netQuantity ?? p.quantity })), pedidosAbertos: pedidos, dias: e.diasDeVenda, cobertura: e.cobertura, prazoEntrega: e.prazoEntrega });
        return { periodo: { de, ate }, itens, totalEstimadoCentavos: itens.reduce((s, i) => s + (i.custoEstimadoCentavos ?? 0), 0), semCusto: itens.filter((i) => i.custoEstimadoCentavos == null).map((i) => i.nome), observacao: 'Não considera data comemorativa nem promoção futura.' };
      } }),
    ferramenta({ nome: 'fornecedores', descricao: 'Fornecedores cadastrados.', entrada: objeto(), requer: ['pdv.catalogo'], executar: (_, { servicos }) => servicos.pdv.catalogo.listSuppliers().map((f) => ({ fornecedorId: f.id, nome: f.name })) }),
    ferramenta({ nome: 'criar_pedido_de_compra', descricao: 'Cria um pedido de compra em rascunho. Não envia ao fornecedor.', risco: 'escrita', requer: ['pdv.compras', 'pdv.catalogo', 'pdv.ator'],
      entrada: objeto({ fornecedorId: texto('Fornecedor'), itens: lista(objeto({ produtoId: texto('Produto'), quantidade: numero('Quantidade', { minimum: 0.001 }), custoCentavos: inteiro('Custo unitário em centavos', { minimum: 0 }) })), previsao: data('Previsão de entrega') }, ['previsao']),
      conferir: (e, ctx) => { exigir(ctx.servicos.pdv.catalogo.listSuppliers().find((f) => f.id === e.fornecedorId), 'Fornecedor não encontrado.'); e.itens.forEach((i) => produto(ctx, i.produtoId)); },
      resumo: (e, ctx) => `Pedido de compra em rascunho para ${ctx.servicos.pdv.catalogo.listSuppliers().find((f) => f.id === e.fornecedorId).name}, ${reais(e.itens.reduce((s, i) => s + Math.round(i.quantidade * i.custoCentavos), 0))}: ${e.itens.map((i) => `${i.quantidade}x ${produto(ctx, i.produtoId).name}`).join(', ')}`,
      executar: (e, { servicos: { pdv }, comandoId }) => pdv.compras.createPurchaseOrder({ id: `po-${comandoId}`, supplierId: e.fornecedorId, expectedAt: e.previsao, notes: 'Sugerido pelo agente', items: e.itens.map((i) => ({ productId: i.produtoId, quantity: i.quantidade, unitCostCents: i.custoCentavos })) }, pdv.ator) }),
  ],
});

export const pedidosRestaurante = definirAgente({
  id: 'restaurante', numero: 14, nome: 'Pedidos de Restaurante',
  papel: 'Transformar a mensagem do cliente em pedido. Use só itens do cardápio; se houver dúvida sobre item, tamanho, quantidade, endereço ou pagamento, pergunte. O preço é sempre o do sistema.',
  ferramentas: [
    ferramenta({ nome: 'cardapio', descricao: 'Itens à venda com preço.', entrada: objeto(), requer: ['pdv.catalogo'], executar: (_, { servicos }) => servicos.pdv.catalogo.listProducts().filter((p) => p.active !== false && p.menuEnabled).map((p) => ({ produtoId: p.id, nome: p.name, categoria: p.categoryName, precoCentavos: p.salePriceCents })) }),
    ferramenta({ nome: 'situacao_do_pedido', descricao: 'Situação de um pedido de entrega ou retirada.', entrada: objeto({ pedidoId: texto('Pedido') }), requer: ['pdv.entregas'], executar: ({ pedidoId }, { servicos }) => { const p = servicos.pdv.entregas.get(pedidoId); return { pedidoId: p.id, status: p.status, previsao: p.manualEta ?? null }; } }),
    ferramenta({ nome: 'registrar_pedido', descricao: 'Registra o pedido na cozinha. O preço vem do cadastro.', risco: 'escrita', requer: ['pdv.entregas', 'pdv.catalogo', 'pdv.ator'],
      entrada: objeto({ cliente: texto('Nome', { maxLength: 120 }), telefone: texto('Telefone', { maxLength: 30 }), tipo: { type: 'string', enum: ['DELIVERY', 'PICKUP'], description: 'Entrega ou retirada' },
        endereco: objeto({ rua: texto('Rua'), numero: texto('Número', { maxLength: 20 }), bairro: texto('Bairro'), complemento: texto('Complemento e referência') }, ['complemento']), itens: lista(objeto({ produtoId: texto('Produto'), quantidade: inteiro('Quantidade', { minimum: 1, maximum: 200 }), observacao: texto('Observação') }, ['observacao']), { maxItems: 60 }) }, ['endereco', 'telefone']),
      conferir: (e, ctx) => { if (e.tipo === 'DELIVERY' && !e.endereco) falhar('ENTRADA_INVALIDA', 'Falta o endereço de entrega.'); for (const i of e.itens) if (!produto(ctx, i.produtoId).menuEnabled) falhar('FORA_DO_CARDAPIO', `${produto(ctx, i.produtoId).name} não está no cardápio.`); },
      resumo: (e, ctx) => `Pedido de ${e.cliente} (${e.tipo === 'DELIVERY' ? `entrega: ${e.endereco.rua}, ${e.endereco.numero}, ${e.endereco.bairro}` : 'retirada'}): ${e.itens.map((i) => `${i.quantidade}x ${produto(ctx, i.produtoId).name}${i.observacao ? ` (${i.observacao})` : ''}`).join(', ')}. Itens: ${reais(e.itens.reduce((s, i) => s + i.quantidade * produto(ctx, i.produtoId).salePriceCents, 0))}, sem taxa de entrega`,
      executar: (e, { servicos: { pdv }, comandoId }) => pdv.entregas.create({ id: `ag-${comandoId}`, customerName: e.cliente, phone: e.telefone, fulfillmentType: e.tipo, address: e.endereco && { street: e.endereco.rua, number: e.endereco.numero, neighborhood: e.endereco.bairro, complement: e.endereco.complemento ?? '' }, items: e.itens.map((i) => ({ productId: i.produtoId, quantity: i.quantidade, note: i.observacao })) }, pdv.ator) }),
  ],
});
