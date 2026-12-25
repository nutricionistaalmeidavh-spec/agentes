import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { data, inteiro, objeto } from '../nucleo/esquema.mjs';
import { falhar } from '../nucleo/erros.mjs';

const periodo = () => objeto({ de: data('Início'), ate: data('Fim') });
const conferir = ({ de, ate }) => { if (ate < de) falhar('ENTRADA_INVALIDA', 'O fim é anterior ao início.'); };

export const gerente = definirAgente({
  id: 'gerente', numero: 3, nome: 'Gerente: pergunte aos dados',
  papel: 'Responder ao dono sobre o negócio. Para "por que mudou", busque os dois períodos, compare e aponte a maior diferença. Separe fato de hipótese e termine com uma ação sugerida.',
  ferramentas: [
    ferramenta({ nome: 'painel_financeiro', descricao: 'Ano inteiro: entradas e saídas por mês, maiores despesas e DRE.', entrada: objeto({ ano: inteiro('Ano', { minimum: 2000, maximum: 2100 }) }), requer: ['financeiro.analytics'], executar: ({ ano }, { servicos }) => servicos.financeiro.analytics.getDashboardSnapshot({ year: ano }) }),
    ferramenta({ nome: 'dre', descricao: 'DRE de um período.', entrada: objeto({ de: data('Início'), ate: data('Fim'), base: { type: 'string', enum: ['realized', 'accrual'], description: 'realized = pago e recebido; accrual = competência' } }), requer: ['financeiro.analytics'],
      executar: (e, { servicos }) => { conferir(e); return servicos.financeiro.analytics.getDre({ from: e.de, to: e.ate, basis: e.base }); } }),
    ferramenta({ nome: 'vendas', descricao: 'Vendas do PDV no período: total, ticket médio, produtos e formas de pagamento.', entrada: periodo(), requer: ['pdv.relatorios'], executar: (e, { servicos }) => { conferir(e); return servicos.pdv.relatorios.buildSalesSummary({ from: e.de, to: e.ate }); } }),
    ferramenta({ nome: 'estoque', descricao: 'Posição e valor do estoque do PDV.', entrada: objeto(), requer: ['pdv.relatorios'], executar: (_, { servicos }) => servicos.pdv.relatorios.buildInventorySummary() }),
    ferramenta({ nome: 'obras', descricao: 'Painel das obras: contratos, medições, custo contra orçado e obras que pedem atenção.', entrada: objeto({ mes: { type: 'string', description: 'AAAA-MM', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' } }), requer: ['obra.painel'], executar: ({ mes }, { servicos }) => servicos.obra.painel({ competencia: mes }) }),
  ],
});
