import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { inteiro, lista, numero, objeto, texto } from '../nucleo/esquema.mjs';
import { exigir } from './comum.mjs';

const nomeDe = ({ servicos: { almoxarifado: a } }, id) => exigir(a.repositorio.getProduct(id), `Material ${id} não encontrado.`).name;
export const comprasEstoque = definirAgente({
  id: 'compras', numero: 6, nome: 'Compras e Estoque',
  papel: 'Evitar falta e excesso no almoxarifado: mostrar o que repor, o que está parado e o que se perdeu, e preparar solicitações de compra.',
  ferramentas: [
    ferramenta({ nome: 'o_que_repor', descricao: 'Sugestão de reposição pelo consumo real, já descontando reservas.', entrada: objeto({ dias: inteiro('Período de consumo analisado', { minimum: 7, maximum: 365 }), seguranca: inteiro('Dias de segurança', { minimum: 0, maximum: 90 }) }), requer: ['almoxarifado.custos'],
      executar: (e, { servicos }) => servicos.almoxarifado.custos.advancedReplenishmentSuggestions({ days: e.dias, safetyDays: e.seguranca }) }),
    ferramenta({ nome: 'curva_abc', descricao: 'Materiais que mais pesam no consumo.', entrada: objeto(), requer: ['almoxarifado.analises'], executar: (_, { servicos }) => servicos.almoxarifado.analises.abc() }),
    ferramenta({ nome: 'material_parado', descricao: 'Materiais sem movimento há tantos dias.', entrada: objeto({ dias: inteiro('Dias sem movimento', { minimum: 1, maximum: 3650 }) }), requer: ['almoxarifado.analises'], executar: ({ dias }, { servicos }) => servicos.almoxarifado.analises.noMovement({ days: dias }) }),
    ferramenta({ nome: 'perdas', descricao: 'Perdas e avarias registradas, com valor.', entrada: objeto(), requer: ['almoxarifado.analises'], executar: (_, { servicos }) => servicos.almoxarifado.analises.losses() }),
    ferramenta({ nome: 'solicitar_compra', descricao: 'Abre uma solicitação de compra. Cotação e pedido seguem o fluxo do Almoxarifado.', risco: 'escrita', requer: ['almoxarifado.compras', 'almoxarifado.repositorio', 'almoxarifado.usuarioId'],
      entrada: objeto({ depositoId: texto('Depósito'), itens: lista(objeto({ materialId: texto('Material'), quantidade: numero('Quantidade', { minimum: 0.001 }) })), motivo: texto('Motivo') }),
      conferir: (e, ctx) => { exigir(ctx.servicos.almoxarifado.repositorio.getWarehouse(e.depositoId), 'Depósito não encontrado.'); e.itens.forEach((i) => nomeDe(ctx, i.materialId)); },
      resumo: (e, ctx) => `Solicitar compra: ${e.itens.map((i) => `${i.quantidade} de ${nomeDe(ctx, i.materialId)}`).join('; ')}`,
      executar: (e, { servicos: { almoxarifado: a } }) => a.compras.createRequest({ warehouseId: e.depositoId, items: e.itens.map((i) => ({ productId: i.materialId, quantity: i.quantidade })), requestedBy: a.usuarioId, notes: e.motivo }) }),
  ],
});
