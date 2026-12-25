const EMAIL = /[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
// Domínios digitados errado com frequência. Enviar a licença para eles faria o comprador perder o acesso.
const MISTYPED = /@(?:gmial|gmai|gmil|gamil|gmaill|gnail|hotmal|hotmial|hotmil|hormail|outlok|outloo|outlock|yaho|yahho|iclod)\.|@(?:gmail|hotmail|outlook|yahoo|icloud)\.(?:con|co|cm|om|cpm|comm|vom)$|@gmail\.com\.br$/i;

/**
 * Lê UMA mensagem do comprador. Devolve null quando não há tentativa de e-mail,
 * { email } quando há exatamente um endereço válido, ou { problem } quando é preciso pedir de novo.
 */
export function readBuyerEmail(text) {
  const raw = String(text || "");
  if (!raw.includes("@")) return null;
  const joined = raw.replace(/[ \t]*@[ \t]*/g, "@");
  const found = [...new Set((joined.match(EMAIL) || []).map((value) => value.toLowerCase().replace(/[.-]+$/, "")))]
    .filter((value) => value.length <= 254 && /\.[a-z]{2,}$/.test(value) && !value.includes("..") && !value.split("@")[0].endsWith("."));
  if (found.length > 1) return { problem: "MULTIPLE_EMAILS" };
  if (!found.length) return { problem: "INVALID_EMAIL" };
  return MISTYPED.test(found[0]) ? { problem: "MISTYPED_EMAIL", email: found[0] } : { email: found[0] };
}

export function maskEmail(value) {
  const [name, domain] = String(value || "").split("@");
  return domain ? `${name.slice(0, 2)}***@${domain}` : "";
}
