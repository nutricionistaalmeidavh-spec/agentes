import { createHash, randomUUID } from 'node:crypto';
import { createApprovalRequest, decideApproval } from '../../vendor/artisys-approvals/src/index.mjs';
import { createAuditEntry } from '../../vendor/artisys-audit-log/src/index.mjs';
import { ErroAgente, ErroDefinitivo, ErroTransitorio, falhar } from './erros.mjs';

export const STATUS = Object.freeze(['aguardando_aprovacao', 'pronta', 'executando', 'concluida', 'falhou', 'rejeitada', 'incerta']);
const RISCOS = new Set(['escrita', 'critica']);

const ordenar = (v) => Array.isArray(v) ? v.map(ordenar)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenar(v[k])])) : v;
export const resumir = (v) => createHash('sha256').update(JSON.stringify(ordenar(v))).digest('hex');
export const pode = (ator, permissao) => Boolean(ator?.permissoes?.some((p) => p === '*' || p === permissao));

function exigirAtor(ator, permissao) {
  if (!ator?.id || !['humano', 'agente'].includes(ator.tipo)) falhar('ATOR_INVALIDO', 'Identificação de quem pediu é obrigatória.');
  if (!pode(ator, permissao)) falhar('SEM_PERMISSAO', `Sem permissão: ${permissao}`);
}

/**
 * Fila de ações que alteram algo. Garante:
 * - o mesmo pedido nunca executa duas vezes;
 * - a aprovação vale só para o conteúdo aprovado, que não muda depois;
 * - se não der para saber se a ação aconteceu, ela para em `incerta` e um humano decide.
 */
export class Executor {
  #acoes = new Map();
  constructor({ armazenamento, agora = () => new Date(), esperar = (ms) => new Promise((r) => setTimeout(r, ms)), autoAprovar = [] }) {
    if (!armazenamento) throw new TypeError('armazenamento é obrigatório');
    this.armazenamento = armazenamento; this.agora = agora; this.esperar = esperar; this.autoAprovar = new Set(autoAprovar);
  }

  registrar({ nome, risco, executar, conferir = null, idempotente = false, tentativas = 3, tempoLimiteMs = 30_000 }) {
    if (this.#acoes.has(nome)) throw new TypeError(`ação repetida: ${nome}`);
    if (!RISCOS.has(risco)) throw new TypeError(`${nome}: risco deve ser escrita ou critica`);
    if (risco === 'critica' && this.autoAprovar.has(nome)) throw new TypeError(`${nome}: ação crítica não pode ser aprovada sozinha`);
    this.#acoes.set(nome, { nome, risco, executar, conferir, idempotente, tentativas, tempoLimiteMs });
    return this;
  }
  #acao(nome) { return this.#acoes.get(nome) ?? falhar('ACAO_DESCONHECIDA', `Ação desconhecida: ${nome}`); }
  #auditar(ator, evento, id, metadata = {}) {
    return createAuditEntry({ actorId: ator.id, action: `agente.${evento}`, entityType: 'comando', entityId: id, metadata }, { at: this.agora().getTime() });
  }
  async #mudar(atual, mudancas, ator, evento, metadata) {
    const novo = { ...atual, ...mudancas, revisao: atual.revisao + 1, atualizadoEm: this.agora().toISOString() };
    const ok = await this.armazenamento.trocar(novo, atual.revisao, this.#auditar(ator, evento, atual.id, metadata));
    return ok ? novo : falhar('CONFLITO', 'O comando mudou enquanto era processado. Consulte de novo.');
  }
  async obter(id) { return (await this.armazenamento.obter(id)) ?? falhar('NAO_ENCONTRADO', 'Comando não encontrado.'); }

