import {
  claimAutomationSend,
  claimNextWebhook,
  failWebhook,
  finishWebhook,
  getAutomationRun,
  getItemMessageRules,
  recordMessageAttempt,
  upsertAutomationRun
} from "./repository.mjs";
import {
  evaluateOrderEligibility,
  fetchMessagePolicy,
  fetchOrder,
  sendPostSaleMessage
} from "./mercadolivre.mjs";
import { appendAuditEvent } from "./audit.mjs";
import { upsertAlert } from "./alerts.mjs";
import { openLicenseRequest, processDueLicenseRequests, wakeLicenseRequests } from "./license-release.mjs";

const AUTOMATION_TYPE = "AFTER_SALE";
const AUTOMATION_VERSION = "v2-item-rules";
const POST_SALE_TIME_ZONE = "America/Sao_Paulo";
const FINAL_MESSAGE_MAX_LENGTH = 2000;
const TEMPLATE_TOKEN = /\{\{\s*(saudacao|cliente|produto|pedido|link_produto)\s*\}\}/gi;
const TEMPLATE_ANY_TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const PRODUCT_LINK_TOKEN = /\{\{\s*link_produto\s*\}\}/i;

const POST_SALE_ACTIONS = Object.freeze({
  skipped: "post_sale.skipped",
  dryRun: "post_sale.dry_run",
  sent: "post_sale.sent",
  moderated: "post_sale.moderated",
  failed: "post_sale.failed"
});

const ALERT_REASON = Object.freeze({
  missingProductLink: "MISSING_PRODUCT_LINK",
  buyerFallback: "BUYER_IDENTITY_FALLBACK",
  moderated: "MESSAGE_MODERATED",
  sendFailed: "MESSAGE_SEND_FAILED",
  noCap: "NO_OTHER_MESSAGE_CAP",
  capsUnavailable: "CAPS_UNAVAILABLE",
  guideUnavailable: "ACTION_GUIDE_UNAVAILABLE",
  noRule: "NO_ENABLED_MESSAGE_RULE",
  tooLong: "MESSAGE_TOO_LONG",
  conversationBlocked: "CONVERSATION_BLOCKED",
  conversationUnavailable: "CONVERSATION_UNAVAILABLE",
  gaveUp: "POST_SALE_GAVE_UP"
});

// Motivos em que o comprador ficou sem mensagem e alguém precisa olhar.
const POLICY_ALERT_TITLES = Object.freeze({
  [ALERT_REASON.guideUnavailable]: "Action guide indisponível",
  [ALERT_REASON.capsUnavailable]: "Limites de mensagens indisponíveis",
  [ALERT_REASON.noCap]: "Limite de mensagem pós-venda esgotado",
  [ALERT_REASON.tooLong]: "Mensagem pós-venda passou do limite de 350 caracteres",
  [ALERT_REASON.conversationBlocked]: "Conversa bloqueada pelo Mercado Livre",
  [ALERT_REASON.conversationUnavailable]: "Conversa do pedido indisponível"
});

export function parseOrderId(resource) {
  const match = String(resource || "").match(/\/orders\/(\d+)/);
  return match ? match[1] : null;
}

function idempotencyKey(sellerId, orderId) {
  return `${sellerId}:${orderId}:${AUTOMATION_TYPE}:${AUTOMATION_VERSION}`;
}

async function setRun(env, values) {
  await upsertAutomationRun(env, { ...values, automationType: AUTOMATION_TYPE, automationVersion: AUTOMATION_VERSION });
}

