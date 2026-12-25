import { evaluateConversation, evaluateOrderEligibility, fetchConversation, fetchOrder, sendPostSaleMessage } from "./mercadolivre.mjs";
import { appendAuditEvent } from "./audit.mjs";
import { upsertAlert } from "./alerts.mjs";
import { maskEmail, readBuyerEmail } from "./buyer-email.mjs";
import { LICENSE_PRODUCTS, releaseLicense } from "./license-authorities.mjs";

const MINUTE = 60_000;
const CHECK_EVERY = 30 * MINUTE;
const STALE_RELEASE = 5 * MINUTE;
const GIVE_UP_WAITING = 7 * 24 * 60 * MINUTE;
const MAX_ATTEMPTS = 5;

const ASK_AGAIN = "Obrigado! Não consegui confirmar o seu e-mail. Pode enviar só o endereço completo, sem espaços, em uma única mensagem?";
// Sem endereço no texto: o Mercado Livre pode barrar mensagem com dado de contato.
const releasedText = (product) => `Pronto! Enviamos o acesso do ${LICENSE_PRODUCTS[product]} para o e-mail que você informou, com o código e o link de instalação. Confira também o spam. Qualquer dúvida, é só chamar por aqui.`;

const ATTENTION_TITLES = {
  LICENSE_ALREADY_ACTIVE: "Comprador já tem licença ativa deste sistema",
  ORDER_NOT_ELIGIBLE: "Pedido cancelado ou sem pagamento: licença não liberada",
  EMAIL_UNCLEAR: "Comprador enviou um e-mail que não deu para confirmar",
  NO_EMAIL_RECEIVED: "Comprador não informou o e-mail em 7 dias",
  EMAIL_NOT_SENT: "Licença criada, mas o e-mail não saiu",
  BUYER_NOT_NOTIFIED: "Licença enviada por e-mail, mas o aviso no chat falhou",
  MULTIPLE_LICENSES: "Compra com mais de uma licença: libere no painel"
};

async function update(env, orderId, fields, { onlyFrom = null, staleBefore = null } = {}) {
  const names = Object.keys(fields);
  const where = onlyFrom ? ` AND (state=?${staleBefore ? " OR (state='RELEASING' AND updated_at<?)" : ""})` : "";
  const result = await env.DB.prepare(`UPDATE license_requests SET ${names.map((name) => `${name}=?`).join(", ")}, updated_at=? WHERE order_id=?${where}`)
    .bind(...names.map((name) => fields[name]), Date.now(), String(orderId), ...(onlyFrom ? [onlyFrom] : []), ...(staleBefore ? [staleBefore] : [])).run();
  return Number(result.meta?.changes || 0) === 1;
}

async function audit(env, request, action, metadata = {}) {
  await appendAuditEvent(env, { actorId: `seller:${request.seller_id}`, action, entityType: "order", entityId: String(request.order_id), metadata: { product: request.product, period: request.period, ...metadata } });
}

/** Avisa no painel e, se houver e-mail configurado, também por e-mail: alerta que ninguém vê não resolve a venda. */
async function needsAttention(env, request, reason, extra = {}) {
  await update(env, request.order_id, { state: "NEEDS_ATTENTION", reason, ...extra });
  const title = ATTENTION_TITLES[reason] || "Licença não liberada automaticamente";
  await upsertAlert(env, { id: `license:${request.order_id}`, entityRef: { kind: "order", id: String(request.order_id) }, title, severity: "critical", reason, metadata: { product: request.product, item_id: request.item_id } });
  await audit(env, request, "license.needs_attention", { reason });
  if (env.EMAIL?.send && env.ALERT_EMAIL_TO) {
    try {
      await env.EMAIL.send({ from: "contato@artisys.dev", to: env.ALERT_EMAIL_TO, subject: `Venda precisa de você: ${title}`, text: `${title}\n\nSistema: ${LICENSE_PRODUCTS[request.product] || request.product}\nPedido no Mercado Livre: ${request.order_id}\nMotivo: ${reason}\n\nO comprador ainda não foi avisado de nenhuma liberação.` });
    } catch (error) { console.error("alert_email_failed", { message: String(error?.message || error).slice(0, 120) }); }
  }
  return { state: "NEEDS_ATTENTION", reason };
}

