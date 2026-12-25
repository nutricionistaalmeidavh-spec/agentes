import { falhar } from '../nucleo/erros.mjs';

/** Distância em linha reta, em metros. Use `matriz` de um serviço de mapas para distância real. */
export function linhaReta(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const FATOR_RUA = 1.3; // ruas não são retas: estimativa usual para área urbana
export const matrizEstimada = (pontos, kmPorHora = 30) => {
  const metros = pontos.map((a) => pontos.map((b) => Math.round(linhaReta(a, b) * FATOR_RUA)));
  return { metros, minutos: metros.map((l) => l.map((m) => m / 1000 / kmPorHora * 60)), estimada: true };
};
const min = (hhmm, rotulo) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm ?? ''); return m ? m[1] * 60 + +m[2] : falhar('ENTRADA_INVALIDA', `${rotulo}: horário inválido`); };
const hora = (m) => { const t = Math.round(m); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

/**
 * Distribui entregas entre veículos respeitando capacidade, janela de horário e jornada.
 * Heurística: menor inserção + 2-opt e realocação. Boa e rápida, não garante o ótimo.
 * O que não couber volta em `naoAtendidas`, com o motivo.
 */
export function planejarRotas({ deposito, entregas, veiculos, matriz = null }) {
  if (!veiculos?.length) falhar('ENTRADA_INVALIDA', 'Informe ao menos um veículo.');
  if (!entregas?.length) falhar('ENTRADA_INVALIDA', 'Informe ao menos uma entrega.');
  if (entregas.length > 300) falhar('ENTRADA_INVALIDA', 'Máximo de 300 entregas por planejamento.');
  for (const [rotulo, itens] of [['Entrega', entregas], ['Veículo', veiculos]]) if (new Set(itens.map((x) => x.id)).size !== itens.length) falhar('ENTRADA_INVALIDA', `${rotulo} repetido(a).`);
  const pontos = [deposito, ...entregas];
  for (const p of pontos) if (!(Math.abs(p?.lat) <= 90 && Math.abs(p?.lng) <= 180)) falhar('SEM_COORDENADA', `Sem coordenada válida: ${p?.id ?? 'depósito'}`);
  const m = matriz ?? matrizEstimada(pontos);
  const n = pontos.length;
  for (const t of [m.metros, m.minutos]) if (t?.length !== n || t.some((l) => l.length !== n || l.some((x) => !(Number.isFinite(x) && x >= 0)))) falhar('MATRIZ_INVALIDA', 'A matriz de distâncias não combina com os pontos.');
  const nos = entregas.map((e, i) => ({ ...e, no: i + 1, pesoKg: positivo(e.pesoKg ?? 0, e.id), parada: positivo(e.paradaMin ?? 10, e.id), de: min(e.de ?? '00:00', e.id), ate: min(e.ate ?? '23:59', e.id) }));
  for (const x of nos) if (x.ate < x.de) falhar('ENTRADA_INVALIDA', `${x.id}: janela de horário invertida`);
  const carros = veiculos.map((v) => ({ ...v, cap: positivo(v.capacidadeKg, v.id), ini: min(v.inicio ?? '08:00', v.id), fim: min(v.fim ?? '18:00', v.id), rota: [] }));

  const simular = (v, rota) => {
    if (rota.reduce((s, x) => s + x.pesoKg, 0) > v.cap) return null;
    let t = v.ini, metros = 0, de = 0; const horarios = [];
    for (const x of rota) {
      t = Math.max(t + m.minutos[de][x.no], x.de);
      if (t > x.ate) return null;
      horarios.push(t); t += x.parada; metros += m.metros[de][x.no]; de = x.no;
    }
    t += m.minutos[de][0]; metros += m.metros[de][0];
    return t > v.fim ? null : { metros, horarios, volta: t };
  };
  const custo = (v, r) => r.length ? simular(v, r)?.metros ?? Infinity : 0;
  const melhorEncaixe = (x) => {
    let melhor = null;
    for (const v of carros) {
      const base = custo(v, v.rota);
      for (let i = 0; i <= v.rota.length; i++) {
        const rota = v.rota.toSpliced(i, 0, x), extra = custo(v, rota) - base;
        if (extra < (melhor?.extra ?? Infinity)) melhor = { v, rota, extra };
      }
    }
    return melhor;
  };
  // Primeiro as mais difíceis: janela curta, depois carga pesada.
  const naoAtendidas = [];
  for (const x of nos.toSorted((a, b) => (a.ate - a.de) - (b.ate - b.de) || b.pesoKg - a.pesoKg || a.no - b.no)) {
    const e = melhorEncaixe(x);
    if (e) e.v.rota = e.rota; else naoAtendidas.push(x);
  }
  for (let melhorou = true, voltas = 0; melhorou && voltas < 30; voltas++) {
    melhorou = false;
    for (const v of carros) for (let i = 0; i < v.rota.length - 1; i++) for (let j = i + 1; j < v.rota.length; j++) {
      const nova = [...v.rota.slice(0, i), ...v.rota.slice(i, j + 1).reverse(), ...v.rota.slice(j + 1)];
      if (custo(v, nova) < custo(v, v.rota) - 1) { v.rota = nova; melhorou = true; }
    }
    for (const x of nos) {
      const v = carros.find((c) => c.rota.includes(x)); if (!v) continue;
      const antes = v.rota, ganho = custo(v, antes) - custo(v, antes.filter((y) => y !== x));
      v.rota = antes.filter((y) => y !== x);
      const e = melhorEncaixe(x);
      if (e && e.extra < ganho - 1) { e.v.rota = e.rota; melhorou = true; } else v.rota = antes;
    }
  }
  for (const x of naoAtendidas.splice(0)) { const e = melhorEncaixe(x); if (e) e.v.rota = e.rota; else naoAtendidas.push(x); }

  const rotas = carros.filter((v) => v.rota.length).map((v) => {
    const s = simular(v, v.rota);
    return { veiculoId: v.id, km: arredondar(s.metros / 1000), cargaKg: arredondar(v.rota.reduce((a, x) => a + x.pesoKg, 0)), capacidadeKg: v.cap, saida: hora(v.ini), volta: hora(s.volta),
      paradas: v.rota.map((x, i) => ({ ordem: i + 1, entregaId: x.id, chegada: hora(s.horarios[i]) })) };
  });
  return { rotas, kmTotal: arredondar(rotas.reduce((s, r) => s + r.km, 0)), distanciaEstimada: Boolean(m.estimada),
    naoAtendidas: naoAtendidas.map((x) => ({ entregaId: x.id, motivo: x.pesoKg > Math.max(...carros.map((v) => v.cap)) ? 'mais pesada que qualquer veículo' : 'não coube em carga, janela ou jornada' })) };
}
const positivo = (v, id) => Number.isFinite(v) && v >= 0 ? v : falhar('ENTRADA_INVALIDA', `${id}: valor inválido`);
const arredondar = (v) => Math.round(v * 10) / 10;
/** Distância da sequência que a empresa faz hoje, para comparar com o planejado. */
export function kmDaSequencia({ deposito, entregas }) {
  const p = [deposito, ...entregas, deposito];
  return arredondar(p.slice(1).reduce((s, x, i) => s + linhaReta(p[i], x) * FATOR_RUA, 0) / 1000);
}