function cleanDisplayText(value, maxLength = 120) {
  return String(value || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

export function resolveBuyerDisplayName(order) {
  const firstName = cleanDisplayText(order?.buyerFirstName);
  if (firstName) return firstName.split(" ")[0];
  const nickname = cleanDisplayText(order?.buyerNickname);
  return nickname || "cliente";
}

function hasBuyerIdentity(order) {
  return Boolean(cleanDisplayText(order?.buyerFirstName) || cleanDisplayText(order?.buyerNickname));
}

export function greetingForDate(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const parts = new Intl.DateTimeFormat("pt-BR", { timeZone: POST_SALE_TIME_ZONE, hour: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  if (hour >= 5 && hour < 12) return "bom dia";
  if (hour >= 12 && hour < 18) return "boa tarde";
  return "boa noite";
}

export function resolvePostSaleTemplate(template, { order, rule, now = new Date() } = {}) {
  const values = {
    saudacao: greetingForDate(now),
    cliente: resolveBuyerDisplayName(order),
    produto: cleanDisplayText(rule?.item_title || rule?.item_id || "produto", 300),
    pedido: cleanDisplayText(order?.orderId || "", 80),
    link_produto: String(rule?.product_link || "").trim()
  };
  return String(template || "").replace(TEMPLATE_TOKEN, (_match, key) => values[String(key).toLowerCase()] ?? "").trim();
}

function unresolvedVariables(text) {
  return [...new Set([...String(text || "").matchAll(TEMPLATE_ANY_TOKEN)].map((match) => String(match[1] || "").trim().toLowerCase()).filter(Boolean))];
}

function validateFinalMessage(text) {
  const normalized = String(text || "").trim();
  if (!normalized) return { ok: false, reason: "EMPTY_RESOLVED_MESSAGE" };
  const unresolved = unresolvedVariables(normalized);
  if (unresolved.length) return { ok: false, reason: `UNRESOLVED_TEMPLATE_VARIABLES:${unresolved.join(",")}` };
  if (normalized.length > FINAL_MESSAGE_MAX_LENGTH) return { ok: false, reason: "FINAL_MESSAGE_TOO_LONG" };
  return { ok: true, text: normalized };
}

export function buildMessageFromRules(order, rules, { now = new Date() } = {}) {
  const byId = new Map(rules.map((rule) => [String(rule.item_id), rule]));
  const missing = order.itemIds.filter((itemId) => {
    const rule = byId.get(String(itemId));
    return !rule || !rule.enabled || !String(rule.message || "").trim();
  });
  if (missing.length) return { ok: false, reason: `NO_ENABLED_MESSAGE_RULE:${missing.join(",")}` };

  const selected = order.itemIds.map((itemId) => byId.get(String(itemId)));
  for (const rule of selected) {
    if (PRODUCT_LINK_TOKEN.test(String(rule.message || "")) && !String(rule.product_link || "").trim()) {
      return { ok: false, reason: `MISSING_PRODUCT_LINK:${rule.item_id}` };
    }
  }

  const uniqueMessages = [];
  const seen = new Set();
  for (const rule of selected) {
    const checked = validateFinalMessage(resolvePostSaleTemplate(rule.message, { order, rule, now }));
    if (!checked.ok) return checked;
    if (seen.has(checked.text)) continue;
    seen.add(checked.text);
    uniqueMessages.push({ rule, text: checked.text });
  }

  const combined = uniqueMessages.length === 1 ? uniqueMessages[0].text : uniqueMessages.map(({ rule, text }) => {
    const title = cleanDisplayText(rule.item_title || rule.item_id || "Produto", 300);
    return `${title}:\n${text}`;
  }).join("\n\n");
  return validateFinalMessage(combined);
}

function buildDeliveryContext(order, rules, finalText) {
  const byId = new Map(rules.map((rule) => [String(rule.item_id), rule]));
  const items = (order.itemIds || []).map((itemId) => {
    const rule = byId.get(String(itemId)) || {};
    return { item_id: String(itemId), title: cleanDisplayText(rule.item_title || itemId, 300), product_link: String(rule.product_link || "").trim() };
  });
  return { order_id: String(order.orderId || ""), pack_id: order.packId == null ? null : String(order.packId), buyer: resolveBuyerDisplayName(order), item_ids: items.map((item) => item.item_id), items, final_text: String(finalText || "") };
}

async function auditOutcome(env, { sellerId, orderId, action, reason = null, metadata = {} }) {
  await appendAuditEvent(env, {
    actorId: `seller:${sellerId}`,
    action,
    entityType: "order",
    entityId: String(orderId),
    metadata: { seller_id: String(sellerId), reason, ...metadata }
  });
}

async function raisePostSaleAlert(env, { orderId, reason, title, severity = "warning", metadata = {} }) {
  return upsertAlert(env, {
    id: `post-sale:${orderId}:${reason}`,
    entityRef: { kind: "order", id: String(orderId) },
    title,
    severity,
    reason,
    metadata
  });
}

async function auditSkipped(env, sellerId, orderId, reason, metadata = {}) {
  await auditOutcome(env, { sellerId, orderId, action: POST_SALE_ACTIONS.skipped, reason, metadata });
}

export function isRetryableProcessingError(error) {
  if (error?.retryable === false) return false;
  if (error?.retryable === true) return true;
  const status = Number(error?.statusCode || 0);
  return status === 429 || status >= 500;
}

export async function processOrderEvent(env, payload) {
  const sellerId = String(payload?.user_id || "");
  const orderId = parseOrderId(payload?.resource);
  if (!sellerId || !orderId) return { ignored: true, reason: "INVALID_ORDERS_V2_NOTIFICATION" };

  const key = idempotencyKey(sellerId, orderId);
  const prior = await getAutomationRun(env, key);
  if (prior && ["SENT", "DRY_RUN", "SKIPPED"].includes(prior.state)) return { duplicate: true, state: prior.state, reason: prior.reason || null };

  await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "RECEIVED" });
  const order = await fetchOrder(env, orderId, sellerId);
  await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "ORDER_FETCHED" });

  if (!hasBuyerIdentity(order)) {
    await raisePostSaleAlert(env, { orderId, reason: ALERT_REASON.buyerFallback, title: "Comprador sem nome disponível", severity: "info", metadata: { seller_id: sellerId, fallback: "cliente" } });
  }

  const eligibility = evaluateOrderEligibility(order);
  if (!eligibility.eligible) {
    await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "SKIPPED", reason: eligibility.reason });
    await auditSkipped(env, sellerId, orderId, eligibility.reason);
    return { skipped: true, reason: eligibility.reason };
  }

  const rules = await getItemMessageRules(env, sellerId, order.itemIds);
  const configured = buildMessageFromRules(order, rules);
  if (!configured.ok) {
    await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "SKIPPED", reason: configured.reason });
    await auditSkipped(env, sellerId, orderId, configured.reason, { item_ids: order.itemIds });
    if (configured.reason.startsWith(ALERT_REASON.missingProductLink)) {
      await raisePostSaleAlert(env, { orderId, reason: ALERT_REASON.missingProductLink, title: "Link de entrega ausente", severity: "warning", metadata: { configured_reason: configured.reason, item_ids: order.itemIds } });
    }
    if (configured.reason.startsWith(ALERT_REASON.noRule)) {
      await raisePostSaleAlert(env, { orderId, reason: ALERT_REASON.noRule, title: "Venda de anúncio sem mensagem pós-venda", severity: "warning", metadata: { configured_reason: configured.reason, item_ids: order.itemIds } });
    }
    return { skipped: true, reason: configured.reason };
  }

  const deliveryContext = buildDeliveryContext(order, rules, configured.text);
  const conversationId = order.packId || orderId;
  const policy = await fetchMessagePolicy(env, conversationId, sellerId, configured.text);
  if (!policy.allowed) {
    await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "SKIPPED", reason: policy.reason });
    await auditSkipped(env, sellerId, orderId, policy.reason, { item_ids: order.itemIds, pack_id: conversationId, policy_details: policy.details || null });
    if (POLICY_ALERT_TITLES[policy.reason]) {
      await raisePostSaleAlert(env, { orderId, reason: policy.reason, title: POLICY_ALERT_TITLES[policy.reason], severity: "warning", metadata: { seller_id: sellerId, pack_id: conversationId, policy_details: policy.details || null } });
    }
    return { skipped: true, reason: policy.reason };
  }

  const mode = String(env.ML_AUTOMATION_MODE || "dry-run").toLowerCase();
  if (mode !== "production") {
    await recordMessageAttempt(env, { idempotencyKey: key, orderId, packId: conversationId, status: "DRY_RUN", httpStatus: 0, response: { reason: "CONFIGURED_MESSAGE_WOULD_BE_SENT" }, moderationStatus: "not_sent", context: deliveryContext });
    await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "DRY_RUN", reason: "CONFIGURED_MESSAGE_WOULD_BE_SENT" });
    await auditOutcome(env, { sellerId, orderId, action: POST_SALE_ACTIONS.dryRun, reason: "CONFIGURED_MESSAGE_WOULD_BE_SENT", metadata: { item_ids: order.itemIds, buyer: deliveryContext.buyer } });
    return { dryRun: true, orderId, packId: conversationId, itemIds: order.itemIds, charLimit: policy.charLimit };
  }

  if (!await claimAutomationSend(env, key)) return { duplicate: true, state: "SENDING", reason: "SEND_ALREADY_CLAIMED" };

  let response;
  try {
    response = await sendPostSaleMessage(env, { packId: conversationId, sellerId, orderId, text: policy.text, idempotencyKey: key, deliveryContext, channel: policy.channel || null });
  } catch (error) {
    const moderated = Boolean(error?.moderationStatus && error.moderationStatus !== "unknown");
    const reason = moderated ? ALERT_REASON.moderated : ALERT_REASON.sendFailed;
    await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "FAILED", reason });
    await auditOutcome(env, { sellerId, orderId, action: moderated ? POST_SALE_ACTIONS.moderated : POST_SALE_ACTIONS.failed, reason, metadata: { status_code: Number(error?.statusCode || 0), moderation_status: error?.moderationStatus || null } });
    await raisePostSaleAlert(env, { orderId, reason, title: moderated ? "Mensagem bloqueada pelo Mercado Livre" : "Falha no envio pós-venda", severity: moderated ? "warning" : "critical", metadata: { seller_id: sellerId, status_code: Number(error?.statusCode || 0), moderation_status: error?.moderationStatus || null } });
    throw error;
  }

  const messageId = response?.id || response?.message_id || null;
  await setRun(env, { idempotencyKey: key, sellerId, orderId, state: "SENT", reason: "MESSAGE_SENT", messageId });
  await auditOutcome(env, { sellerId, orderId, action: POST_SALE_ACTIONS.sent, reason: "MESSAGE_SENT", metadata: { message_id: messageId, item_ids: order.itemIds } });
  await openLicenseRequest(env, { order, sellerId, conversationId, rules: rules.filter((rule) => order.itemIds.includes(String(rule.item_id))) });
  return { sent: true, orderId, itemIds: order.itemIds, messageId };
}

