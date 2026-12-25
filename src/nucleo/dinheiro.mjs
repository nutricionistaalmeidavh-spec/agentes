const formato = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const reais = (centavos) => formato.format(centavos / 100).replace(/\u00a0/g, ' ');

/** Valores em reais citados num texto, em centavos. Entende "R$ 1.234,56" e "R$ 50 mil". */
export function valoresNoTexto(texto) {
  const achados = [];
  for (const m of String(texto).matchAll(/R\$\s*(-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|-?\d+(?:,\d{1,2})?)(?:\s*(mil|milh(?:ão|ões)|bilh(?:ão|ões))(?!\p{L}))?/giu)) {
    const base = Number(m[1].replaceAll('.', '').replace(',', '.'));
    const escala = !m[2] ? 1 : /^mil$/i.test(m[2]) ? 1e3 : /^milh/i.test(m[2]) ? 1e6 : 1e9;
    achados.push({ trecho: m[0].trim(), centavos: Math.round(base * escala * 100), aproximado: Boolean(m[2]) });
  }
  return achados;
}

function numeros(v, saida = new Set()) {
  if (typeof v === 'number' && Number.isFinite(v)) { saida.add(Math.abs(Math.round(v))); saida.add(Math.abs(Math.round(v * 100))); }
  else if (typeof v === 'string') {
    if (/^\s*[[{]/.test(v)) { try { return numeros(JSON.parse(v), saida); } catch { /* texto comum */ } }
    for (const x of valoresNoTexto(v)) saida.add(Math.abs(x.centavos));
  }
  else if (v && typeof v === 'object') for (const x of Object.values(v)) numeros(x, saida);
  return saida;
}
/** Valores que a IA citou e que não aparecem em nenhum dado do sistema nem na pergunta. */
export function valoresSemOrigem(resposta, fontes) {
  const conhecidos = numeros(fontes);
  return valoresNoTexto(resposta).filter((v) => {
    const alvo = Math.abs(v.centavos);
    if (conhecidos.has(alvo)) return false;
    return !(v.aproximado && [...conhecidos].some((c) => Math.abs(c - alvo) <= alvo * 0.05));
  }).map((v) => v.trecho);
}
