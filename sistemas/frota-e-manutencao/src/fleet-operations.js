import { createQueries } from '../shared/query.mjs';
import { createFleetDocument, createFleetTire, createFleetFueling, createFleetSupplier } from './catalog.js';
import { installFleetTire, removeFleetTire } from './operations.js';

const fail = (message) => {
  throw new Error(message);
};
const idOf = (value, label) => {
  const s = String(value ?? '').trim();
  if (!s) fail('Informe ' + label + '.');
  return s;
};
const compare = (record, expected) => {
  if (expected != null && Number(expected) !== (record?.version ?? 0))
    fail('Registro foi atualizado em outra operação. Reabra antes de salvar.');
};

export function createOperationalServices({ persistence, fleet, inventory, assertVehicle }) {
  const queries = createQueries(persistence);
  async function save(repo, id, payload, make, { createOnly = false } = {}) {
    const old = await repo.get(id);
    compare(old, payload.expectedVersion);
    if (createOnly && old) fail('Registro já existe.');
    const next = make({ ...old?.payload, ...payload });
    return repo.save(next, { expectedVersion: old?.version ?? 0 });
  }
  async function stockSnapshot() {
    const [ledger, completed] = await Promise.all([
      inventory.snapshot(),
      queries.select('maintenance.work-orders', { where: [['status', 'eq', 'completed']] }),
    ]);
    const state = structuredClone(ledger.state ?? {});
    const events = [...(ledger.events ?? [])];
    for (const rec of completed) {
      for (const item of rec.payload.items ?? []) {
        if (item.type !== 'part' || !item.sku) continue;
        const cur = state[item.sku] ?? { sku: item.sku, onHand: 0, reserved: 0 };
        state[item.sku] = { ...cur, onHand: cur.onHand - Number(item.quantity) };
        events.push({
          type: 'maintenance-consumption',
          sku: item.sku,
          quantity: item.quantity,
          orderId: rec.payload.id,
          occurredAt: rec.payload.completedAt,
        });
      }
    }
    return { ...ledger, state, events };
  }
  async function verifyParts(order) {
    const stock = await stockSnapshot(),
      needed = new Map();
    for (const item of order.items ?? []) {
      if (item.type !== 'part') continue;
      if (!item.sku) fail('Peça da OS sem código SKU: ' + item.description);
      needed.set(item.sku, (needed.get(item.sku) ?? 0) + Number(item.quantity));
    }
    for (const [sku, quantity] of needed) {
      const item = stock.state[sku];
      if (!item || Number(item.onHand ?? 0) - Number(item.reserved ?? 0) < quantity)
        fail('Estoque insuficiente para ' + sku + '. Receba as peças antes de concluir a OS.');
    }
  }
  async function applyStock(input, kind) {
    if (kind === 'out') {
      const snapshot = await stockSnapshot(),
        item = snapshot.state[String(input.sku)];
      if (!item || Number(item.onHand ?? 0) - Number(item.reserved ?? 0) < Number(input.quantity))
        fail('Estoque insuficiente para saída da peça.');
    }
    return inventory.apply({ ...input, kind });
  }
  async function reserveStock(sku, quantity, meta = {}) {
    const snapshot = await stockSnapshot(),
      item = snapshot.state[String(sku)];
    if (!item || Number(item.onHand ?? 0) - Number(item.reserved ?? 0) < Number(quantity))
      fail('Estoque insuficiente para reserva.');
    return inventory.reserve(sku, quantity, meta);
  }
  const screens = {
    suppliers: {
      kind: 'table-form',
      load: async () => ({ rows: await fleet.suppliers.list() }),
      actions: {
        save: (input) => save(fleet.suppliers, idOf(input.partyId, 'código do fornecedor'), input, createFleetSupplier),
      },
    },
    documents: {
      kind: 'table-form',
      load: async () => ({ rows: await fleet.documents.list() }),
      actions: {
        save: async (input) => {
          await assertVehicle(input.assetId);
          return save(fleet.documents, idOf(input.id, 'código do documento'), input, createFleetDocument);
        },
      },
    },
    tires: {
      kind: 'table-form',
      load: async () => ({ rows: await fleet.tires.list() }),
      actions: {
        save: (input) => save(fleet.tires, idOf(input.id, 'código do pneu'), input, createFleetTire),
        install: async ({ id, assetId, position, odometer, expectedVersion }) => {
          const current = await fleet.tires.get(id);
          if (!current) fail('Pneu não encontrado.');
          compare(current, expectedVersion);
          const vehicle = await assertVehicle(assetId);
          if (Number(odometer) < Number(vehicle.payload.odometer ?? 0))
            fail('Quilometragem menor que a leitura atual.');
          const mounted = await queries.select('fleet.tires', {
            fields: ['$id'],
            where: [
              ['status', 'eq', 'installed'],
              ['assetId', 'eq', assetId],
              ['position', 'eq', position],
            ],
          });
          if (mounted.some((x) => x.$id !== id)) fail('Essa posição já possui um pneu instalado.');
          return fleet.tires.save(installFleetTire(current.payload, { assetId, position, odometer }), {
            expectedVersion: current.version,
          });
        },
        remove: async ({ id, odometer, reason, expectedVersion }) => {
          const current = await fleet.tires.get(id);
          if (!current) fail('Pneu não encontrado.');
          compare(current, expectedVersion);
          await assertVehicle(current.payload.assetId);
          return fleet.tires.save(removeFleetTire(current.payload, { odometer, reason }), {
            expectedVersion: current.version,
          });
        },
      },
    },
    fuelings: {
      kind: 'table-form',
      load: async () => ({ rows: await fleet.fuelings.list() }),
      actions: {
        correct: async ({ id, odometer, expectedVersion, reason }, { actor } = {}) => {
          if (!actor?.roles.includes('admin')) throw Error('Somente administrador.');
          const row = await fleet.fuelings.get(id);
          if (!row || row.version !== expectedVersion) throw Error('Recarregue o abastecimento.');
          if (!Number.isFinite(odometer) || odometer < 0 || !String(reason ?? '').trim())
            throw Error('Informe km e justificativa.');
          return fleet.fuelings.save(
            {
              ...row.payload,
              odometer,
              correction: {
                previous: row.payload.odometer,
                reason: String(reason).trim(),
                by: actor.username,
                at: new Date().toISOString(),
              },
            },
            { expectedVersion },
          );
        },
        create: async (input) => {
          const vehicle = await assertVehicle(input.assetId);
          if (
            input.odometer > Number(vehicle.payload.odometer ?? 0) + 50000 &&
            vehicle.payload.odometer > 0 &&
            !input.confirmJump
          )
            fail('Salto superior a 50.000 km. Confira a leitura e confirme o salto.');
          if (input.supplierPartyId && !(await fleet.suppliers.get(input.supplierPartyId)))
            fail('Fornecedor não encontrado.');
          if (input.driverPartyId && !(await fleet.drivers.get(input.driverPartyId))) fail('Motorista não encontrado.');
          const fuel = createFleetFueling({ ...input, historical: false, originalTotalMinor: null });
          return fleet.fuelings.save(fuel, { expectedVersion: 0 });
        },
      },
    },
  };
  return Object.freeze({
    screens,
    stockSnapshot,
    verifyParts,
    applyStock,
    reserveStock,
  });
}
