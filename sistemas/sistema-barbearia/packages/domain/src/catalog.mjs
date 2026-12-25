/**
 * Serviços, combos e o que vale para cada barbeiro (RN-02, RN-15).
 */
import { percentOf } from './money.mjs';

/** Preço e duração efetivos de um serviço para um barbeiro (a exceção do barbeiro vence). */
export function effectiveService(service, override) {
  return {
    serviceId: service.id,
    priceCents: override?.priceCents ?? service.priceCents,
    durationMin: override?.durationMin ?? service.durationMin,
  };
}

/** Duração total de vários serviços (RN-02). */
export function totalDuration(items) { return items.reduce((s, i) => s + i.durationMin, 0); }

/**
 * Regra de comissão que vale para um item de serviço (RN-15):
 * barbeiro+serviço > serviço > padrão do barbeiro > padrão da barbearia.
 * Percentuais em pontos-base (4000 = 40%). Valor fixo em centavos vence o percentual no mesmo nível.
 */
export function commissionRule({ override, service, barber, shopDefaultBp = 0 }) {
  if (override?.commissionFixedCents != null) return { kind: 'fixed', cents: override.commissionFixedCents, source: 'barbeiro+serviço' };
  if (override?.commissionBp != null) return { kind: 'pct', bp: override.commissionBp, source: 'barbeiro+serviço' };
  if (service?.commissionBp != null) return { kind: 'pct', bp: service.commissionBp, source: 'serviço' };
  if (barber?.commissionBp != null) return { kind: 'pct', bp: barber.commissionBp, source: 'barbeiro' };
  return { kind: 'pct', bp: shopDefaultBp, source: 'barbearia' };
}

/** Comissão em centavos sobre a base (valor do item já com desconto rateado). */
export function commissionCents(rule, baseCents) {
  if (rule.kind === 'fixed') return Math.min(rule.cents, baseCents);
  return percentOf(baseCents, rule.bp / 100);
}

/** Desconto que um combo dá em relação à soma dos serviços avulsos. */
export function comboSavings(comboPriceCents, services) {
  const full = services.reduce((s, x) => s + x.priceCents, 0);
  return { fullCents: full, savingsCents: Math.max(0, full - comboPriceCents) };
}
