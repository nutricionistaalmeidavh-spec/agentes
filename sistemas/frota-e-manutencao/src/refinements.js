const day = (v) => {
  if (!v) return null;
  const s = String(v);
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(s) || !Number.isFinite(Date.parse(s))) throw Error('Data inválida.');
  const d = s.slice(0, 10);
  if (new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) !== d) throw Error('Data inválida.');
  return d;
};
const brazilDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export function localReportDay(value) {
  if (typeof value !== 'string' || !value) throw Error('Data inválida.');
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return day(value);
  if (!Number.isFinite(Date.parse(value))) throw Error('Data inválida.');
  const p = Object.fromEntries(brazilDate.formatToParts(new Date(value)).map((x) => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day;
}
export function reportFilter(input = {}) {
  const from = day(input.from),
    to = day(input.to),
    assetId = String(input.assetId ?? '').trim();
  if (from && to && from > to) throw Error('Data inicial posterior à final.');
  return {
    assetId,
    from,
    to,
    vehicle: (id) => !assetId || id === assetId,
    date: (value) => {
      if (!from && !to) return true;
      if (!value) return false;
      let d;
      try {
        d = localReportDay(value);
      } catch {
        return false;
      }
      return (!from || d >= from) && (!to || d <= to);
    },
  };
}
export function financialDate(x) {
  return x.occurredAt ?? x.metadata?.occurredAt ?? null;
}
export function financeAsset(x) {
  return x.allocation?.kind === 'vehicle'
    ? x.allocation.id
    : (x.metadata?.vehicleAssetId ?? x.metadata?.assetId ?? null);
}
export function warningLead(metric, interval, value) {
  const fallback = Math.min(interval / 10, metric === 'calendar-days' ? 15 : metric === 'hourmeter' ? 20 : 500);
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > interval) throw Error('Antecedência deve ficar entre zero e o intervalo.');
  return n;
}
export function preventiveAlert({ metric, interval, remaining, due, lead }) {
  const warning = warningLead(metric, interval, lead);
  return {
    remaining: Math.max(0, remaining),
    warningLead: warning,
    state: due ? 'overdue' : remaining <= warning ? 'upcoming' : 'ok',
  };
}
export function companyIdentity(input = {}) {
  const result = {};
  for (const [key, max] of Object.entries({ name: 120, taxId: 40, address: 250, phone: 40, email: 120 })) {
    const v = String(input[key] ?? '').trim();
    if (v.length > max) throw Error('Campo da empresa muito longo: ' + key);
    result[key] = v;
  }
  if (!result.name) throw Error('Informe o nome da empresa.');
  if (result.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) throw Error('E-mail inválido.');
  const logo = input.logo ?? null;
  if (logo !== null) {
    if (
      typeof logo !== 'string' ||
      logo.length > 100000 ||
      !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo)
    )
      throw Error('Logo inválido.');
    const binary = atob(logo.split(',')[1]);
    if (
      !(logo.startsWith('data:image/png') ? binary.startsWith('\x89PNG\r\n\x1a\n') : binary.startsWith('\xff\xd8\xff'))
    )
      throw Error('Formato do logo inválido.');
  }
  return { ...result, logo, ...(input.whiteLabel === true ? { whiteLabel: true } : {}) };
}
