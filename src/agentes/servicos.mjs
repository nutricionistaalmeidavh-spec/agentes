import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { centavos, data, inteiro, lista, objeto, texto } from '../nucleo/esquema.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { reais } from '../nucleo/dinheiro.mjs';
import { enviarWhatsapp, exigir, exigirTelefone, mascarar } from './comum.mjs';

export const posVenda = definirAgente({
  id: 'posvenda', numero: 15, nome: 'Pós-venda Mercado Livre',
  papel: 'Mostrar vendas que travaram na automação e preparar a mensagem ao comprador. A mensagem trata só da compra feita: sem link externo de venda, telefone, e-mail ou pedido de avaliação positiva. As regras do Mercado Livre são conferidas pelo sistema.',
  ferramentas: [
    ferramenta({ nome: 'vendas_com_problema', descricao: 'Alertas ativos do pós-venda.', entrada: objeto(), requer: ['ml.alertas'], executar: (_, { servicos }) => servicos.ml.alertas() }),
    ferramenta({ nome: 'conferir_venda', descricao: 'Situação da venda, se está apta a receber mensagem e o texto da regra do anúncio.', entrada: objeto({ pedidoId: texto('Pedido', { pattern: '^\\d+$' }) }), requer: ['ml.pedido'], executar: ({ pedidoId }, { servicos }) => servicos.ml.pedido(pedidoId) }),
    ferramenta({ nome: 'enviar_mensagem', descricao: 'Envia mensagem de pós-venda ao comprador.', risco: 'critica', requer: ['ml.pedido', 'ml.enviar'],
      entrada: objeto({ pedidoId: texto('Pedido', { pattern: '^\\d+$' }), mensagem: texto('Mensagem', { maxLength: 350 }) }),
      chave: (e) => [e.pedidoId],
      conferir: async (e, { servicos }) => { const p = await servicos.ml.pedido(e.pedidoId); if (!p.apta) falhar('VENDA_NAO_APTA', `Esta venda não pode receber mensagem: ${p.motivo}`); if (/[^\u0000-\u00FF]/.test(e.mensagem)) falhar('ENTRADA_INVALIDA', 'O Mercado Livre não aceita emoji nem aspas curvas.'); if (/@|\+?\d[\d\s().-]{8,}\d/.test(e.mensagem)) falhar('ENTRADA_INVALIDA', 'Não inclua e-mail nem telefone.'); },
      resumo: async (e, { servicos }) => `Mensagem ao comprador da venda ${e.pedidoId} (${(await servicos.ml.pedido(e.pedidoId)).comprador}): ${e.mensagem}`,
      executar: (e, { servicos, comandoId }) => servicos.ml.enviar({ ...e, comandoId }) }),
  ],
});

