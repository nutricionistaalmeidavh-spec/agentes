import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { centavos, data, lista, numero, objeto, texto } from '../nucleo/esquema.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { reais } from '../nucleo/dinheiro.mjs';
import { exigir } from './comum.mjs';

const origem = (e) => `nota:${e.credorId}:${e.numero.replace(/^0+(?=\d)/, '')}`;
/** A IA lê o papel; a soma quem confere é o código. */
export function conferirSoma(e) {
  e.itens.forEach((i, n) => { if (Math.abs(Math.round(i.quantidade * i.unitarioCentavos) - i.totalCentavos) > 1) falhar('SOMA_NAO_BATE', `Item ${n + 1} (${i.descricao}): quantidade × preço não bate com o total. Confira o documento.`); });
  const soma = e.itens.reduce((s, i) => s + i.totalCentavos, 0) + (e.acrescimosCentavos ?? 0) - (e.descontosCentavos ?? 0);
  if (soma !== e.totalCentavos) falhar('SOMA_NAO_BATE', `Itens somam ${reais(soma)}, mas o documento diz ${reais(e.totalCentavos)}. Confira o documento.`);
}
function conferirNota(e, { servicos: { financeiro: f } }) {
  conferirSoma(e);
  if (e.vencimento < e.emissao) falhar('ENTRADA_INVALIDA', 'O vencimento é anterior à emissão.');
  const credor = exigir(f.registry.getCreditor(e.credorId), 'Fornecedor não encontrado. Cadastre antes de lançar.');
  const repetida = f.finance.listEntries({ kind: 'PAYABLE', creditorId: e.credorId }).find((l) => l.sourceId === origem(e) && l.status !== 'CANCELLED');
  if (repetida) falhar('JA_LANCADA', `A nota ${e.numero} deste fornecedor já está lançada.`);
  return credor;
}

export const notas = definirAgente({
  id: 'notas', numero: 4, nome: 'Notas e Documentos',
  papel: 'Ler notas, recibos e boletos anexados e preparar o lançamento. Copie do documento exatamente o que está escrito. Se um campo estiver ilegível ou ausente, pergunte; nunca preencha por dedução. Para XML de NF-e use a ferramenta do XML, que é exata.',
  ferramentas: [
    ferramenta({ nome: 'buscar_fornecedor', descricao: 'Procura fornecedor por nome ou CNPJ.', entrada: objeto({ busca: texto('Nome ou CNPJ', { maxLength: 100 }) }), requer: ['financeiro.registry'],
      executar: ({ busca }, { servicos }) => servicos.financeiro.registry.listCreditors({ query: busca }).slice(0, 20).map((c) => ({ credorId: c.id, nome: c.name, documento: c.document })) }),
    ferramenta({ nome: 'conferir_xml_nfe', descricao: 'Lê o XML de uma NF-e e reconhece fornecedor, pedido e materiais da obra.', entrada: objeto({ obraId: numero('Id da obra'), xmlBase64: texto('XML em base64', { maxLength: 6_000_000 }) }), requer: ['obra.conferirNfe'],
      executar: ({ obraId, xmlBase64 }, { servicos }) => servicos.obra.conferirNfe({ obra_id: obraId, xml_base64: xmlBase64 }) }),
    ferramenta({ nome: 'reconhecer_materiais', descricao: 'Compara os itens de uma nota com o catálogo de materiais da empresa.', requer: ['obra.reconhecerMateriais'],
      entrada: objeto({ empresaId: numero('Empresa'), fornecedorId: numero('Fornecedor'), itens: lista(objeto({ numero: texto('Número do item'), codigo: texto('Código do fornecedor'), descricao: texto('Descrição'), unidade: texto('Unidade', { maxLength: 24 }) })) }),
      executar: (e, { servicos }) => servicos.obra.reconhecerMateriais({ empresa_id: e.empresaId, fornecedor_id: e.fornecedorId, itens: e.itens }) }),
    ferramenta({ nome: 'lancar_nota', descricao: 'Lança a nota como conta a pagar. A soma dos itens precisa bater com o total.', risco: 'escrita', requer: ['financeiro.finance', 'financeiro.registry'],
      entrada: objeto({ credorId: texto('Fornecedor'), numero: texto('Número da nota', { maxLength: 60 }), emissao: data('Emissão'), vencimento: data('Vencimento'), categoriaId: texto('Categoria'),
        itens: lista(objeto({ descricao: texto('Item'), quantidade: numero('Quantidade', { minimum: 0.0001 }), unitarioCentavos: numero('Preço unitário em centavos; pode ter fração', { minimum: 0 }), totalCentavos: centavos('Total do item') })),
        acrescimosCentavos: centavos('Frete, impostos e outros acréscimos'), descontosCentavos: centavos('Descontos'), totalCentavos: centavos('Total do documento') }, ['categoriaId', 'acrescimosCentavos', 'descontosCentavos']),
      chave: origem, conferir: conferirNota,
      resumo: (e, ctx) => `Lançar nota ${e.numero} de ${conferirNota(e, ctx).name}: ${reais(e.totalCentavos)}, vence em ${e.vencimento}`,
      executar: (e, { servicos: { financeiro: f }, comandoId }) => f.finance.createEntry({ id: `agente-${comandoId}`, kind: 'PAYABLE', description: `Nota ${e.numero}`, creditorId: e.credorId, categoryId: e.categoriaId, amountCents: e.totalCentavos, issueAt: e.emissao, dueAt: e.vencimento, sourceType: 'agente-nota', sourceId: origem(e),
        notes: e.itens.map((i) => `${i.quantidade} x ${i.descricao} = ${reais(i.totalCentavos)}`).join('\n').slice(0, 4000) }) }),
  ],
});