async function processNewMessage(env, payload) {
  await wakeLicenseRequests(env, payload.user_id);
  return { licenses: await processDueLicenseRequests(env) };
}

export async function processOneQueuedEvent(env) {
  const event = await claimNextWebhook(env);
  if (!event) return { processed: false };
  try {
    const payload = JSON.parse(event.payload);
    const result = event.topic === "orders_v2"
      ? await processOrderEvent(env, payload)
      : event.topic === "messages" && payload?.actions?.includes?.("created")
        ? await processNewMessage(env, payload)
        : { ignored: true, reason: "UNSUPPORTED_TOPIC" };
    await finishWebhook(env, event.event_key);
    return { processed: true, eventKey: event.event_key, result };
  } catch (error) {
    const retryable = isRetryableProcessingError(error);
    const status = await failWebhook(env, event, error, retryable);
    const orderId = event.topic === "orders_v2" ? parseOrderId(event.resource) : null;
    if (orderId && !status.retry) {
      await raisePostSaleAlert(env, { orderId, reason: ALERT_REASON.gaveUp, title: "Pós-venda não foi enviado", severity: "critical", metadata: { error: String(error?.message || error).slice(0, 200), status_code: Number(error?.statusCode || 0) } });
    }
    return { processed: true, eventKey: event.event_key, error: error.message, retry: status.retry };
  }
}

export async function drainQueue(env, max = 10) {
  const results = [];
  for (let i = 0; i < max; i += 1) {
    const result = await processOneQueuedEvent(env);
    if (!result.processed) break;
    results.push(result);
  }
  return results;
}
