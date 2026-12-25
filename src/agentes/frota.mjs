import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { centavos, data, inteiro, numero, objeto, texto } from '../nucleo/esquema.mjs';
import { desviosDeConsumo } from '../calculo/consumo.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { exigir } from './comum.mjs';

const periodo = () => objeto({ de: data('Início'), ate: data('Fim') });
export const custoFrota = definirAgente({
  id: 'frota', numero: 9, nome: 'Custo de Frota',
  papel: 'Mostrar quanto cada veículo custa, rende e consome, e apontar o que foge do normal. Desvio de consumo é indício: pode ser tanque incompleto, km digitado errado, defeito ou rota pesada. Nunca acuse ninguém.',
  ferramentas: [
    ferramenta({ nome: 'custo_e_ocupacao', descricao: 'Receita, despesa, margem, km, custo por km e ocupação de cada veículo no período.', entrada: periodo(), requer: ['frota.economia'],
      executar: (e, { servicos }) => { if (e.ate < e.de) falhar('ENTRADA_INVALIDA', 'O fim é anterior ao início.'); return servicos.frota.economia({ from: e.de, to: e.ate }); } }),
    ferramenta({ nome: 'consumo_e_desvios', descricao: 'Km por litro e abastecimentos fora do normal do próprio veículo.', entrada: objeto({ quedaPercentual: inteiro('Queda mínima para apontar', { minimum: 5, maximum: 90 }) }, ['quedaPercentual']), requer: ['frota.consumo'],
      executar: async (e, { servicos: { frota } }) => { const medicoes = await frota.consumo(); return { ultimas: medicoes.filter((m) => m.kmPerLiter != null).slice(-50).map((m) => ({ assetId: m.assetId, data: m.occurredAt, kmPorLitro: m.kmPerLiter })), ...desviosDeConsumo(medicoes, e) }; } }),
    ferramenta({ nome: 'preco_minimo', descricao: 'Preço mínimo para atingir uma margem sobre o preço de venda.', entrada: objeto({ custoCentavos: centavos('Custo total'), margemPercentual: numero('Margem desejada', { minimum: 0, maximum: 99.99 }), unidades: numero('Km, horas ou viagens', { minimum: 0.01 }) }), requer: ['frota.precoMinimo'],
      executar: (e, { servicos }) => servicos.frota.precoMinimo({ costMinor: e.custoCentavos, marginPercent: e.margemPercentual, units: e.unidades }) }),
  ],
});

const plano = async ({ servicos: { frota } }, id) => exigir((await frota.preventivas()).find((r) => r.payload.id === id), 'Plano preventivo não encontrado.');
const abertas = async ({ servicos: { frota } }) => (await frota.ordens()).map((r) => r.payload).filter((o) => !['completed', 'cancelled'].includes(o.status));
export const manutencao = definirAgente({
  id: 'manutencao', numero: 10, nome: 'Manutenção Preventiva',
  papel: 'Avisar o que está vencido ou perto de vencer e preparar ordens de serviço. Item de segurança vencido vem primeiro.',
  ferramentas: [
    ferramenta({ nome: 'preventivas', descricao: 'Planos preventivos com situação e quanto falta.', entrada: objeto(), requer: ['frota.preventivas'],
      executar: async (_, { servicos: { frota } }) => (await frota.preventivas()).map((r) => ({ planoId: r.payload.id, veiculo: r.payload.assetId, nome: r.payload.name, situacao: r.due, ultima: r.lastCompletedAt })).sort((a, b) => Number(b.situacao.due) - Number(a.situacao.due) || a.situacao.remaining - b.situacao.remaining) }),
    ferramenta({ nome: 'ordens_abertas', descricao: 'Ordens de serviço que ainda não terminaram.', entrada: objeto(), requer: ['frota.ordens'], executar: (_, ctx) => abertas(ctx) }),
    ferramenta({ nome: 'abrir_ordem_preventiva', descricao: 'Abre a ordem de serviço de um plano preventivo.', risco: 'escrita', requer: ['frota.preventivas', 'frota.ordens', 'frota.abrirOrdem'],
      entrada: objeto({ planoId: texto('Plano'), observacao: texto('O que fazer') }),
      conferir: async (e, ctx) => { await plano(ctx, e.planoId); const o = (await abertas(ctx)).find((x) => x.sourceRef === e.planoId); if (o) falhar('JA_EXISTE', `Já existe a ordem ${o.id} aberta para este plano.`); },
      resumo: async (e, ctx) => { const p = (await plano(ctx, e.planoId)).payload; return `Abrir ordem preventiva "${p.name}" para ${p.assetId}: ${e.observacao}`; },
      executar: async (e, ctx) => { const p = (await plano(ctx, e.planoId)).payload; return ctx.servicos.frota.abrirOrdem({ id: `os-${ctx.comandoId}`, assetId: p.assetId, type: 'preventive', sourceRef: p.id, title: p.name, reportedIssue: e.observacao }); } }),
  ],
});
