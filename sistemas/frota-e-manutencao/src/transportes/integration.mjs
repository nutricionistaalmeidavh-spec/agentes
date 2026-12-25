import { reportFilter } from '../refinements.js';
import { createEntityRepository, createFinancialEntry } from '../../shared/core.mjs';
import { createQueries } from '../../shared/query.mjs';
import { hasPeriod, periodWhere } from '../periods.js';
import { createFleetDriver } from '../catalog.js';
import {
  createFreightContract,
  calculateFreightPrice,
  createRoutePlan,
  createFreightOrder,
  dispatchFreight,
  completeFreight,
  addFreightStatusEvent,
  registerFreightIncident,
  cancelFreight,
} from './domain.mjs';

const must = (x, label) => {
  if (!x) throw new Error(label + ' não encontrado.');
  return x;
};
const identity = (x) => String(x ?? '').trim();
export function createTransportIntegration({ persistence, fleet, finance }) {
  const drivers = fleet.drivers; // ÚNICO cadastro de motoristas do produto
  const contracts = createEntityRepository(persistence, { collection: 'freight.contracts' });
  const routes = createEntityRepository(persistence, { collection: 'freight.routes' });
  const queries = createQueries(persistence);
  const orders = createEntityRepository(persistence, { collection: 'freight.orders' });
  async function mutate({ id, expectedVersion }, transform) {
    const current = must(await orders.get(identity(id)), 'Frete');
    if (expectedVersion != null && Number(expectedVersion) !== current.version)
      throw new Error('O frete foi atualizado. Atualize a lista antes de continuar.');
    return orders.save(await transform(current.payload), { expectedVersion: current.version });
  }
  async function saveExisting(repo, id, make, input, { idKey = 'id' } = {}) {
    const current = await repo.get(id);
    if (input.expectedVersion != null && Number(input.expectedVersion) !== (current?.version ?? 0))
      throw new Error('Cadastro atualizado. Reabra antes de salvar.');
    const entity = make({ ...current?.payload, ...input, [idKey]: id });
    return repo.save(entity, { expectedVersion: current?.version ?? 0 });
  }
  /** Acrescenta despesas vinculadas e margem aos fretes informados. */
  async function withExpenses(records) {
    const expensesByFreight = new Map();
    for (const e of await queries.select('fleet-maintenance.finance', {
      fields: ['id', 'description', 'metadata.category', 'amountMinor', 'allocation.id'],
      where: [
        ['allocation.kind', 'eq', 'freight'],
        ['direction', 'eq', 'expense'],
      ],
    })) {
      const expenses = expensesByFreight.get(e['allocation.id']) ?? [];
      expenses.push({
        id: e.id,
        description: e.description,
        category: e['metadata.category'] ?? 'other',
        amountMinor: e.amountMinor,
      });
      expensesByFreight.set(e['allocation.id'], expenses);
    }
    return records.map((record) => {
      const expenses = expensesByFreight.get(record.payload.id) ?? [];
      const expenseMinor = expenses.reduce((sum, x) => sum + x.amountMinor, 0);
      return {
        ...record,
        payload: { ...record.payload, expenses, expenseMinor, marginMinor: record.payload.priceMinor - expenseMinor },
      };
    });
  }
  const screens = {
    drivers: {
      kind: 'table-form',
      load: async () => ({ rows: await drivers.list() }),
      actions: {
        save: async (input) => {
          const id = identity(input.partyId);
          if (!id) throw new Error('Informe o código do motorista.');
          return saveExisting(drivers, id, createFleetDriver, input, { idKey: 'partyId' });
        },
      },
    },
    'freight-routes': {
      kind: 'table-form',
      load: async () => ({ rows: await routes.list() }),
      actions: {
        save: async (input) => {
          const id = identity(input.id);
          if (!id) throw new Error('Informe o código da rota.');
          return saveExisting(routes, id, createRoutePlan, input);
        },
      },
    },
    'freight-contracts': {
      kind: 'table-form',
      load: async () => ({ rows: await contracts.list() }),
      actions: {
        save: async (input) => {
          const id = identity(input.id);
          if (!id) throw new Error('Informe o código do contrato.');
          return saveExisting(contracts, id, createFreightContract, input);
        },
      },
    },
    freights: {
      kind: 'workflow',
      load: async () => ({ rows: await withExpenses(await orders.list()) }),
      actions: {
        create: async (input) => {
          let details = { ...input },
            priceMinor = input.priceMinor;
          if (input.routeId) {
            const route = must(await routes.get(identity(input.routeId)), 'Rota').payload;
            if (route.origin !== input.origin || route.destination !== input.destination)
              throw new Error('Origem e destino devem corresponder à rota selecionada.');
            details.distanceKm = route.distanceKm;
          }
          if (input.contractId) {
            const contract = must(await contracts.get(identity(input.contractId)), 'Contrato').payload;
            if (contract.customerPartyId !== input.customerPartyId)
              throw new Error('O contrato pertence a outro cliente.');
            if (priceMinor == null)
              priceMinor = calculateFreightPrice(contract, {
                distanceKm: details.distanceKm ?? 0,
                weightKg: input.weightKg ?? 0,
              });
          }
          return orders.save(createFreightOrder({ ...details, priceMinor }), { expectedVersion: 0 });
        },
        dispatch: (input) =>
          mutate(input, async (current) => {
            const vehicle = must(await fleet.vehicles.get(identity(input.vehicleAssetId)), 'Veículo');
            const driver = must(await drivers.get(identity(input.driverPartyId)), 'Motorista');
            const active = (await queries.select('freight.orders', { where: [['status', 'eq', 'in-transit']] }))
              .map((x) => x.payload)
              .filter((x) => x.id !== current.id);
            if (active.some((x) => x.vehicleAssetId === input.vehicleAssetId))
              throw new Error('Veículo ocupado em outra viagem.');
            if (active.some((x) => x.driverPartyId === input.driverPartyId))
              throw new Error('Motorista ocupado em outra viagem.');
            if (driver.payload.status === 'inactive') throw new Error('Motorista inativo.');
            if (Date.parse(driver.payload.licenseExpiresAt) < Date.now()) throw new Error('CNH do motorista vencida.');
            if (Number(input.odometerStart) < Number(vehicle.payload.odometer ?? 0))
              throw new Error('Quilometragem de saída menor que a leitura atual do veículo.');
            return dispatchFreight(current, input);
          }),
        event: (input) => mutate(input, (current) => addFreightStatusEvent(current, input)),
        incident: (input) => mutate(input, (current) => registerFreightIncident(current, input)),
        complete: (input) =>
          mutate(input, (current) => {
            const done = completeFreight(current, input),
              dueDate = input.dueDate ? new Date(input.dueDate) : null;
            if (dueDate && !Number.isFinite(dueDate.getTime())) throw Error('Vencimento inválido.');
            return { ...done, dueDate: dueDate?.toISOString() ?? null, settlements: [] };
          }),
        cancel: (input) => mutate(input, (current) => cancelFreight(current, input)),
        tripExpense: async (input) => {
          const current = must(await orders.get(identity(input.id)), 'Frete');
          if (input.expectedVersion != null && Number(input.expectedVersion) !== current.version)
            throw new Error('O frete foi atualizado. Reabra antes de lançar a despesa.');
          if (!['in-transit', 'completed'].includes(current.payload.status))
            throw new Error('Despesa de viagem exige um frete despachado.');
          const id = identity(input.expenseId);
          if (!id) throw new Error('Identificador da despesa obrigatório.');
          if (
            /^(fuel:|maintenance:|commercial-income:|commercial-cost:|equipment-maintenance:|freight-income:|obligation:|rental:)/.test(
              id,
            )
          )
            throw Error('Código reservado a lançamento automático.');
          if (await finance.get(id, { includeDeleted: true }))
            throw new Error('Despesa já existente. Não foi duplicada.');
          const amountMinor = Number(input.amountMinor);
          const entry = createFinancialEntry({
            id,
            direction: 'expense',
            amountMinor,
            description: identity(input.description),
            allocation: { kind: 'freight', id: current.payload.id },
            metadata: {
              freightId: current.payload.id,
              vehicleAssetId: current.payload.vehicleAssetId,
              category: identity(input.category),
              occurredAt: new Date().toISOString(),
            },
          });
          return finance.save(entry, { expectedVersion: 0 });
        },
      },
    },
  };
  async function receivables(period) {
    return (
      await queries.select('freight.orders', {
        where: [['status', 'eq', 'completed'], ...(hasPeriod(period) ? periodWhere('completedAt', period) : [])],
      })
    ).map((r) => {
      const p = r.payload,
        settledMinor = (p.settlements ?? []).reduce((n, s) => n + s.amountMinor, 0);
      return {
        ...r,
        payload: {
          ...p,
          assetId: p.vehicleAssetId,
          amountMinor: p.priceMinor,
          settledMinor,
          balanceMinor: p.priceMinor - settledMinor,
        },
      };
    });
  }
  screens['freight-receivables'] = {
    kind: 'table-form',
    load: async (context = {}) => {
      const scope = reportFilter(context);
      return {
        rows: (await receivables(scope)).filter(
          (r) => scope.vehicle(r.payload.assetId) && scope.date(r.payload.completedAt),
        ),
      };
    },
    actions: {
      settle: (i) =>
        mutate(i, (p) => {
          if (p.status !== 'completed') throw Error('Frete não concluído.');
          const amountMinor = Number(i.amountMinor),
            prior = p.settlements ?? [],
            balance = p.priceMinor - prior.reduce((n, s) => n + s.amountMinor, 0);
          if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor > balance)
            throw Error('Valor excede o saldo ou é inválido.');
          return {
            ...p,
            settlements: [...prior, { id: crypto.randomUUID(), amountMinor, receivedAt: new Date().toISOString() }],
          };
        }),
    },
  };
  async function financeRecords(period) {
    return (await receivables(period)).map((r) => {
      const p = r.payload,
        id = 'freight-income:' + p.id;
      return {
        id,
        version: r.version,
        derived: true,
        collection: 'freight.orders',
        payload: {
          id,
          direction: 'income',
          amountMinor: p.priceMinor,
          description: 'Receita frete ' + p.id,
          allocation: { kind: 'freight', id: p.id },
          metadata: { category: 'freight', freightId: p.id, vehicleAssetId: p.vehicleAssetId },
          occurredAt: p.completedAt,
          dueDate: p.dueDate ?? null,
          status: p.balanceMinor === 0 ? 'settled' : 'open',
          settlements: p.settlements ?? [],
        },
      };
    });
  }
  async function reportRows() {
    const records = (await screens.freights.load()).rows;
    return records.map((r) => ({
      id: r.payload.id,
      vehicleAssetId: r.payload.vehicleAssetId ?? '',
      driverPartyId: r.payload.driverPartyId ?? '',
      origin: r.payload.origin,
      destination: r.payload.destination,
      status: r.payload.status,
      priceMinor: r.payload.priceMinor,
      expenseMinor: r.payload.expenseMinor,
      marginMinor: r.payload.marginMinor,
      distanceKm: r.payload.distanceKm ?? 0,
      completedAt: r.payload.completedAt,
      departedAt: r.payload.departedAt,
      createdAt: r.payload.createdAt,
    }));
  }
  async function dashboard() {
    const groups = await queries.aggregate('freight.orders', { groupBy: ['status'] });
    const count = (status) => groups.find((g) => g.status === status)?.count ?? 0;
    return {
      plannedFreights: count('planned'),
      inTransitFreights: count('in-transit'),
      completedFreights: count('completed'),
    };
  }
  /** Saldo dos fretes concluídos, sem eventos, incidentes e demais dados da viagem. */
  async function receivableBalances() {
    const found = await queries.select('freight.orders', {
      fields: ['id', 'priceMinor', 'settlements', 'dueDate'],
      where: [['status', 'eq', 'completed']],
    });
    return found.map(({ settlements, ...p }) => {
      const paid = typeof settlements === 'string' ? JSON.parse(settlements) : (settlements ?? []);
      return { ...p, balanceMinor: p.priceMinor - paid.reduce((n, s) => n + s.amountMinor, 0) };
    });
  }
  return Object.freeze({
    screens,
    reportRows,
    dashboard,
    financeRecords,
    receivables,
    receivableBalances,
    withExpenses,
  });
}
