/**
 * Jornada semanal do barbeiro: intervalos em minutos desde 00:00, por dia da semana (0 = domingo).
 * Ex.: [{ weekday: 1, start: 540, end: 720 }, { weekday: 1, start: 780, end: 1140 }] = seg 9h-12h e 13h-19h.
 */
export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

export function hhmmToMin(s) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
export function minToHHMM(n) { return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; }

/** Valida e ordena. Lança RangeError com mensagem em português se algo estiver errado. */
export function validateWeek(intervals) {
  if (!Array.isArray(intervals)) throw new RangeError('Jornada inválida');
  if (intervals.length > 7 * 4) throw new RangeError('No máximo 4 períodos por dia');
  const list = intervals.map(i => {
    const weekday = i?.weekday, start = i?.start, end = i?.end;
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new RangeError('Dia da semana inválido');
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 1440 || start % 5 || end % 5) throw new RangeError(`${WEEKDAYS[weekday]}: horários devem ser múltiplos de 5 minutos`);
    if (end <= start) throw new RangeError(`${WEEKDAYS[weekday]}: o fim precisa ser depois do início`);
    return { weekday, start, end };
  }).sort((a, b) => a.weekday - b.weekday || a.start - b.start);
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i];
    if (a.weekday === b.weekday && b.start < a.end)
      throw new RangeError(`${WEEKDAYS[a.weekday]}: os períodos ${minToHHMM(a.start)}-${minToHHMM(a.end)} e ${minToHHMM(b.start)}-${minToHHMM(b.end)} se sobrepõem`);
  }
  return list;
}

/** Minutos trabalhados por semana (para conferência na tela). */
export function weeklyMinutes(intervals) { return intervals.reduce((s, i) => s + (i.end - i.start), 0); }

/** Jornada padrão sugerida: terça a sábado, 9h-12h e 13h-19h. */
export const DEFAULT_WEEK = [2, 3, 4, 5, 6].flatMap(weekday => [{ weekday, start: 540, end: 720 }, { weekday, start: 780, end: 1140 }]);