/** Chamado depois que a mensagem do anúncio foi enviada. Anúncio sem sistema definido não entra aqui. */
export async function openLicenseRequest(env, { order, sellerId, conversationId, rules }) {
  const licensed = rules.filter((rule) => rule.license_product && rule.license_period);
  if (!licensed.length) return null;
  const units = (Array.isArray(order.raw?.order_items) ? order.raw.order_items : []).reduce((sum, line) => sum + Number(line?.quantity || 1), 0);
  const [rule] = licensed;
  const now = Date.now();
  const inserted = await env.DB.prepare(`
    INSERT OR IGNORE INTO license_requests (order_id, seller_id, conversation_id, item_id, product, period, next_check_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(String(order.orderId), String(sellerId), String(conversationId), String(rule.item_id), rule.license_product, rule.license_period, now + CHECK_EVERY, now, now).run();
  if (Number(inserted.meta?.changes || 0) !== 1) return null;
  const request = await env.DB.prepare("SELECT * FROM license_requests WHERE order_id=?").bind(String(order.orderId)).first();
  if (rules.length > 1 || units > 1) return needsAttention(env, request, "MULTIPLE_LICENSES");
  await audit(env, request, "license.awaiting_email");
  return { state: "AWAITING_EMAIL" };
}

/** Mensagem nova no Mercado Livre: confere já os pedidos que esperam e-mail. */
export async function wakeLicenseRequests(env, sellerId) {
  await env.DB.prepare("UPDATE license_requests SET next_check_at=0 WHERE seller_id=? AND state='AWAITING_EMAIL'").bind(String(sellerId)).run();
}

const messageTime = (message) => Date.parse(message?.message_date?.created || message?.message_date?.received || message?.date_created || "") || 0;

async function say(env, request, text) {
  return sendPostSaleMessage(env, {
    packId: request.conversation_id,
    sellerId: request.seller_id,
    orderId: request.order_id,
    text,
    idempotencyKey: `${request.seller_id}:${request.order_id}:LICENSE`,
    deliveryContext: { order_id: request.order_id, product: request.product },
    channel: "DIRECT"
  });
}

async function notifyBuyer(env, request) {
  if (!await update(env, request.order_id, { state: "NOTIFYING" }, { onlyFrom: "RELEASED" })) return { state: "BUSY" };
  try {
    await say(env, request, releasedText(request.product));
  } catch (error) {
    const attempts = Number(request.attempts || 0) + 1;
    if (error?.retryable && attempts < MAX_ATTEMPTS) {
      await update(env, request.order_id, { state: "RELEASED", attempts, next_check_at: Date.now() + attempts * 2 * MINUTE });
      return { state: "RELEASED", retry: true };
    }
    return needsAttention(env, request, "BUYER_NOT_NOTIFIED");
  }
  await update(env, request.order_id, { state: "DONE" });
  await audit(env, request, "license.buyer_notified");
  return { state: "DONE" };
}

async function release(env, request, email) {
  const order = await fetchOrder(env, request.order_id, request.seller_id);
  if (!evaluateOrderEligibility(order).eligible) return needsAttention(env, request, "ORDER_NOT_ELIGIBLE");
  if (!await update(env, request.order_id, { state: "RELEASING", email }, { onlyFrom: "AWAITING_EMAIL", staleBefore: Date.now() - STALE_RELEASE })) return { state: "BUSY" };

  const result = await releaseLicense(env, { orderId: request.order_id, product: request.product, period: request.period, email, buyerName: order.buyerFirstName || order.buyerNickname });
  const attempts = Number(request.attempts || 0) + 1;
  if (result.retry && attempts < MAX_ATTEMPTS) {
    await update(env, request.order_id, { state: "AWAITING_EMAIL", reason: result.reason, attempts, next_check_at: Date.now() + attempts * 2 * MINUTE });
    return { state: "AWAITING_EMAIL", retry: true, reason: result.reason };
  }
  if (!result.released) return needsAttention(env, request, result.reason, result.licenseId ? { license_id: result.licenseId } : {});

  await update(env, request.order_id, { state: "RELEASED", reason: null, license_id: result.licenseId, attempts: 0, next_check_at: 0 });
  await audit(env, request, "license.released", { license_id: result.licenseId, email: maskEmail(email) });
  return notifyBuyer(env, { ...request, email, attempts: 0 });
}

export async function processLicenseRequest(env, request) {
  if (request.state === "RELEASED") return notifyBuyer(env, request);
  // Parou no meio do aviso: não dá para saber se a mensagem saiu, então não arrisca repetir.
  if (request.state === "NOTIFYING") return needsAttention(env, request, "BUYER_NOT_NOTIFIED");
  // Parou no meio da liberação: repete com o mesmo e-mail. A Central reconhece o pedido e não duplica.
  if (request.state === "RELEASING") return request.product === "OBRA" ? needsAttention(env, request, "OBRA_NOT_CONFIRMED") : release(env, request, request.email);

  const waited = Date.now() - Number(request.created_at);
  await update(env, request.order_id, { next_check_at: Date.now() + CHECK_EVERY });
  const conversation = await fetchConversation(env, request.conversation_id, request.seller_id);
  const messages = (Array.isArray(conversation.data?.messages) ? conversation.data.messages : []).slice().sort((a, b) => messageTime(a) - messageTime(b));
  const open = evaluateConversation(conversation, null);
  if (!open.allowed) return needsAttention(env, request, open.reason);

  const fromSeller = messages.filter((message) => String(message?.from?.user_id || "") === String(request.seller_id));
  if (fromSeller.length > Number(request.agent_messages)) {
    await update(env, request.order_id, { state: "MANUAL", reason: "SELLER_TOOK_OVER" });
    await audit(env, request, "license.seller_took_over");
    return { state: "MANUAL" };
  }
  const reply = messages.filter((message) => !fromSeller.includes(message)).map((message) => ({ id: String(message.id || ""), read: readBuyerEmail(typeof message.text === "object" ? message.text?.plain : message.text) })).filter((entry) => entry.read).pop();
  if (!reply || reply.id === request.handled_message_id) {
    return waited > GIVE_UP_WAITING ? needsAttention(env, request, "NO_EMAIL_RECEIVED") : { state: "AWAITING_EMAIL" };
  }
  if (reply.read.problem) {
    if (Number(request.asked_again)) return needsAttention(env, request, "EMAIL_UNCLEAR", { handled_message_id: reply.id });
    if (!await update(env, request.order_id, { asked_again: 1, agent_messages: Number(request.agent_messages) + 1, handled_message_id: reply.id }, { onlyFrom: "AWAITING_EMAIL" })) return { state: "BUSY" };
    await say(env, request, ASK_AGAIN);
    await audit(env, request, "license.asked_again", { reason: reply.read.problem });
    return { state: "AWAITING_EMAIL", askedAgain: true };
  }
  return release(env, request, reply.read.email);
}

/** Roda a cada minuto e logo após mensagem nova. */
export async function processDueLicenseRequests(env, max = 5) {
  if (String(env.ML_AUTOMATION_MODE || "dry-run").toLowerCase() !== "production") return [];
  const now = Date.now();
  const due = (await env.DB.prepare(`
    SELECT * FROM license_requests
    WHERE (state IN ('AWAITING_EMAIL', 'RELEASED') AND next_check_at<=?) OR (state IN ('RELEASING', 'NOTIFYING') AND updated_at<?)
    ORDER BY next_check_at LIMIT ?
  `).bind(now, now - STALE_RELEASE, max).all()).results || [];
  const results = [];
  for (const request of due) {
    try {
      results.push(await processLicenseRequest(env, request));
    } catch (error) {
      console.error("license_request_failed", { orderId: request.order_id, message: String(error?.message || error).slice(0, 160) });
      const attempts = Number(request.attempts || 0) + 1;
      const giveUp = attempts >= MAX_ATTEMPTS * 4;
      results.push(giveUp
        ? await needsAttention(env, request, "UNEXPECTED_FAILURE")
        : (await env.DB.prepare("UPDATE license_requests SET attempts=?, next_check_at=? WHERE order_id=?").bind(attempts, now + Math.min(attempts, 15) * 2 * MINUTE, request.order_id).run(), { error: true }));
    }
  }
  return results;
}
