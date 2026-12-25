import { ArmazenamentoMemoria, Executor, montarAgente } from '../src/index.mjs';
export const dono = { id: 'dono', tipo: 'humano', permissoes: ['*'] };
export function bancada(definicao, servicos, { agora = () => new Date('2026-12-25T15:00:00Z'), modelo = null, ...resto } = {}) {
  const armazenamento = new ArmazenamentoMemoria(), executor = new Executor({ armazenamento, agora, esperar: async () => {}, ...resto });
  const agente = montarAgente(definicao, { servicos, executor, modelo, agora });
  const aprovarEExecutar = async (p) => { await executor.decidir({ id: p.comandoId, ator: dono, aprovar: true }); return executor.executar({ id: p.comandoId, ator: dono }); };
  return { agente, executor, armazenamento, usar: (n, e) => agente.usar(n, e, { ator: dono }), aprovarEExecutar };
}