const cliente = async ({ servicos }, id) => exigir(await servicos.agenda.cliente(id), 'Cliente não encontrado.');
export const agendaRetorno = definirAgente({
  id: 'agenda', numero: 16, nome: 'Agenda e Retorno',
  papel: 'Encher a agenda: achar horário livre, marcar, lembrar e trazer de volta quem sumiu. Ofereça no máximo três horários. Nunca encaixe em cima de outro atendimento.',
  ferramentas: [
    ferramenta({ nome: 'agenda_do_dia', descricao: 'Profissionais e atendimentos do dia.', entrada: objeto({ dia: data('Dia') }), requer: ['agenda.dia'], executar: ({ dia }, { servicos }) => servicos.agenda.dia(dia) }),
    ferramenta({ nome: 'servicos_oferecidos', descricao: 'Serviços com preço e duração.', entrada: objeto(), requer: ['agenda.servicos'], executar: (_, { servicos }) => servicos.agenda.servicos() }),
    ferramenta({ nome: 'buscar_cliente', descricao: 'Procura cliente por nome ou telefone.', entrada: objeto({ busca: texto('Nome ou telefone', { maxLength: 80 }) }), requer: ['agenda.buscarClientes'], executar: async ({ busca }, { servicos }) => (await servicos.agenda.buscarClientes(busca)).map((c) => ({ clienteId: c.id, nome: c.nome, telefone: mascarar(c.telefone) })) }),
    ferramenta({ nome: 'horarios_livres', descricao: 'Horários livres de um profissional para os serviços pedidos.', entrada: objeto({ profissionalId: texto('Profissional'), dia: data('Dia'), servicos: lista(texto('Serviço'), { maxItems: 10 }) }), requer: ['agenda.livres'],
      executar: (e, ctx) => e.dia < ctx.hoje() ? falhar('ENTRADA_INVALIDA', 'O dia já passou.') : ctx.servicos.agenda.livres(e) }),
    ferramenta({ nome: 'clientes_sumidos', descricao: 'Clientes que não voltam há tantos dias e não têm horário marcado.', entrada: objeto({ dias: inteiro('Dias sem voltar', { minimum: 7, maximum: 730 }) }), requer: ['agenda.sumidos'], executar: async ({ dias }, { servicos }) => (await servicos.agenda.sumidos(dias)).slice(0, 100).map((c) => ({ clienteId: c.id, nome: c.nome, telefone: mascarar(c.telefone), ultimaVisita: c.ultimaVisita })) }),
    ferramenta({ nome: 'marcar_horario', descricao: 'Marca um atendimento. Horário ocupado é recusado pelo sistema.', risco: 'escrita', idempotente: true, requer: ['agenda.marcar', 'agenda.cliente', 'agenda.livres'],
      entrada: objeto({ clienteId: texto('Cliente'), profissionalId: texto('Profissional'), dia: data('Dia'), hora: { type: 'string', description: 'HH:MM', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, servicos: lista(texto('Serviço'), { maxItems: 10 }) }),
      conferir: async (e, ctx) => { await cliente(ctx, e.clienteId); if (e.dia < ctx.hoje()) falhar('ENTRADA_INVALIDA', 'O dia já passou.'); },
      resumo: async (e, ctx) => `Marcar ${(await cliente(ctx, e.clienteId)).nome} em ${e.dia} às ${e.hora}`,
      executar: (e, { servicos, comandoId }) => servicos.agenda.marcar({ ...e, comandoId }) }),
    ferramenta({ nome: 'chamar_cliente', descricao: 'Envia lembrete ou convite de retorno por WhatsApp. No máximo um por dia para cada cliente.', risco: 'critica', requer: ['agenda.cliente', 'whatsapp'],
      entrada: objeto({ clienteId: texto('Cliente'), mensagem: texto('Mensagem', { maxLength: 800 }) }),
      chave: (e, { hoje }) => [e.clienteId, hoje()],
      conferir: async (e, ctx) => { const c = await cliente(ctx, e.clienteId); exigirTelefone(c.telefone, c.nome); if (c.naoQuerMensagem) falhar('SEM_CONSENTIMENTO', `${c.nome} pediu para não receber mensagens.`); },
      resumo: async (e, ctx) => { const c = await cliente(ctx, e.clienteId); return `Mensagem para ${c.nome} (${mascarar(c.telefone)}): ${e.mensagem}`; },
      executar: async (e, ctx) => { const c = await cliente(ctx, e.clienteId); return enviarWhatsapp(ctx, exigirTelefone(c.telefone, c.nome), e.mensagem); } }),
  ],
});

const iso = { type: 'string', description: 'Data e hora com fuso, por exemplo 2027-01-05T09:00:00-03:00', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?(Z|[+-]\\d{2}:\\d{2})$' };
export const locadora = definirAgente({
  id: 'locadora', numero: 17, nome: 'Reservas de Locadora',
  papel: 'Achar carro disponível, preparar reservas e avisar sobre devolução atrasada, documento vencido e inadimplência.',
  ferramentas: [
    ferramenta({ nome: 'veiculos_disponiveis', descricao: 'Veículos livres em todo o período.', entrada: objeto({ retirada: iso, devolucao: iso }), requer: ['locadora.ler', 'locadora.regras.hasReservationConflict'],
      executar: async (e, { servicos: { locadora: l } }) => { const { dados } = await l.ler(), dias = l.regras.rentalDays(e.retirada, e.devolucao); return { dias, veiculos: dados.vehicles.filter((v) => v.active !== false && v.availability !== 'manutencao' && !l.regras.hasReservationConflict(dados, v.id, e.retirada, e.devolucao)).map((v) => ({ veiculoId: v.id, modelo: v.model ?? v.name, placa: v.plate, diariaEmReais: v.dailyRate })) }; } }),
    ferramenta({ nome: 'alertas_da_locadora', descricao: 'Devoluções atrasadas, documentos e manutenção.', entrada: objeto(), requer: ['locadora.ler', 'locadora.regras.buildOperationalAlerts'], executar: async (_, { servicos: { locadora: l }, agora }) => l.regras.buildOperationalAlerts((await l.ler()).dados, agora()) }),
    ferramenta({ nome: 'inadimplencia', descricao: 'Parcelas vencidas por cliente. Valores em reais.', entrada: objeto(), requer: ['locadora.ler', 'locadora.regras.delinquencySummary'], executar: async (_, { servicos: { locadora: l }, agora }) => l.regras.delinquencySummary((await l.ler()).dados, agora().toISOString()) }),
    ferramenta({ nome: 'reservar_veiculo', descricao: 'Cria a reserva. Conflito de datas é recusado pelo sistema.', risco: 'escrita', requer: ['locadora.ler', 'locadora.gravar', 'locadora.regras.createRental', 'locadora.usuarioId'],
      entrada: objeto({ veiculoId: texto('Veículo'), clienteId: texto('Cliente'), retirada: iso, devolucao: iso, diariaCentavos: centavos('Diária combinada') }),
      conferir: async (e, { servicos: { locadora: l }, agora }) => { const { dados } = await l.ler(); exigir(dados.customers.find((c) => c.id === e.clienteId && c.active), 'Cliente não encontrado ou inativo.'); exigir(dados.vehicles.find((v) => v.id === e.veiculoId), 'Veículo não encontrado.'); if (Date.parse(e.retirada) < agora().getTime() - 3_600_000) falhar('ENTRADA_INVALIDA', 'A retirada já passou.'); if (l.regras.hasReservationConflict(dados, e.veiculoId, e.retirada, e.devolucao)) falhar('CONFLITO_DE_DATA', 'O veículo já está reservado nesse período.'); },
      resumo: async (e, { servicos: { locadora: l } }) => { const { dados } = await l.ler(), v = dados.vehicles.find((x) => x.id === e.veiculoId), d = l.regras.rentalDays(e.retirada, e.devolucao); return `Reservar ${v.model ?? v.name} (${v.plate}) para ${dados.customers.find((c) => c.id === e.clienteId).name}, ${d} diária(s) de ${reais(e.diariaCentavos)}: ${reais(d * e.diariaCentavos)}`; },
      executar: async (e, { servicos: { locadora: l } }) => { const { dados, revisao } = await l.ler(); return l.gravar(l.regras.createRental(dados, { vehicleId: e.veiculoId, customerId: e.clienteId, attendantId: l.usuarioId, pickupAt: e.retirada, returnAt: e.devolucao, dailyRate: e.diariaCentavos / 100 }, l.usuarioId), revisao); } }),
  ],
});
