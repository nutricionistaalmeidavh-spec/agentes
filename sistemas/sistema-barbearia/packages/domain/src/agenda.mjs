/**
 * Regras da agenda (RN-01 a RN-05): horários em minutos desde 00:00 de um dia local.
 * Sem dependências e sem relógio: quem chama informa "agora".
 */
import { minToHHMM } from './schedule.mjs';

export const STATUS = {
  scheduled: 'Agendado', confirmed: 'Confirmado', arrived: 'Chegou', in_service: 'Em atendimento',
  done: 'Concluído', no_show: 'Faltou', cancelled: 'Cancelado',
};
/** Estados que ocupam a cadeira do barbeiro. */
export const BUSY = new Set(['scheduled', 'confirmed', 'arrived', 'in_service', 'done']);
const NEXT = {
  scheduled: ['confirmed', 'arrived', 'cancelled', 'no_show'],
  confirmed: ['arrived', 'cancelled', 'no_show', 'scheduled'],
  arrived: ['in_service', 'cancelled', 'confirmed'],
  in_service: ['done', 'arrived'],
  done: [], no_show: ['scheduled'], cancelled: [],
};
export function canMove(from, to) { return (NEXT[from] ?? []).includes(to); }
/** Pode remarcar/editar enquanto o cliente ainda não começou a ser atendido. */
export function editable(status) { return status === 'scheduled' || status === 'confirmed' || status === 'arrived'; }

const span = (a, b) => `${minToHHMM(a)}-${minToHHMM(b)}`;

/**
 * Confere um horário. Retorna a lista de problemas (vazia = livre).
 * - day: intervalos da jornada do barbeiro naquele dia [{start,end}]
 * - blocks: bloqueios já recortados para o dia [{start,end,reason}]
 * - busy: atendimentos que ocupam a cadeira [{start,end,label}]
 * - buffer: minutos de limpeza depois de cada atendimento (RN-04)
 */
export function checkSlot({ start, end, day = [], blocks = [], busy = [], buffer = 0 }) {
  if (!(Number.isInteger(start) && Number.isInteger(end) && end > start)) throw new RangeError('Horário inválido');
  const problems = [];
  if (!day.some(i => start >= i.start && end <= i.end))
    problems.push({ code: 'OUTSIDE_SCHEDULE', message: day.length ? `Fora da jornada (${day.map(i => span(i.start, i.end)).join(' e ')})` : 'O barbeiro não trabalha neste dia' });
  for (const b of blocks) if (start < b.end && end > b.start) problems.push({ code: 'TIME_OFF', message: `Bloqueado: ${b.reason}` });
  for (const a of busy) if (start < a.end + buffer && end + buffer > a.start)
    problems.push({ code: 'OVERLAP', message: `Choca com ${a.label ?? 'outro atendimento'} (${span(a.start, a.end)})` });
  return problems;
}

/** Horários livres de um dia para uma duração, de "step" em "step" minutos, a partir de "from". */
export function freeSlots({ duration, day = [], blocks = [], busy = [], buffer = 0, step = 15, from = 0 }) {
  const out = [];
  for (const i of day) for (let s = Math.ceil(Math.max(i.start, from) / step) * step; s + duration <= i.end; s += step)
    if (checkSlot({ start: s, end: s + duration, day, blocks, busy, buffer }).length === 0) out.push(s);
  return out;
}

/** Recorta bloqueios ('YYYY-MM-DDTHH:MM') para minutos de um dia 'YYYY-MM-DD'. */
export function blocksForDay(date, list) {
  const toMin = (stamp) => stamp.slice(0, 10) < date ? 0 : stamp.slice(0, 10) > date ? 1440 : Number(stamp.slice(11, 13)) * 60 + Number(stamp.slice(14, 16));
  return list.filter(t => t.startsAt.slice(0, 10) <= date && t.endsAt > date + 'T00:00')
    .map(t => ({ start: toMin(t.startsAt), end: toMin(t.endsAt), reason: t.reason })).filter(b => b.end > b.start);
}

/** Dia da semana (0 = domingo) de 'YYYY-MM-DD', sem depender do fuso do computador. */
export function weekdayOf(date) { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
