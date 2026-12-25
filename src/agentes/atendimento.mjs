import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { data, lista, numero, objeto, texto } from '../nucleo/esquema.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { reais } from '../nucleo/dinheiro.mjs';
import { enviarWhatsapp, exigir, exigirTelefone, mascarar } from './comum.mjs';

const ETAPAS = ['new', 'contacted', 'replied', 'qualified', 'meeting', 'proposal', 'negotiation', 'won', 'lost'];
const oportunidade = ({ servicos }, id) => exigir(servicos.crm.getOpportunity(id), 'Oportunidade não encontrada.');

export const atendimento = definirAgente({
  id: 'atendimento', numero: 2, nome: 'Atendimento e Vendas',
  papel: 'Ajudar a vender: mostrar o funil, dizer quem precisa de retorno e preparar respostas, orçamentos e próximos passos. Só prometa preço e prazo que a pessoa informou. A conversa automática com o cliente continua sendo do WppProspector.',
  ferramentas: [
    ferramenta({ nome: 'funil_de_vendas', descricao: 'Oportunidades abertas e relatório comercial.', entrada: objeto(), requer: ['crm'],
      executar: (_, { servicos: { crm } }) => ({ relatorio: crm.commercialReport(), abertas: crm.listOpportunities().filter((o) => !['won', 'lost'].includes(o.stage)).slice(0, 80)
        .map((o) => ({ id: o.id, titulo: o.title, empresa: o.companyName, contato: o.leadName === o.leadPhone ? mascarar(o.leadPhone) : o.leadName, etapa: o.stage, valorEmReais: o.estimatedValue, proximaAcao: o.nextAction, quando: o.nextActionAt })) }) }),
    ferramenta({ nome: 'retornos_pendentes', descricao: 'Atividades abertas, indicando as atrasadas.', entrada: objeto(), requer: ['crm'],
      executar: (_, { servicos, hoje }) => servicos.crm.listActivities({ status: 'OPEN' }).slice(0, 100).map((a) => ({ id: a.id, oportunidadeId: a.opportunityId, tipo: a.kind, assunto: a.subject, vence: a.dueAt.slice(0, 10), atrasada: a.dueAt.slice(0, 10) < hoje() })) }),
    ferramenta({ nome: 'mover_etapa', descricao: 'Muda a etapa de uma oportunidade no funil.', risco: 'escrita', idempotente: true, requer: ['crm'],
      entrada: objeto({ oportunidadeId: texto('Id'), etapa: { type: 'string', enum: ETAPAS }, motivoDaPerda: texto('Obrigatório quando a etapa é lost') }, ['motivoDaPerda']),
      conferir: (e, ctx) => { oportunidade(ctx, e.oportunidadeId); if (e.etapa === 'lost' && !e.motivoDaPerda) falhar('ENTRADA_INVALIDA', 'Informe o motivo da perda.'); },
      resumo: (e, ctx) => { const o = oportunidade(ctx, e.oportunidadeId); return `Mover "${o.title}" de ${o.stage} para ${e.etapa}`; },
      executar: (e, { servicos }) => servicos.crm.updateOpportunity(e.oportunidadeId, { stage: e.etapa, ...(e.motivoDaPerda ? { lossReason: e.motivoDaPerda } : {}) }) }),
    ferramenta({ nome: 'agendar_retorno', descricao: 'Cria uma tarefa de retorno para uma oportunidade.', risco: 'escrita', requer: ['crm'],
      entrada: objeto({ oportunidadeId: texto('Id'), tipo: { type: 'string', enum: ['CALL', 'EMAIL', 'WHATSAPP', 'MEETING', 'TASK'] }, assunto: texto('Assunto', { maxLength: 200 }), quando: data('Data') }),
      conferir: (e, ctx) => { oportunidade(ctx, e.oportunidadeId); if (e.quando < ctx.hoje()) falhar('ENTRADA_INVALIDA', 'A data já passou.'); },
      resumo: (e, ctx) => `Agendar "${e.assunto}" para ${e.quando} em "${oportunidade(ctx, e.oportunidadeId).title}"`,
      executar: (e, { servicos }) => servicos.crm.createActivity({ opportunityId: e.oportunidadeId, kind: e.tipo, subject: e.assunto, dueAt: e.quando }) }),
    ferramenta({ nome: 'criar_orcamento', descricao: 'Cria o orçamento de uma oportunidade com os preços informados pela pessoa.', risco: 'escrita', idempotente: true, requer: ['crm'],
      entrada: objeto({ oportunidadeId: texto('Id'), itens: lista(objeto({ descricao: texto('Item', { maxLength: 200 }), quantidade: numero('Quantidade', { minimum: 0.001 }), precoEmReais: numero('Preço unitário em reais', { minimum: 0 }) }), { maxItems: 100 }), observacoes: texto('Observações') }, ['observacoes']),
      conferir: (e, ctx) => { oportunidade(ctx, e.oportunidadeId); if (ctx.servicos.crm.listQuotes(500).some((q) => q.opportunityId === e.oportunidadeId)) falhar('JA_EXISTE', 'Esta oportunidade já tem orçamento.'); },
      resumo: (e, ctx) => `Criar orçamento de ${reais(e.itens.reduce((s, i) => s + Math.round(i.quantidade * Math.round(i.precoEmReais * 100)), 0))} para "${oportunidade(ctx, e.oportunidadeId).title}": ${e.itens.map((i) => `${i.quantidade}x ${i.descricao}`).join(', ')}`,
      executar: (e, { servicos }) => servicos.crm.createQuote({ opportunityId: e.oportunidadeId, items: e.itens.map((i) => ({ description: i.descricao, quantity: i.quantidade, unitPrice: i.precoEmReais })), notes: e.observacoes }) }),
    ferramenta({ nome: 'responder_cliente', descricao: 'Envia uma mensagem de WhatsApp ao contato da oportunidade, que precisa já ter conversa aberta.', risco: 'critica', requer: ['crm', 'whatsapp'],
      entrada: objeto({ oportunidadeId: texto('Id'), mensagem: texto('Mensagem', { maxLength: 2000 }) }),
      conferir: (e, ctx) => { const o = oportunidade(ctx, e.oportunidadeId); exigirTelefone(o.leadPhone, o.leadName); if (!ctx.servicos.crm.conversationExists(o.leadPhone)) falhar('SEM_CONVERSA', 'Este contato ainda não tem conversa. O primeiro contato usa modelo aprovado, pelo WppProspector.'); },
      resumo: (e, ctx) => { const o = oportunidade(ctx, e.oportunidadeId); return `Responder ${o.leadName} (${mascarar(o.leadPhone)}): ${e.mensagem}`; },
      executar: (e, ctx) => { const o = oportunidade(ctx, e.oportunidadeId); return enviarWhatsapp(ctx, exigirTelefone(o.leadPhone, o.leadName), e.mensagem); } }),
  ],
});
