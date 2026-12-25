import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { reais, valoresNoTexto } from '../nucleo/dinheiro.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { inteiro, objeto, texto } from '../nucleo/esquema.mjs';
import { enviarWhatsapp, exigirTelefone, mascarar } from './comum.mjs';

const dias = (de, ate) => Math.round((Date.parse(ate) - Date.parse(de)) / 86_400_000);
const dataBr = (d) => d.split('-').reverse().join('/');

function lancamentoAberto({ servicos: { financeiro }, hoje }, id) {
  const l = financeiro.finance.getEntry(id) ?? falhar('NAO_ENCONTRADO', 'Lançamento não encontrado.');
  if (l.kind !== 'RECEIVABLE') falhar('NAO_COBRAVEL', 'Este lançamento não é uma conta a receber.');
  if (!['OPEN', 'PARTIAL'].includes(l.status) || l.openCents <= 0) falhar('JA_PAGO', 'Este lançamento já foi pago ou cancelado. Nada a cobrar.');
  if (l.dueAt >= hoje()) falhar('NAO_VENCIDO', 'Este lançamento ainda não venceu.');
  const cliente = l.customerId ? financeiro.registry.getCustomer(l.customerId) : null;
  if (!cliente) falhar('SEM_CLIENTE', 'O lançamento não tem cliente vinculado.');
  return { l, cliente, telefone: exigirTelefone(cliente.phone, cliente.name) };
}
function conferirCobranca({ lancamentoId, mensagem }, ctx) {
  const achado = lancamentoAberto(ctx, lancamentoId), valor = reais(achado.l.openCents);
  const citados = valoresNoTexto(mensagem);
  if (!citados.length || citados.some((v) => v.centavos !== achado.l.openCents)) falhar('VALOR_DIVERGENTE', `A mensagem deve citar só o valor em aberto: ${valor}.`);
  return achado;
}

export const caixaCobranca = definirAgente({
  id: 'caixa', numero: 1, nome: 'Caixa e Cobrança',
  papel: 'Cuidar do caixa: mostrar saldo, prever aperto, listar quem está devendo e preparar cobranças educadas. A mensagem de cobrança cita nome, descrição, vencimento e o valor em aberto exato, sem ameaça nem constrangimento.',
  ferramentas: [
    ferramenta({ nome: 'resumo_do_caixa', descricao: 'Saldo por conta, a pagar, a receber e vencidos.', entrada: objeto(), requer: ['financeiro.analytics', 'financeiro.cashflow'],
      executar: (_, { servicos: { financeiro: f }, hoje }) => ({ data: hoje(), indicadores: f.analytics.getIndicators({ asOf: hoje() }), contas: f.cashflow.getAccountBalances({ asOf: hoje() }) }) }),
    ferramenta({ nome: 'projecao_do_caixa', descricao: 'Saldo previsto mês a mês, com contas abertas e recorrências já lançadas.', entrada: objeto({ meses: inteiro('Quantos meses', { minimum: 1, maximum: 24 }) }), requer: ['financeiro.planning'],
      executar: ({ meses }, { servicos }) => servicos.financeiro.planning.getProjection({ months: meses }) }),
    ferramenta({ nome: 'alertas_financeiros', descricao: 'Contas vencidas, vencendo hoje e saldo baixo.', entrada: objeto(), requer: ['financeiro.alerts'],
      executar: (_, { servicos, hoje }) => servicos.financeiro.alerts.listAlerts({ asOf: hoje() }) }),
    ferramenta({ nome: 'clientes_em_atraso', descricao: 'Contas a receber vencidas, da mais antiga para a mais nova.', entrada: objeto(), requer: ['financeiro.finance', 'financeiro.registry'],
      executar: (_, { servicos: { financeiro: f }, hoje }) => {
        const itens = f.finance.listEntries({ kind: 'RECEIVABLE', asOf: hoje() }).filter((l) => ['OPEN', 'PARTIAL'].includes(l.status) && l.dueAt < hoje() && l.openCents > 0).map((l) => {
          const c = l.customerId ? f.registry.getCustomer(l.customerId) : null;
          return { lancamentoId: l.id, cliente: c?.name ?? 'Sem cliente', telefone: mascarar(c?.phone), descricao: l.description, vencimento: l.dueAt, diasDeAtraso: dias(l.dueAt, hoje()), abertoCentavos: l.openCents };
        });
        return { totalCentavos: itens.reduce((s, x) => s + x.abertoCentavos, 0), quantidade: itens.length, itens };
      } }),
    ferramenta({ nome: 'previa_do_extrato', descricao: 'Lê um extrato OFX ou CSV e mostra o que entraria, sem gravar.', entrada: objeto({ contaId: texto('Conta financeira'), formato: { type: 'string', enum: ['OFX', 'CSV'] }, conteudo: texto('Conteúdo do arquivo', { maxLength: 2_000_000 }) }), requer: ['financeiro.statementImport'],
      executar: ({ contaId, formato, conteudo }, { servicos }) => servicos.financeiro.statementImport.preview({ accountId: contaId, sourceType: formato, content: conteudo }) }),
    ferramenta({ nome: 'importar_extrato', descricao: 'Grava o extrato no Financeiro. Movimentos repetidos são ignorados pelo próprio sistema.', risco: 'escrita', idempotente: true,
      entrada: objeto({ contaId: texto('Conta financeira'), formato: { type: 'string', enum: ['OFX', 'CSV'] }, conteudo: texto('Conteúdo do arquivo', { maxLength: 2_000_000 }) }), requer: ['financeiro.statementImport'],
      resumo: async ({ contaId, formato, conteudo }, { servicos }) => { const p = await servicos.financeiro.statementImport.preview({ accountId: contaId, sourceType: formato, content: conteudo }); return `Importar ${p.summary.accepted} movimentos (${p.summary.duplicates} repetidos ignorados)`; },
      executar: ({ contaId, formato, conteudo }, { servicos }) => servicos.financeiro.statementImport.commit({ accountId: contaId, sourceType: formato, content: conteudo }) }),
    ferramenta({ nome: 'cobrar_cliente', descricao: 'Envia uma cobrança por WhatsApp de uma conta vencida. No máximo uma por dia para cada lançamento.', risco: 'critica',
      entrada: objeto({ lancamentoId: texto('Id do lançamento'), mensagem: texto('Mensagem completa ao cliente', { maxLength: 1000 }) }), requer: ['financeiro.finance', 'financeiro.registry', 'whatsapp'],
      chave: ({ lancamentoId }, { hoje }) => [lancamentoId, hoje()],
      conferir: conferirCobranca,
      resumo: ({ lancamentoId, mensagem }, ctx) => { const { l, cliente } = lancamentoAberto(ctx, lancamentoId); const t = ctx.servicos.whatsapp.modeloCobranca; return `Cobrar ${cliente.name} (${mascarar(cliente.phone)}): ${reais(l.openCents)}, vencido em ${dataBr(l.dueAt)}. ${t ? `Será enviado o modelo "${t.nome}" com nome, descrição, valor e vencimento.` : `Mensagem: ${mensagem}`}`; },
      // Relê o lançamento na hora do envio: quem pagou depois da aprovação não é cobrado.
      executar: (entrada, ctx) => {
        const { l, cliente, telefone } = conferirCobranca(entrada, ctx), modelo = ctx.servicos.whatsapp.modeloCobranca;
        return enviarWhatsapp(ctx, telefone, entrada.mensagem, modelo && { ...modelo, parametros: [cliente.name, l.description, reais(l.openCents), dataBr(l.dueAt)] });
      } }),
  ],
});
