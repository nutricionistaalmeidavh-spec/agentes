export { montarAgente, definirAgente, ferramenta } from './nucleo/agente.mjs';
export { Executor, STATUS } from './nucleo/executor.mjs';
export { ArmazenamentoMemoria, ArmazenamentoSqlite } from './nucleo/armazenamento.mjs';
export { Orcamento, PRECOS } from './nucleo/orcamento.mjs';
export { ModeloClaude } from './nucleo/claude.mjs';
export { ErroAgente, ErroTransitorio, ErroDefinitivo } from './nucleo/erros.mjs';
export { planejarRotas } from './calculo/rotas.mjs';
export { desviosDeConsumo } from './calculo/consumo.mjs';
export { sugerirCompra } from './calculo/reposicao.mjs';

import { caixaCobranca } from './agentes/caixa-cobranca.mjs';
import { atendimento } from './agentes/atendimento.mjs';
import { gerente } from './agentes/gerente.mjs';
import { notas } from './agentes/notas.mjs';
import { diarioObra } from './agentes/diario-obra.mjs';
import { comprasEstoque } from './agentes/compras-estoque.mjs';
import { orcamentoQuantitativo, compatibilizacao } from './agentes/bim.mjs';
import { custoFrota, manutencao } from './agentes/frota.mjs';
import { despacho, rotasEntrega } from './agentes/campo-rotas.mjs';
import { compradorLoja, pedidosRestaurante } from './agentes/loja-restaurante.mjs';
import { posVenda, agendaRetorno, locadora } from './agentes/servicos.mjs';

export const AGENTES = Object.freeze([caixaCobranca, atendimento, gerente, notas, diarioObra, comprasEstoque, orcamentoQuantitativo, compatibilizacao, custoFrota, manutencao, despacho, rotasEntrega, compradorLoja, pedidosRestaurante, posVenda, agendaRetorno, locadora]);
