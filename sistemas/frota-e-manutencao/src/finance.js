import { localMidnight } from './analytics.js';
import { createFinancialEntry } from '../shared/core.mjs';
export function createFleetExpense({
  id,
  assetId,
  amountMinor,
  category,
  description,
  dueDate = null,
  partyId = null,
  occurredAt = new Date().toISOString(),
  paymentDate = null,
  paymentMethod = null,
} = {}) {
  const date = (v, label) => {
    if (!Number.isFinite(Date.parse(v))) throw Error('Data inválida: ' + label);
    return new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? localMidnight(v) : v).toISOString();
  };
  const occurred = date(occurredAt, 'competência'),
    due = dueDate ? date(dueDate, 'vencimento') : null,
    paid = paymentDate ? date(paymentDate, 'pagamento') : null;
  const method = paymentMethod ? String(paymentMethod).trim().toLowerCase() : null;
  const entry = createFinancialEntry({
    id,
    direction: 'expense',
    amountMinor,
    description,
    dueDate: due,
    partyId,
    allocation: { kind: 'vehicle', id: assetId },
    metadata: { category, assetId, occurredAt: occurred },
  });
  return Object.freeze({
    ...entry,
    occurredAt: occurred,
    paymentMethod: method,
    status: paid ? 'settled' : 'open',
    settlements: paid ? [{ id: id + ':payment', amountMinor, receivedAt: paid, paidAt: paid, method }] : [],
  });
}
