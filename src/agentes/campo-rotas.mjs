import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { data, inteiro, lista, objeto, texto } from '../nucleo/esquema.mjs';
import { linhaReta, kmDaSequencia, planejarRotas } from '../calculo/rotas.mjs';
import { falhar } from '../nucleo/erros.mjs';
import { exigir } from './comum.mjs';

const ordem = async ({ servicos }, id) => exigir(await servicos.campo.ordem(id), 'Ordem de serviço não encontrada.');
export const despacho = definirAgente({
  id: 'despacho', numero: 11, nome: 'Despacho de Campo',
  papel: 'Organizar a equipe na rua: o que está sem técnico, quem está mais perto e quem está sobrecarregado. A posição do técnico só vale durante o expediente.',
  ferramentas: [
    ferramenta({ nome: 'ordens_do_dia', descricao: 'Ordens de serviço de um dia, com situação e responsável.', entrada: objeto({ dia: data('Dia') }), requer: ['campo.ordens'], executar: ({ dia }, { servicos }) => servicos.campo.ordens(dia) }),
    ferramenta({ nome: 'sugerir_tecnico', descricao: 'Técnicos por distância até a ordem e carga do dia.', entrada: objeto({ ordemId: texto('Ordem') }), requer: ['campo.ordem', 'campo.ordens', 'campo.tecnicos'],
      executar: async ({ ordemId }, ctx) => {
        const { campo } = ctx.servicos, o = await ordem(ctx, ordemId), dia = o.dia ?? ctx.hoje();
        const carga = Object.groupBy((await campo.ordens(dia)).filter((x) => x.tecnicoId && !['concluida', 'cancelada'].includes(x.status)), (x) => x.tecnicoId);
        const limite = ctx.agora().getTime() - 30 * 60_000;
        const tecnicos = (await campo.tecnicos()).map((t) => {
          const recente = dia === ctx.hoje() && t.posicao && Date.parse(t.posicao.em) >= limite && o.lat != null && o.lng != null;
          return { tecnicoId: t.id, nome: t.nome, ordensNoDia: carga[t.id]?.length ?? 0, distanciaKm: recente ? Math.round((campo.distanciaMetros ?? linhaReta)(t.posicao, o) / 100) / 10 : null };
        });
        return { dia, criterio: 'Distância em linha reta, com posição dos últimos 30 minutos.', tecnicos: tecnicos.sort((a, b) => (a.distanciaKm ?? 1e9) - (b.distanciaKm ?? 1e9) || a.ordensNoDia - b.ordensNoDia) };
      } }),
    ferramenta({ nome: 'designar_tecnico', descricao: 'Define o técnico e o horário de uma ordem.', risco: 'escrita', idempotente: true, requer: ['campo.ordem', 'campo.tecnicos', 'campo.designar'],
      entrada: objeto({ ordemId: texto('Ordem'), tecnicoId: texto('Técnico'), dia: data('Dia'), hora: { type: 'string', description: 'HH:MM', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' } }),
      conferir: async (e, ctx) => { const o = await ordem(ctx, e.ordemId); if (!['aberta', 'agendada'].includes(o.status)) falhar('ESTADO_INVALIDO', `A ordem está ${o.status}.`); exigir((await ctx.servicos.campo.tecnicos()).find((t) => t.id === e.tecnicoId), 'Técnico não encontrado.'); if (e.dia < ctx.hoje()) falhar('ENTRADA_INVALIDA', 'O dia já passou.'); },
      resumo: async (e, ctx) => `Designar ${(await ctx.servicos.campo.tecnicos()).find((t) => t.id === e.tecnicoId).nome} para a ordem ${(await ordem(ctx, e.ordemId)).numero ?? e.ordemId} em ${e.dia} às ${e.hora}`,
      executar: (e, { servicos }) => servicos.campo.designar(e) }),
  ],
});

const planejar = async ({ dia, veiculos }, { servicos: { entregas: s } }) => {
  const todos = await s.veiculos(dia), usar = veiculos ? veiculos.map((id) => exigir(todos.find((v) => v.id === id), `Veículo ${id} não encontrado.`)) : todos;
  const entregas = await s.doDia(dia), deposito = await s.deposito();
  if (!entregas.length) falhar('SEM_ENTREGAS', 'Não há entregas nesse dia.');
  const localizadas = entregas.filter((e) => Number.isFinite(e.lat) && Number.isFinite(e.lng)), semEndereco = entregas.filter((e) => !localizadas.includes(e)).map((e) => ({ entregaId: e.id, motivo: 'sem localização no mapa' }));
  if (!localizadas.length) falhar('SEM_COORDENADA', 'Nenhuma entrega tem localização no mapa.');
  const matriz = s.matriz ? await s.matriz([deposito, ...localizadas]) : null;
  const r = planejarRotas({ deposito, entregas: localizadas, veiculos: usar, matriz });
  return { dia, ...r, naoAtendidas: [...r.naoAtendidas, ...semEndereco] };
};
export const rotasEntrega = definirAgente({
  id: 'rotas', numero: 12, nome: 'Rotas de Entrega',
  papel: 'Montar as rotas do dia respeitando carga, janela de horário e jornada, e explicar o que ficou de fora. Quando distanciaEstimada for verdadeiro, avise que os km são estimados. Não prometa que a rota é a melhor possível.',
  ferramentas: [
    ferramenta({ nome: 'planejar_rotas', descricao: 'Distribui as entregas do dia entre os veículos e define a ordem.', entrada: objeto({ dia: data('Dia'), veiculos: lista(texto('Id do veículo'), { maxItems: 50 }) }, ['veiculos']), requer: ['entregas.doDia', 'entregas.veiculos', 'entregas.deposito'], executar: planejar }),
    ferramenta({ nome: 'comparar_com_atual', descricao: 'Compara os km da ordem que a empresa usa hoje, num só veículo, com a melhor ordem encontrada. Serve para simular economia.', entrada: objeto({ dia: data('Dia'), veiculo: texto('Id do veículo'), sequenciaAtual: lista(texto('Id da entrega'), { maxItems: 100 }), limiteDeParadas: inteiro('Máximo de paradas', { minimum: 1, maximum: 100 }) }, ['limiteDeParadas']), requer: ['entregas.doDia', 'entregas.veiculos', 'entregas.deposito'],
      executar: async (e, { servicos: { entregas: s } }) => {
        const todas = await s.doDia(e.dia), deposito = await s.deposito(), atual = e.sequenciaAtual.map((id) => exigir(todas.find((x) => x.id === id), `Entrega ${id} não encontrada.`));
        const v = exigir((await s.veiculos(e.dia)).find((x) => x.id === e.veiculo), 'Veículo não encontrado.');
        const nova = planejarRotas({ deposito, entregas: atual, veiculos: [v] }), kmAtual = kmDaSequencia({ deposito, entregas: atual });
        if (nova.naoAtendidas.length) return { kmAtual, comparavel: false, motivo: 'Com carga, janela e jornada cadastradas, nem todas as entregas cabem num veículo.', naoAtendidas: nova.naoAtendidas };
        return { comparavel: true, kmAtual, kmPlanejado: nova.kmTotal, economiaKm: Math.round((kmAtual - nova.kmTotal) * 10) / 10, distanciaEstimada: true, ordemPlanejada: nova.rotas[0].paradas };
      } }),
    ferramenta({ nome: 'gravar_rotas', descricao: 'Grava as rotas do dia para os motoristas.', risco: 'escrita', idempotente: true, requer: ['entregas.doDia', 'entregas.veiculos', 'entregas.deposito', 'entregas.gravar'],
      entrada: objeto({ dia: data('Dia'), rotas: lista(objeto({ veiculoId: texto('Veículo'), entregas: lista(texto('Entrega')) }), { maxItems: 50 }) }),
      conferir: async (e, { servicos: { entregas: s } }) => {
        const ids = e.rotas.flatMap((r) => r.entregas), validas = new Set((await s.doDia(e.dia)).map((x) => x.id)), carros = new Set((await s.veiculos(e.dia)).map((v) => v.id));
        if (new Set(ids).size !== ids.length || new Set(e.rotas.map((r) => r.veiculoId)).size !== e.rotas.length) falhar('ENTRADA_INVALIDA', 'Entrega ou veículo repetido nas rotas.');
        for (const id of ids) if (!validas.has(id)) falhar('NAO_ENCONTRADO', `Entrega ${id} não é desse dia.`);
        for (const r of e.rotas) if (!carros.has(r.veiculoId)) falhar('NAO_ENCONTRADO', `Veículo ${r.veiculoId} não disponível.`);
      },
      resumo: (e) => `Gravar ${e.rotas.length} rota(s) de ${e.dia} com ${e.rotas.reduce((s, r) => s + r.entregas.length, 0)} entregas`,
      executar: (e, { servicos, comandoId }) => servicos.entregas.gravar({ ...e, comandoId }) }),
  ],
});
