const numeric = (value, label) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new TypeError(label + ' deve ser zero ou positivo.');
  return n;
};
/** Cadastro, leituras, arquivamento e exclusão de veículos. */
export function createVehicleService({ persistence, fleet }) {
  async function assertVehicle(assetId) {
    const v = await fleet.vehicles.get(String(assetId ?? ''));
    if (!v) throw new Error('Veículo não encontrado. Cadastre-o antes de continuar.');
    return v;
  }
  async function vehicleReferences(id) {
    const result = [];
    for (const c of await persistence.listCollections({ includeDeleted: true })) {
      if (c === 'fleet.vehicles' || c.startsWith('security-')) continue;
      for (const r of await persistence.listRecords(c, { includeDeleted: true })) {
        const v = r.payload;
        if (
          v.assetId === id ||
          v.vehicleAssetId === id ||
          (v.allocation?.kind === 'vehicle' && v.allocation.id === id) ||
          v.metadata?.vehicleAssetId === id
        ) {
          result.push({
            collection: c,
            id: r.id,
            status: v.status ?? (v.active === true ? 'active' : null),
            deletedAt: r.deletedAt,
          });
        }
      }
    }
    return result;
  }
  async function archiveVehicle({ id, expectedVersion }) {
    const current = await assertVehicle(id);
    if (expectedVersion != null && Number(expectedVersion) !== current.version) throw Error('Veículo atualizado.');
    const refs = await vehicleReferences(id);
    if ((await persistence.getRecord('tracking.links', id))?.payload.active)
      throw Error('Revogue o dispositivo GPS antes de arquivar o veículo.');
    if (
      refs.some(
        (r) =>
          !r.deletedAt &&
          ((['maintenance.work-orders', 'commercial.service-orders', 'freight.orders'].includes(r.collection) &&
            !['completed', 'cancelled'].includes(r.status)) ||
            (r.collection === 'fleet.tires' && r.status === 'installed') ||
            (r.collection === 'fleet.rentals' && r.status === 'active') ||
            (r.collection === 'tracking.links' && r.status === 'active')),
      )
    )
      throw Error('Veículo possui vínculos operacionais ativos.');
    return fleet.vehicles.save(
      { ...(await persistence.getRecord('fleet.vehicles', id)).payload, archivedAt: new Date().toISOString() },
      { expectedVersion: current.version },
    );
  }
  async function purgeVehicle({ id, confirmation, expectedVersion }) {
    const current = await persistence.getRecord('fleet.vehicles', id, { includeDeleted: true });
    if (!current) throw Error('Veículo não encontrado.');
    if (confirmation !== id) throw Error('Confirmação inválida: digite o código exato do veículo.');
    if (expectedVersion != null && Number(expectedVersion) !== current.version) throw Error('Veículo atualizado.');
    if ((await vehicleReferences(id)).length)
      throw Error('Exclusão definitiva impedida: existe vínculo histórico. Arquive o veículo.');
    return persistence.purgeRecord('fleet.vehicles', id, { expectedVersion: current.version });
  }
  async function reactivateVehicle({ id, expectedVersion }) {
    const current = await assertVehicle(id);
    if (expectedVersion != null && Number(expectedVersion) !== current.version) throw Error('Veículo atualizado.');
    return fleet.vehicles.save(
      { ...(await persistence.getRecord('fleet.vehicles', id)).payload, archivedAt: null },
      { expectedVersion: current.version },
    );
  }
  async function saveVehicle(input) {
    const { expectedVersion, archivedAt: _archive, ...changes } = input ?? {};
    const id = String(changes.assetId ?? '').trim(),
      existing = id ? await fleet.vehicles.get(id) : null;
    const plate = String(changes.plate ?? existing?.payload.plate ?? '')
      .trim()
      .toUpperCase();
    if (plate && !/^[A-Z]{3}-?\d[0-9A-Z]\d{2}$/.test(plate) && !/^MAQ-[A-Z0-9]{1,16}$/.test(plate))
      throw Error('Placa inválida. Para máquina, use MAQ-código.');
    if (!id || !plate) throw new Error('Informe o código e a placa do veículo.');
    const odometer = numeric(changes.odometer ?? existing?.payload.odometer ?? 0, 'Quilometragem'),
      hourmeter = numeric(changes.hourmeter ?? existing?.payload.hourmeter ?? 0, 'Horímetro');
    if (
      existing &&
      (odometer < Number(existing.payload.odometer ?? 0) || hourmeter < Number(existing.payload.hourmeter ?? 0))
    )
      throw new Error('Leituras não podem diminuir. Use uma leitura igual ou superior à anterior.');
    const version = existing?.version ?? 0;
    if (expectedVersion != null && Number(expectedVersion) !== version)
      throw new Error('Este veículo mudou desde que foi aberto. Atualize a lista antes de salvar.');
    if (
      (await fleet.vehicles.plates()).some(
        (v) => v.assetId !== id && v.plate?.replace('-', '') === plate.replace('-', ''),
      )
    )
      throw Error('Placa já cadastrada.');
    const raw = existing ? await persistence.getRecord('fleet.vehicles', id) : null;
    const stored = raw && odometer === existing.payload.odometer ? raw.payload.odometer : odometer;
    const next = {
      ...existing?.payload,
      ...changes,
      assetId: id,
      plate,
      odometer: stored,
      hourmeter: raw && hourmeter === existing.payload.hourmeter ? raw.payload.hourmeter : hourmeter,
      metadata: { ...existing?.payload.metadata, ...changes.metadata },
    };
    return fleet.vehicles.save(next, { expectedVersion: version });
  }
  async function recordVehicleReading(input) {
    const { assetId, expectedVersion, ...changes } = input ?? {};
    const existing = await assertVehicle(assetId);
    const current = existing.payload;
    const odometer = numeric(changes.odometer ?? current.odometer, 'Quilometragem'),
      hourmeter = numeric(changes.hourmeter ?? current.hourmeter, 'Horímetro');
    if (odometer < current.odometer || hourmeter < current.hourmeter)
      throw new Error('Leituras não podem voltar no tempo. Confira os valores atuais.');
    if (expectedVersion != null && Number(expectedVersion) !== existing.version)
      throw new Error('Este veículo recebeu outra atualização. Reabra o registro antes de salvar.');
    const when = changes.recordedAt ? new Date(changes.recordedAt) : new Date();
    if (!Number.isFinite(when.getTime())) throw new Error('Data da leitura inválida.');
    if (changes.odometer == null && changes.hourmeter == null) throw Error('Informe ao menos uma leitura.');
    if (odometer > current.odometer + 50000 && current.odometer > 0 && changes.confirmJump !== true)
      throw Error('Salto superior a 50.000 km. Confira e confirme a leitura.');
    const raw = (await persistence.getRecord('fleet.vehicles', assetId)).payload;
    return fleet.vehicles.save(
      {
        ...raw,
        odometer:
          changes.odometer == null || (odometer === current.odometer && !changes.confirmMeasurement)
            ? raw.odometer
            : odometer,
        hourmeter:
          changes.hourmeter == null || (hourmeter === current.hourmeter && !changes.confirmMeasurement)
            ? raw.hourmeter
            : hourmeter,
        lastReadingAt: when.toISOString(),
      },
      { expectedVersion: existing.version },
    );
  }
  return Object.freeze({
    assertVehicle,
    archive: archiveVehicle,
    purge: purgeVehicle,
    reactivate: reactivateVehicle,
    save: saveVehicle,
    recordReading: recordVehicleReading,
  });
}
