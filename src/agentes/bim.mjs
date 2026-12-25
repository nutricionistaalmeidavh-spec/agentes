import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { inteiro, numero, objeto, texto } from '../nucleo/esquema.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { exigir } from './comum.mjs';

export const orcamentoQuantitativo = definirAgente({
  id: 'orcamento', numero: 7, nome: 'Orçamento e Quantitativo',
  papel: 'Explicar o orçamento da obra: quantitativo, itens mais caros, o que ficou sem preço e a diferença entre previsto e gasto. Sempre avise quando houver item sem preço, porque o total fica incompleto.',
  ferramentas: [
    ferramenta({ nome: 'orcar_projeto', descricao: 'Calcula o orçamento 5D do projeto com a tabela de preços cadastrada.', entrada: objeto({ projetoId: texto('Projeto') }), requer: ['bim.quantitativos', 'bim.tabelaDePrecos', 'bim.orcar'], tempoLimiteMs: 120_000,
      executar: async ({ projetoId }, { servicos: { bim } }) => {
        const q = exigir(await bim.quantitativos(projetoId), 'O projeto não tem quantitativo extraído.'), t = exigir(await bim.tabelaDePrecos(projetoId), 'O projeto não tem tabela de preços.');
        const r = await bim.orcar(q, t);
        return { ...r, lines: r.lines?.toSorted((a, b) => (b.total_cost ?? b.final_total_cost ?? 0) - (a.total_cost ?? a.final_total_cost ?? 0)).slice(0, 40), linhasNoTotal: r.lines?.length, completo: !(r.unmatched_group_count > 0) };
      } }),
    ferramenta({ nome: 'financeiro_da_obra', descricao: 'Previsto, recebido, pago, medições aprovadas e compras pendentes da obra. Valores em reais.', entrada: objeto({ obraId: texto('Obra') }), requer: ['bim.financeiroDaObra', 'bim.regras.reconciliarFinanceiroObra'],
      executar: async ({ obraId }, { servicos: { bim } }) => bim.regras.reconciliarFinanceiroObra({ obraId, ...exigir(await bim.financeiroDaObra(obraId), 'Obra não encontrada.') }) }),
    ferramenta({ nome: 'avanco_fisico', descricao: 'Avanço físico da obra pelas etapas.', entrada: objeto({ obraId: texto('Obra') }), requer: ['bim.etapas', 'bim.regras.calculateWorkProgress'],
      executar: async ({ obraId }, { servicos: { bim } }) => bim.regras.calculateWorkProgress(exigir(await bim.etapas(obraId), 'Obra não encontrada.')) }),
  ],
});

const PESO = { high: 0, medium: 1, low: 2 };
export const compatibilizacao = definirAgente({
  id: 'compatibilizacao', numero: 8, nome: 'Compatibilização de Projetos',
  papel: 'Mostrar os conflitos entre disciplinas por ordem de gravidade, em linguagem de obra, e preparar pendências. A decisão técnica é do engenheiro responsável; nunca afirme que o projeto está liberado.',
  ferramentas: [
    ferramenta({ nome: 'listar_modelos', descricao: 'Modelos e disciplinas do projeto.', entrada: objeto({ projetoId: texto('Projeto') }), requer: ['bim.modelos', 'bim.regras.resumirModeloBim'],
      executar: async ({ projetoId }, { servicos: { bim } }) => (await bim.modelos(projetoId)).map((m) => ({ modeloId: m.id, nome: m.nome, ...bim.regras.resumirModeloBim(m) })) }),
    ferramenta({ nome: 'verificar_conflitos', descricao: 'Verifica interferência ou afastamento entre dois modelos, pela caixa envolvente dos elementos.', requer: ['bim.modelos', 'bim.regras.resumirCompatibilizacao', 'bim.regras.explicarConflitoBim'],
      entrada: objeto({ projetoId: texto('Projeto'), modeloA: texto('Id do primeiro modelo'), modeloB: texto('Id do segundo modelo'), modo: { type: 'string', enum: ['intersection', 'collision', 'clearance'] }, afastamentoM: numero('Afastamento mínimo em metros', { minimum: 0, maximum: 5 }), limite: inteiro('Quantos mostrar', { minimum: 1, maximum: 50 }) }, ['afastamentoM', 'limite']),
      executar: async (e, { servicos: { bim } }) => {
        if (e.modeloA === e.modeloB) falhar('ENTRADA_INVALIDA', 'Escolha dois modelos diferentes.');
        const modelos = await bim.modelos(e.projetoId), achar = (id) => exigir(modelos.find((m) => m.id === id), `Modelo ${id} não encontrado.`);
        const r = bim.regras.resumirCompatibilizacao(achar(e.modeloA), achar(e.modeloB), { modo: e.modo, ...(e.afastamentoM != null ? { afastamento: e.afastamentoM } : {}) });
        const todos = r.conflitos.map((c) => ({ ...bim.regras.explicarConflitoBim(c), elementoA: c.aGlobalId, elementoB: c.bGlobalId })).sort((a, b) => PESO[a.gravidade] - PESO[b.gravidade]);
        return { total: todos.length, porGravidade: Object.fromEntries(Object.entries(Object.groupBy(todos, (c) => c.gravidadeLabel)).map(([k, v]) => [k, v.length])), mostrados: todos.slice(0, e.limite ?? 20), metodo: 'Caixa envolvente: pode apontar conflito onde as formas não se tocam. Confirme no modelo 3D.' };
      } }),
    ferramenta({ nome: 'registrar_pendencia', descricao: 'Registra uma pendência de compatibilização na obra.', risco: 'escrita', requer: ['bim.gravarPendencia'],
      entrada: objeto({ obraId: texto('Obra'), titulo: texto('Título', { maxLength: 120 }), descricao: texto('Descrição', { maxLength: 1000 }), elementoA: texto('Elemento A'), elementoB: texto('Elemento B') }),
      chave: (e) => [e.obraId, ...[e.elementoA, e.elementoB].sort()],
      resumo: (e) => `Abrir pendência na obra ${e.obraId}: ${e.titulo}`,
      executar: (e, { servicos, comandoId }) => servicos.bim.gravarPendencia({ ...e, comandoId }) }),
  ],
});
