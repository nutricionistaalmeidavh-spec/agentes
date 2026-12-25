import { createQueries } from '../shared/query.mjs';
const ASSIGNMENTS = 'driver.assignments';
export function createDriverWorkspace({ persistence, security, transport }) {
  const q = createQueries(persistence);
  const identity = async (actor) =>
    (await persistence.getRecord(ASSIGNMENTS, actor?.id ?? ''))?.payload.driverPartyId ?? null;
  async function assign(i, { actor } = {}) {
    if (!actor?.roles?.includes('admin')) throw Error('Somente administrador.');
    const user = (await security.accounts()).find((u) => u.id === i.userId && u.roles.includes('driver'));
    if (!user) throw Error('Selecione conta com perfil Motorista.');
    const existing = await persistence.getRecord(ASSIGNMENTS, user.id);
    const driverPartyId = i.driverPartyId || null;
    if (driverPartyId) {
      const driver = await persistence.getRecord('fleet.drivers', driverPartyId);
      if (!driver || driver.payload.status === 'inactive') throw Error('Motorista inválido.');
      if (
        (await q.select(ASSIGNMENTS, { where: [['driverPartyId', 'eq', driverPartyId]] })).some((r) => r.id !== user.id)
      )
        throw Error('Motorista já vinculado a outra conta.');
    }
    return persistence.putRecord(
      ASSIGNMENTS,
      user.id,
      { userId: user.id, driverPartyId },
      { expectedVersion: existing?.version ?? 0 },
    );
  }
  const safe = ({ id, version, payload: p }) => ({
    id,
    version,
    origin: p.origin,
    destination: p.destination,
    cargoDescription: p.cargoDescription,
    vehicleAssetId: p.vehicleAssetId,
    status: p.status,
    departedAt: p.departedAt,
    events: p.statusEvents ?? [],
  });
  async function load({ actor } = {}) {
    const driver = await identity(actor);
    if (!driver) return { assigned: false, rows: [] };
    const rows = await q.select('freight.orders', {
      where: [
        ['driverPartyId', 'eq', driver],
        ['status', 'eq', 'in-transit'],
      ],
    });
    return { assigned: true, rows: rows.map(safe) };
  }
  async function event(i, { actor } = {}) {
    const driver = await identity(actor);
    const r = await persistence.getRecord('freight.orders', String(i.id ?? ''));
    if (!driver || r?.payload.driverPartyId !== driver || r.payload.status !== 'in-transit')
      throw Error('Viagem não atribuída a esta conta.');
    const location = String(i.location ?? '')
        .trim()
        .slice(0, 180),
      notes = String(i.notes ?? '')
        .trim()
        .slice(0, 500);
    if (!['loading', 'in-transit', 'delivered'].includes(i.status)) throw Error('Evento inválido.');
    if (Number(i.expectedVersion) !== r.version) throw Error('Viagem atualizada. Recarregue.');
    await transport.screens.freights.actions.event({
      id: r.id,
      expectedVersion: r.version,
      status: i.status,
      location,
      notes,
      occurredAt: new Date().toISOString(),
    });
    return { recorded: true };
  }
  const assignments = async () => ({
    drivers: await q.select('fleet.drivers', { fields: ['partyId', 'name', 'status'] }),
    assignments: await q.select(ASSIGNMENTS, { fields: ['userId', 'driverPartyId'] }),
  });
  return { assign, assignments, screen: { kind: 'workspace', load, actions: { event } } };
}
