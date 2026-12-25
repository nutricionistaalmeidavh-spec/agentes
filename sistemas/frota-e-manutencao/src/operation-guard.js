import { createQueries } from '../shared/query.mjs';

/** Impede iniciar operação com veículo arquivado, reprovado em checklist crítico ou já ocupado. */
export function createOperationGuard({ persistence, assertVehicle, blocked }) {
  const queries = createQueries(persistence);
  return async function guard(screen, action, input) {
    let assetId = null;
    if (
      ['work-orders', 'service-orders', 'fuelings', 'equipment', 'preventive-plans', 'readings', 'checklists'].includes(
        screen,
      ) &&
      ['create', 'save'].includes(action) &&
      input.assetId
    ) {
      const a = await assertVehicle(input.assetId);
      if (a.payload.archivedAt) throw Error('Veículo arquivado e indisponível.');
    }
    if (screen === 'work-orders' && action === 'start')
      assetId = (await persistence.getRecord('maintenance.work-orders', input.id))?.payload.assetId;
    if (screen === 'service-orders' && action === 'start')
      assetId = (await persistence.getRecord('commercial.service-orders', input.id))?.payload.assetId;
    if (screen === 'freights' && action === 'dispatch') assetId = input.vehicleAssetId;
    if (screen === 'tires' && action === 'install' && input.assetId) {
      const a = await assertVehicle(input.assetId);
      if (a.payload.archivedAt) throw Error('Veículo arquivado e indisponível.');
    }
    if (!assetId) return;
    const asset = await assertVehicle(assetId);
    if (screen !== 'work-orders' && (await blocked(assetId)))
      throw Error('Veículo indisponível: checklist crítico reprovado.');
    if (asset.payload.archivedAt) throw Error('Veículo arquivado e indisponível para operação.');
    const using = (collection, field, status) =>
      queries.select(collection, {
        fields: ['$id'],
        where: [
          ['status', 'eq', status],
          [field, 'eq', assetId],
        ],
      });
    const [maintenance, services, freights, rents] = await Promise.all([
      using('maintenance.work-orders', 'assetId', 'in-progress'),
      using('commercial.service-orders', 'assetId', 'in-progress'),
      using('freight.orders', 'vehicleAssetId', 'in-transit'),
      queries.select('fleet.rentals', {
        where: [
          ['assetId', 'eq', assetId],
          ['status', 'eq', 'active'],
          ['from', 'lte', new Date().toISOString().slice(0, 10)],
        ],
      }),
    ]);
    const occupied =
      maintenance.some((r) => !(screen === 'work-orders' && r.$id === input.id)) ||
      services.some((r) => !(screen === 'service-orders' && r.$id === input.id)) ||
      freights.some((r) => !(screen === 'freights' && r.$id === input.id));
    if (rents.length && screen !== 'work-orders') throw Error('Veículo em locação ativa.');
    if (occupied) throw Error('Veículo indisponível: ocupado em manutenção, serviço externo ou outra viagem.');
  };
}
