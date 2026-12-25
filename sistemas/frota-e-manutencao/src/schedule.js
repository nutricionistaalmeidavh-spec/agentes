import { createQueries } from '../shared/query.mjs';

// Todas as situações anteriores a concluído ou cancelado, nos três fluxos.
const OPEN_STATUSES = ['draft', 'planned', 'authorized', 'in-progress', 'in-transit'];

/** Agenda única de manutenção, serviços externos e fretes ainda não encerrados. */
export function createSchedule({ persistence, transport }) {
  const queries = createQueries(persistence);
  const pending = (collection) => queries.select(collection, { where: [['status', 'in', OPEN_STATUSES]] });
  async function load() {
    const [maintenance, services, freights] = await Promise.all([
      pending('maintenance.work-orders'),
      pending('commercial.service-orders'),
      pending('freight.orders').then(transport.withExpenses),
    ]);
    const items = [
      ...maintenance.map((x) => ({
        ...x,
        payload: { ...x.payload, agendaType: 'Manutenção', scheduledAt: x.payload.openedAt },
      })),
      ...services.map((x) => ({
        ...x,
        id: 'service:' + x.id,
        payload: {
          ...x.payload,
          id: 'service:' + x.id,
          title: x.payload.description,
          agendaType: 'Serviço externo',
        },
      })),
      ...freights.map((x) => ({
        ...x,
        id: 'freight:' + x.id,
        payload: {
          ...x.payload,
          id: 'freight:' + x.id,
          title: x.payload.cargoDescription,
          assetId: x.payload.vehicleAssetId,
          scheduledAt: x.payload.departedAt ?? x.payload.createdAt,
          agendaType: 'Frete',
        },
      })),
    ];
    return {
      rows: items.sort((a, b) =>
        String(a.payload.scheduledAt ?? '').localeCompare(String(b.payload.scheduledAt ?? '')),
      ),
    };
  }
  return { kind: 'calendar', load };
}
