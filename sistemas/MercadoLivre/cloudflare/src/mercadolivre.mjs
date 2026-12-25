import { getValidToken } from "./token-service.mjs";
import { recordMessageAttempt } from "./repository.mjs";

export async function mlRequest(path, token, options = {}) {
  const headers = { accept: "application/json", ...(options.headers || {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`https://api.mercadolibre.com${path}`, { ...options, headers });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { text }; }
  return { ok: response.ok, status: response.status, data };
}

function cleanBuyerText(value) {
  return String(value || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function normalizeOrder(data) {
  const payments = Array.isArray(data?.payments) ? data.payments : [];
  const approved = payments.some((payment) => payment?.status === "approved");
  const rejected = payments.some((payment) => ["rejected", "cancelled", "refunded", "charged_back"].includes(payment?.status));
  const itemIds = [...new Set((Array.isArray(data?.order_items) ? data.order_items : [])
    .map((entry) => String(entry?.item?.id || "").trim())
    .filter(Boolean))];
  return {
    orderId: String(data?.id || ""),
    packId: data?.pack_id == null ? null : String(data.pack_id),
    sellerId: String(data?.seller?.id || ""),
    buyerId: String(data?.buyer?.id || ""),
    buyerFirstName: cleanBuyerText(data?.buyer?.first_name),
    buyerNickname: cleanBuyerText(data?.buyer?.nickname),
    itemIds,
    status: String(data?.status || ""),
    paymentApproved: approved,
    paymentRejected: rejected,
    cancelled: String(data?.status || "") === "cancelled",
    fraudRisk: Boolean(data?.tags?.includes?.("fraud_risk_detected")),
    raw: data
  };
}

export function evaluateOrderEligibility(order) {
  if (!order?.orderId || !order?.sellerId) return { eligible: false, reason: "INVALID_ORDER" };
  if (order.cancelled) return { eligible: false, reason: "ORDER_CANCELLED" };
  if (order.fraudRisk) return { eligible: false, reason: "FRAUD_RISK" };
  if (!order.paymentApproved) return { eligible: false, reason: order.paymentRejected ? "PAYMENT_REJECTED" : "PAYMENT_NOT_APPROVED" };
  if (!Array.isArray(order.itemIds) || !order.itemIds.length) return { eligible: false, reason: "ORDER_ITEMS_MISSING" };
  return { eligible: true, reason: "ELIGIBLE" };
}

export async function fetchOrder(env, orderId, sellerId) {
  const token = await getValidToken(env, sellerId);
  const response = await mlRequest(`/orders/${encodeURIComponent(orderId)}`, token.access_token);
  if (!response.ok) {
    const error = new Error("Falha ao consultar pedido no Mercado Livre.");
    error.statusCode = response.status;
    error.retryable = response.status === 429 || response.status >= 500;
    throw error;
  }
  const order = normalizeOrder(response.data);
  if (String(order.sellerId) !== String(sellerId)) {
    const error = new Error("Pedido não pertence ao seller da notificação.");
    error.retryable = false;
    throw error;
  }
  return order;
}

function findOtherOption(value) {
  if (!value || typeof value !== "object") return null;
  if (value.option_id === "OTHER") return value;
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) {
      for (const entry of child) {
        const found = findOtherOption(entry);
        if (found) return found;
      }
    } else if (child && typeof child === "object") {
      const found = findOtherOption(child);
      if (found) return found;
    }
  }
  return null;
}

function findOtherCap(value) {
  if (!value || typeof value !== "object") return null;
  if (value.option_id === "OTHER" && typeof value.cap_available === "number") return value.cap_available;
  for (const child of Object.values(value)) {
    if (Array.isArray(child)) {
      for (const entry of child) {
        const found = findOtherCap(entry);
        if (found != null) return found;
      }
    } else if (child && typeof child === "object") {
      const found = findOtherCap(child);
      if (found != null) return found;
    }
  }
  return null;
}

export function summarizePolicyFailure(response) {
  if (!response) return null;
  const data = response.data || {};
  return {
    status: Number(response.status || 0),
    error: String(data.error || data.message || "").slice(0, 200) || null,
    cause: Array.isArray(data.cause) ? data.cause.slice(0, 3) : (data.cause ? [data.cause] : null)
  };
}

// Desde fevereiro de 2026, no Brasil, a mensagem vai para o agente do Mercado Livre, que repassa ao comprador.
const MESSAGING_AGENT_ID_MLB = "3037675074";
const DIRECT_CHAR_LIMIT = 350;
// O action guide só vale para Mercado Envios 2. Venda sem esse envio (produto digital) e conversa
// já aberta pelo comprador respondem com estas causas, e a própria API manda usar /messages.
const DIRECT_CHANNEL_CAUSES = ["blocked_by_excepted_case", "blocked_by_conversation_use_message_api"];

function usesDirectChannel(guide) {
  if (!guide || guide.ok || ![400, 403].includes(Number(guide.status))) return false;
  const body = JSON.stringify(guide.data || {});
  return DIRECT_CHANNEL_CAUSES.some((cause) => body.includes(cause));
}

/** A mensageria aceita só Latin-1: troca a pontuação tipográfica e retira emojis. */
export function toMessagingText(value) {
  return String(value || "")
    .replace(/[\u201C\u201D]/g, "\"")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/^[ \t]*[^\u0000-\u00FF]+[ \t]*:[ \t]*/gm, "")
    .replace(/[^\u0000-\u00FF]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

function evaluateDirectText(text) {
  const normalized = String(text || "").trim();
  if (!normalized) return { allowed: false, reason: "EMPTY_MESSAGE" };
  if (normalized.length > DIRECT_CHAR_LIMIT) return { allowed: false, reason: "MESSAGE_TOO_LONG", charLimit: DIRECT_CHAR_LIMIT };
  return { allowed: true, reason: "DIRECT_ALLOWED", channel: "DIRECT", text: normalized, charLimit: DIRECT_CHAR_LIMIT };
}

/** Só escreve se a conversa estiver aberta e se o vendedor ainda não tiver respondido. */
export function evaluateConversation(conversation, sellerId) {
  if (conversation?.status === 404) return { allowed: true };
  if (!conversation?.ok) return { allowed: false, reason: "CONVERSATION_UNAVAILABLE", details: summarizePolicyFailure(conversation) };
  const state = conversation.data?.conversation_status || {};
  if (String(state.status || "").toLowerCase() === "blocked") {
    return { allowed: false, reason: "CONVERSATION_BLOCKED", details: { status: Number(conversation.status || 0), error: null, cause: state.substatus ? [String(state.substatus)] : null } };
  }
  const messages = Array.isArray(conversation.data?.messages) ? conversation.data.messages : [];
  if (sellerId && messages.some((message) => String(message?.from?.user_id || "") === String(sellerId))) {
    return { allowed: false, reason: "SELLER_ALREADY_WROTE" };
  }
  return { allowed: true };
}

function assertTemporaryFailure(response) {
  const status = Number(response?.status || 0);
  if (response?.ok || (status !== 429 && status < 500)) return;
  const error = new Error("Mercado Livre indisponível ao consultar a mensageria.");
  error.statusCode = status;
  error.retryable = true;
  throw error;
}

export function evaluateMessagePolicy({ guide, caps, text }) {
  if (usesDirectChannel(guide)) return evaluateDirectText(text);
  if (!guide?.ok) return { allowed: false, reason: "ACTION_GUIDE_UNAVAILABLE", details: summarizePolicyFailure(guide) };
  if (!caps?.ok) return { allowed: false, reason: "CAPS_UNAVAILABLE", details: summarizePolicyFailure(caps) };
  const option = findOtherOption(guide.data);
  if (!option) return { allowed: false, reason: "OTHER_NOT_AVAILABLE", details: { status: Number(guide.status || 0), error: null, cause: null } };
  const cap = findOtherCap(caps.data);
  if (cap == null || cap < 1) return { allowed: false, reason: "NO_OTHER_MESSAGE_CAP", details: { status: Number(caps.status || 0), error: null, cause: null } };
  const normalized = String(text || "").trim();
  const charLimit = Number(option.char_limit || guide.data?.char_limit || 350);
  if (!normalized) return { allowed: false, reason: "EMPTY_MESSAGE" };
  if (normalized.length > charLimit) return { allowed: false, reason: "MESSAGE_TOO_LONG", charLimit };
  return { allowed: true, reason: "OTHER_ALLOWED", text: normalized, charLimit, capAvailable: cap };
}

/** Lê a conversa sem marcar as mensagens como lidas no Mercado Livre. */
export async function fetchConversation(env, packId, sellerId) {
  const token = await getValidToken(env, sellerId);
  const conversation = await mlRequest(
    `/messages/packs/${encodeURIComponent(packId)}/sellers/${encodeURIComponent(sellerId)}?tag=post_sale&limit=50&mark_as_read=false`,
    token.access_token
  );
  assertTemporaryFailure(conversation);
  return conversation;
}

export async function fetchMessagePolicy(env, packId, sellerId, text) {
  const token = await getValidToken(env, sellerId);
  const base = `/messages/action_guide/packs/${encodeURIComponent(packId)}`;
  const [guide, caps] = await Promise.all([
    mlRequest(`${base}?tag=post_sale`, token.access_token),
    mlRequest(`${base}/caps_available?tag=post_sale`, token.access_token)
  ]);
  assertTemporaryFailure(guide);
  if (guide.ok) assertTemporaryFailure(caps);
  const policy = evaluateMessagePolicy({ guide, caps, text: toMessagingText(text) });
  if (!policy.allowed || policy.channel !== "DIRECT") return policy;

  const conversation = await fetchConversation(env, packId, sellerId);
  const open = evaluateConversation(conversation, sellerId);
  return open.allowed ? policy : open;
}

/** channel: "DIRECT" para venda sem Mercado Envios 2; sem canal, usa a opção OTHER do action guide. */
export async function sendPostSaleMessage(env, { packId, sellerId, orderId, text, idempotencyKey, deliveryContext = null, channel = null }) {
  const token = await getValidToken(env, sellerId);
  const pack = encodeURIComponent(packId);
  const direct = channel === "DIRECT";
  const response = await mlRequest(
    direct
      ? `/messages/packs/${pack}/sellers/${encodeURIComponent(sellerId)}?tag=post_sale`
      : `/messages/action_guide/packs/${pack}/option?tag=post_sale`,
    token.access_token,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(direct
        ? { from: { user_id: String(sellerId) }, to: { user_id: MESSAGING_AGENT_ID_MLB }, text }
        : { option_id: "OTHER", text })
    }
  );

  const moderationStatus = String(response.data?.status || response.data?.message_status || "").toLowerCase();
  const moderated = ["moderated", "rejected", "blocked"].includes(moderationStatus);
  const moderationResult = moderationStatus || (response.ok ? "accepted" : "unknown");
  await recordMessageAttempt(env, {
    idempotencyKey,
    orderId,
    packId,
    status: response.ok && !moderated ? "SENT" : moderated ? "MODERATED" : "FAILED",
    httpStatus: response.status,
    response: response.data,
    context: deliveryContext,
    moderationStatus: moderationResult
  });

  if (!response.ok || moderated) {
    const error = new Error(moderated ? "Mensagem moderada ou bloqueada pelo Mercado Livre." : "Mercado Livre recusou a mensagem pós-venda.");
    error.statusCode = response.status;
    error.retryable = moderated ? false : response.status === 429 || response.status >= 500;
    error.moderationStatus = moderationResult;
    throw error;
  }
  return response.data;
}
