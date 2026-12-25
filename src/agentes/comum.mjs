import { falhar } from '../nucleo/erros.mjs';

/** Telefone brasileiro em E.164. Recusa em vez de adivinhar um DDD que falta. */
export function telefoneE164(valor) {
  const bruto = String(valor ?? '').trim(), d = bruto.replace(/\D/g, '');
  if (bruto.startsWith('+')) return /^[1-9]\d{9,14}$/.test(d) ? `+${d}` : null;
  if (/^55[1-9]\d(9\d{8}|[2-5]\d{7})$/.test(d)) return `+${d}`;
  return /^[1-9]\d(9\d{8}|[2-5]\d{7})$/.test(d) ? `+55${d}` : null;
}
export const exigirTelefone = (v, nome) => telefoneE164(v) ?? falhar('SEM_TELEFONE', `${nome}: cadastre um telefone com DDD.`);
/** Só o final aparece para a IA e para quem aprova; o número completo fica no cadastro. */
export const mascarar = (v) => { const t = telefoneE164(v); return t ? `final ${t.slice(-4)}` : null; };

/** Porta igual à `WhatsAppGatewayPort` do WppProspector. */
export function enviarWhatsapp({ servicos: { whatsapp } }, para, corpo, modelo = null) {
  return modelo
    ? whatsapp.sendTemplateMessage({ to: para, templateName: modelo.nome, languageCode: modelo.idioma ?? 'pt_BR', parameters: modelo.parametros })
    : whatsapp.sendTextMessage({ to: para, body: corpo });
}
export const exigir = (v, mensagem) => v ?? falhar('NAO_ENCONTRADO', mensagem);
