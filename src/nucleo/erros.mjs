/** Erro com mensagem que pode ser mostrada ao usuário e devolvida ao modelo. */
export class ErroAgente extends Error {
  constructor(codigo, mensagem, detalhes = null) {
    super(mensagem);
    this.name = 'ErroAgente';
    this.codigo = codigo;
    this.detalhes = detalhes;
  }
}
/** A ação com certeza NÃO aconteceu e pode ser tentada de novo. */
export class ErroTransitorio extends ErroAgente {
  constructor(mensagem, detalhes = null) { super('TRANSITORIO', mensagem, detalhes); this.name = 'ErroTransitorio'; }
}
/** A ação com certeza NÃO aconteceu e repetir não resolve. */
export class ErroDefinitivo extends ErroAgente {
  constructor(mensagem, detalhes = null) { super('DEFINITIVO', mensagem, detalhes); this.name = 'ErroDefinitivo'; }
}
export const falhar = (codigo, mensagem, detalhes) => { throw new ErroAgente(codigo, mensagem, detalhes); };