  async propor({ id = randomUUID(), acao: nome, entrada, resumo, solicitadoPor, origem = null }) {
    const acao = this.#acao(nome);
    exigirAtor(solicitadoPor, `solicitar:${nome}`);
    const impressao = resumir({ nome, entrada }), agora = this.agora().toISOString();
    const automatica = acao.risco === 'escrita' && this.autoAprovar.has(nome);
    const comando = {
      id, acao: nome, risco: acao.risco, entrada, impressao, resumo: String(resumo ?? nome), origem, solicitadoPor: solicitadoPor.id,
      status: automatica ? 'pronta' : 'aguardando_aprovacao', revisao: 1, tentativas: 0, resultado: null, erro: null, criadoEm: agora, atualizadoEm: agora,
      aprovacao: automatica ? null : createApprovalRequest({ id: `aprovacao-${id}`, subjectRef: { kind: 'comando', id }, requestedBy: solicitadoPor.id, steps: [{ id: 'humano' }], createdAt: agora }),
    };
    if (await this.armazenamento.inserir(comando, this.#auditar(solicitadoPor, 'proposto', id, { acao: nome, impressao, automatica }))) return comando;
    const existente = await this.obter(id);
    if (existente.impressao !== impressao) falhar('COMANDO_REPETIDO', 'Já existe um pedido igual com conteúdo diferente. Revise o que está na fila.', { comandoId: id, status: existente.status });
    return existente;
  }

  async decidir({ id, ator, aprovar, comentario = null }) {
    const atual = await this.obter(id);
    if (ator?.tipo !== 'humano') falhar('SO_HUMANO', 'Somente uma pessoa pode aprovar.');
    exigirAtor(ator, `aprovar:${atual.acao}`);
    if (atual.status !== 'aguardando_aprovacao') falhar('ESTADO_INVALIDO', `Este comando está ${atual.status}.`);
    const aprovacao = decideApproval(atual.aprovacao, { actorId: ator.id, decision: aprovar === true ? 'approved' : 'rejected', comment: comentario, at: this.agora().toISOString() });
    return this.#mudar(atual, { aprovacao, status: aprovar === true ? 'pronta' : 'rejeitada' }, ator, aprovar === true ? 'aprovado' : 'rejeitado', { impressao: atual.impressao });
  }

  async executar({ id, ator }) {
    let atual = await this.obter(id);
    exigirAtor(ator, `executar:${atual.acao}`);
    if (atual.status === 'concluida') return atual;
    if (atual.status !== 'pronta') falhar('ESTADO_INVALIDO', `Este comando está ${atual.status}.`);
    if (resumir({ nome: atual.acao, entrada: atual.entrada }) !== atual.impressao) falhar('CONTEUDO_ALTERADO', 'O conteúdo não é o que foi aprovado.');
    const acao = this.#acao(atual.acao);
    atual = await this.#mudar(atual, { status: 'executando' }, ator, 'iniciado');
    for (let tentativa = 1; ; tentativa++) {
      const fim = await this.#tentar(acao, atual);
      if (fim.repetir && tentativa < acao.tentativas) { await this.esperar(250 * 2 ** (tentativa - 1)); continue; }
      return this.#mudar(atual, { status: fim.status, resultado: fim.resultado ?? null, erro: fim.erro ?? null, tentativas: atual.tentativas + tentativa }, ator, fim.status, { tentativas: tentativa, codigo: fim.erro?.codigo ?? null });
    }
  }
  async #tentar(acao, comando) {
    const controle = new AbortController(); let relogio;
    const demorou = Symbol('tempo');
    // A conferência relê o sistema antes de agir: entre propor e aprovar, algo pode ter mudado.
    try { if (acao.conferir) await acao.conferir(comando.entrada); }
    catch (e) { return { status: 'falhou', repetir: e instanceof ErroTransitorio, erro: descrever(e) }; }
    try {
      const limite = new Promise((r) => { relogio = setTimeout(() => { controle.abort(); r(demorou); }, acao.tempoLimiteMs); });
      const r = await Promise.race([acao.executar(comando.entrada, { comandoId: comando.id, sinal: controle.signal }), limite]);
      if (r === demorou) return { status: acao.idempotente ? 'falhou' : 'incerta', repetir: acao.idempotente, erro: { codigo: 'TEMPO_ESGOTADO', mensagem: 'O sistema não respondeu a tempo.' } };
      return { status: 'concluida', resultado: serializavel(r) };
    } catch (e) {
      const seguro = e instanceof ErroTransitorio || e instanceof ErroDefinitivo || acao.idempotente;
      return { status: seguro ? 'falhou' : 'incerta', repetir: e instanceof ErroTransitorio, erro: descrever(e) };
    } finally { clearTimeout(relogio); }
  }

  /** Depois de uma queda: o que ficou no meio só volta à fila se repetir for seguro. */
  async recuperar({ ator, maisAntigosQueMs = 10 * 60_000 }) {
    exigirAtor(ator, 'recuperar');
    const corte = this.agora().getTime() - maisAntigosQueMs, tratados = [];
    for (const c of await this.armazenamento.listar({ status: 'executando', limite: 1000 })) {
      if (Date.parse(c.atualizadoEm) > corte) continue;
      const status = this.#acoes.get(c.acao)?.idempotente ? 'pronta' : 'incerta';
      try { tratados.push(await this.#mudar(c, { status, erro: { codigo: 'INTERROMPIDO', mensagem: 'A execução foi interrompida.' } }, ator, 'recuperado', { para: status })); }
      catch (e) { if (e.codigo !== 'CONFLITO') throw e; }
    }
    return tratados;
  }

  /** Uma pessoa confere no sistema e diz o que houve com um comando incerto ou que falhou. */
  async resolver({ id, ator, aconteceu, comentario }) {
    const atual = await this.obter(id);
    if (ator?.tipo !== 'humano') falhar('SO_HUMANO', 'Somente uma pessoa pode resolver.');
    exigirAtor(ator, `aprovar:${atual.acao}`);
    if (!['incerta', 'falhou'].includes(atual.status)) falhar('ESTADO_INVALIDO', `Este comando está ${atual.status}.`);
    if (typeof aconteceu !== 'boolean' || !String(comentario ?? '').trim()) falhar('ENTRADA_INVALIDA', 'Informe se aconteceu e o motivo.');
    return this.#mudar(atual, { status: aconteceu ? 'concluida' : 'pronta' }, ator, 'resolvido', { aconteceu, comentario: String(comentario).slice(0, 500) });
  }
}
const descrever = (e) => ({ codigo: e?.codigo ?? e?.code ?? 'ERRO', mensagem: String(e?.message ?? e).slice(0, 500), ...(e instanceof ErroAgente && e.detalhes ? { detalhes: serializavel(e.detalhes) } : {}) });
function serializavel(v) { try { return v === undefined ? null : JSON.parse(JSON.stringify(v)); } catch { return { aviso: 'Resultado não pôde ser gravado.' }; } }
