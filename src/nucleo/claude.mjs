import { ErroAgente, falhar } from './erros.mjs';
import { PRECOS } from './orcamento.mjs';

const REPETIR = (s) => s === 408 || s === 409 || s === 429 || s >= 500;
// Limites conservadores para mídia, cujo tamanho em bytes não indica o custo em tokens.
const TOKENS_IMAGEM = 6_000, TOKENS_PDF = 60_000;

/** Teto de tokens de entrada: um token nunca representa menos de um byte de texto. */
export function tetoDeTokens(corpo) {
  let midia = 0;
  const semMidia = JSON.stringify(corpo, (chave, v) => {
    if (v?.type === 'base64' && typeof v.data === 'string') { midia += v.media_type === 'application/pdf' ? TOKENS_PDF : TOKENS_IMAGEM; return null; }
    return v;
  });
  return Buffer.byteLength(semMidia) + midia + 2_000;
}

/** Cliente da API do Claude. Qualquer objeto com o mesmo `conversar` serve como modelo. */
export class ModeloClaude {
  constructor({ chave, modelo = 'claude-haiku-5-5', orcamento, precos = PRECOS, maxSaida = 4_000, tempoLimiteMs = 120_000, tentativas = 3,
    buscar = globalThis.fetch, esperar = (ms) => new Promise((r) => setTimeout(r, ms)), url = 'https://api.anthropic.com/v1/messages' }) {
    if (!chave) throw new TypeError('chave da API é obrigatória');
    if (!orcamento) throw new TypeError('orcamento é obrigatório');
    if (!precos[modelo]) throw new TypeError(`sem preço cadastrado para ${modelo}`);
    this.nome = modelo; this.preco = precos[modelo];
    Object.assign(this, { orcamento, maxSaida, tempoLimiteMs, tentativas, buscar, esperar, url });
    Object.defineProperty(this, 'chave', { value: chave, enumerable: false });
  }
  #custo(entrada, saida) { return entrada * this.preco.entrada + saida * this.preco.saida; }

  async conversar({ sistema, mensagens, ferramentas = [] }) {
    const corpo = { model: this.nome, max_tokens: this.maxSaida, system: sistema, messages: mensagens, ...(ferramentas.length ? { tools: ferramentas } : {}) };
    const teto = tetoDeTokens(corpo);
    if (teto > this.preco.maxEntrada) falhar('CONTEUDO_GRANDE', 'O conteúdo é grande demais para uma consulta. Reduza o período ou o documento.');
    for (let tentativa = 1; ; tentativa++) {
      const reserva = await this.orcamento.reservar(this.#custo(teto, this.maxSaida));
      let resposta, dados;
      try {
        resposta = await this.buscar(this.url, {
          method: 'POST', signal: AbortSignal.timeout(this.tempoLimiteMs), body: JSON.stringify(corpo),
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.chave}`, 'anthropic-version': '2026-10-21' },
        });
        dados = await resposta.json();
      } catch {
        // Sem resposta não dá para saber se houve cobrança: a reserva fica.
        if (tentativa < this.tentativas) { await this.esperar(500 * 2 ** (tentativa - 1)); continue; }
        throw new ErroAgente('IA_INDISPONIVEL', 'A IA não respondeu. Tente de novo em instantes.');
      }
      if (!resposta.ok) {
        if (resposta.status < 500) await reserva.devolver();
        if (REPETIR(resposta.status) && tentativa < this.tentativas) {
          const pedido = Number(resposta.headers?.get?.('retry-after')) * 1000;
          await this.esperar(Math.min(30_000, pedido > 0 ? pedido : 500 * 2 ** (tentativa - 1)));
          continue;
        }
        const tipo = dados?.error?.type ?? 'erro';
        throw new ErroAgente('IA_RECUSOU', resposta.status === 401 ? 'A chave da API é inválida.' : `A IA recusou a chamada (${resposta.status}, ${tipo}).`);
      }
      const uso = dados.usage ?? {};
      const entrada = (uso.input_tokens ?? teto) + (uso.cache_creation_input_tokens ?? 0) + (uso.cache_read_input_tokens ?? 0);
      await reserva.acertar(this.#custo(entrada, uso.output_tokens ?? this.maxSaida));
      return { conteudo: dados.content ?? [], parada: dados.stop_reason, uso };
    }
  }
}
