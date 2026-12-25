/**
 * Quanto comprar de cada produto, pela venda real do período.
 * necessidade = venda diária × (dias de cobertura + prazo de entrega) + mínimo − saldo − já pedido
 */
export function sugerirCompra({ saldos, vendas, pedidosAbertos = [], dias, cobertura = 15, prazoEntrega = 5 }) {
  const vendido = new Map(vendas.map((v) => [v.productId, Math.max(0, v.quantidade)]));
  const chegando = new Map();
  for (const p of pedidosAbertos) chegando.set(p.productId, (chegando.get(p.productId) ?? 0) + p.pendente);
  return saldos.map((s) => {
    const porDia = (vendido.get(s.productId) ?? 0) / dias, aCaminho = chegando.get(s.productId) ?? 0;
    const falta = porDia * (cobertura + prazoEntrega) + (s.minimumStock ?? 0) - s.quantity - aCaminho;
    const inteiro = !/^(kg|g|l|lt|ml|m|m2|m3)$/i.test(s.unit ?? 'un');
    const comprar = falta <= 0 ? 0 : inteiro ? Math.ceil(falta - 1e-9) : Math.ceil(falta * 1000 - 1e-6) / 1000;
    return { productId: s.productId, nome: s.name, saldo: s.quantity, minimo: s.minimumStock ?? 0, aCaminho, vendaPorDia: Math.round(porDia * 100) / 100,
      diasDeEstoque: porDia > 0 ? Math.max(0, Math.floor(s.quantity / porDia)) : null, comprar, custoUnitarioCentavos: s.costCents ?? null,
      custoEstimadoCentavos: s.costCents > 0 ? Math.round(comprar * s.costCents) : null };
  }).filter((x) => x.comprar > 0).sort((a, b) => (a.diasDeEstoque ?? 1e9) - (b.diasDeEstoque ?? 1e9) || a.nome.localeCompare(b.nome));
}
