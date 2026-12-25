const mediana = (l) => { const o = l.toSorted((a, b) => a - b), k = o.length >> 1; return o.length % 2 ? o[k] : (o[k - 1] + o[k]) / 2; };

/**
 * Abastecimentos com km/l muito abaixo do normal do próprio veículo.
 * Recebe o resultado de `fuelConsumption` da Frota. Exige 4 medições para ter um "normal".
 * É indício para investigar, não prova de desvio de combustível.
 */
export function desviosDeConsumo(medicoes, { quedaPercentual = 20 } = {}) {
  const porVeiculo = Map.groupBy(medicoes.filter((m) => Number.isFinite(m.kmPerLiter)), (m) => m.assetId);
  const desvios = [], semHistorico = [];
  for (const [assetId, lista] of porVeiculo) {
    if (lista.length < 4) { semHistorico.push(assetId); continue; }
    const normal = mediana(lista.map((m) => m.kmPerLiter));
    for (const m of lista) {
      const queda = (1 - m.kmPerLiter / normal) * 100;
      if (queda >= quedaPercentual) desvios.push({ assetId, abastecimentoId: m.id, data: m.occurredAt, kmPorLitro: m.kmPerLiter, normalKmPorLitro: Math.round(normal * 100) / 100, quedaPercentual: Math.round(queda),
        litrosAcimaDoNormal: Math.round((m.cycleLiters - m.traveledKm / normal) * 10) / 10 });
    }
  }
  return { desvios: desvios.sort((a, b) => b.litrosAcimaDoNormal - a.litrosAcimaDoNormal), semHistorico };
}
