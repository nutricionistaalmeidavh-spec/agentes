import { createProductInventoryService } from '../shared/core.mjs';
export const createInventoryService = (p) => createProductInventoryService(p, { namespace: 'fleet-maintenance:fleet' });
