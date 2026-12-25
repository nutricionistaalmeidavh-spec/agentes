import { falhar } from './erros.mjs';

/**
 * Preço por milhão de tokens, em dólares. Conferido em 25/12/2026 em
 * https://platform.claude.com/docs/en/about-claude/pricing
 * O Haiku 5.5 custa 5x acima de 100 mil tokens de entrada; por isso há um teto por chamada.
 */
export const PRECOS = Object.freeze({
  'claude-haiku-5-5': { entrada: 0.10, saida: 0.50, maxEntrada: 100_000 },
  'claude-sonnet-5-6': { entrada: 2, saida: 10, maxEntrada: 200_000 },
  'claude-opus-5-6': { entrada: 4, saida: 20, maxEntrada: 200_000 },
});

/** Reserva o pior caso antes da chamada e acerta com o uso real depois. */
export class Orcamento {
  constructor({ armazenamento, limiteUsd, agora = () => new Date() }) {
    if (!Number.isFinite(limiteUsd) || limiteUsd <= 0) throw new TypeError('limiteUsd deve ser maior que zero');
    this.armazenamento = armazenamento; this.limite = Math.floor(limiteUsd * 1e6); this.agora = agora;
  }
  #mes() { return this.agora().toISOString().slice(0, 7); }
  async reservar(microUsd) {
    const mes = this.#mes(), valor = Math.ceil(microUsd);
    if (!await this.armazenamento.reservarGasto(mes, valor, this.limite)) falhar('LIMITE_DE_GASTO', 'O limite mensal de gasto com IA foi atingido.');
    return { acertar: (real) => this.armazenamento.ajustarGasto(mes, Math.ceil(real) - valor), devolver: () => this.armazenamento.ajustarGasto(mes, -valor) };
  }
  async situacao() { const gasto = await this.armazenamento.gasto(this.#mes()); return { mes: this.#mes(), gastoUsd: gasto / 1e6, limiteUsd: this.limite / 1e6 }; }
}
