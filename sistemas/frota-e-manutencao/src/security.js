import { createProductSecurity } from '../shared/core.mjs';
export const SECURITY_POLICY = Object.freeze({
  admin: ['*'],
  'fleet-manager': [
    'tracking:read',
    'fleet:read',
    'fleet:write',
    'fleet:archive',
    'inventory:read',
    'inventory:write',
    'finance:read',
    'finance:write',
    'reports:read',
    'users:read',
    'audit:read',
    'session:revoke',
  ],
  operator: ['fleet:read', 'fleet:write', 'inventory:read', 'reports:read', 'session:revoke'],
  driver: ['driver:read', 'driver:write', 'session:revoke'],
  viewer: ['fleet:read', 'reports:read', 'session:revoke'],
});
export const PRESENTATION_ACCESS = Object.freeze({
  defaultRead: 'fleet:read',
  defaultWrite: 'fleet:write',
  screens: Object.freeze({
    'driver-workspace': { read: 'driver:read', write: 'driver:write' },
    readings: { actions: { correct: 'settings:admin' } },
    fuelings: { actions: { correct: 'settings:admin' } },
    field: {
      read: 'fleet:read',
      write: 'fleet:write',
      actions: { saveTemplate: 'fleet:archive', submit: 'fleet:write', logExecution: 'fleet:write' },
    },
    analytics: { read: 'finance:read', write: 'finance:read' },
    payables: { read: 'finance:read', write: 'finance:write' },
    'freight-receivables': { read: 'finance:read', write: 'finance:write' },
    tracking: {
      read: 'tracking:read',
      write: 'settings:admin',
      actions: {
        history: 'tracking:read',
        export: 'tracking:read',
        orderHistory: 'tracking:read',
        searchAlerts: 'tracking:read',
        telemetryReport: 'tracking:read',
      },
    },
    fleet: {
      read: 'fleet:read',
      write: 'fleet:write',
      actions: { remove: 'fleet:archive', reactivate: 'fleet:archive', purge: 'fleet:purge' },
    },
    inventory: { read: 'inventory:read', write: 'inventory:write' },
    'fleet-administration': { read: 'finance:read', write: 'finance:write' },
    finance: { read: 'finance:read', write: 'finance:write' },
    receivables: { read: 'finance:read', write: 'finance:write' },
    'equipment-plans': { read: 'fleet:read', write: 'fleet:write' },
    'service-orders': {
      read: 'fleet:read',
      write: 'fleet:write',
      actions: {
        evidence: 'fleet:read',
        revise: 'finance:write',
        authorize: 'finance:write',
        complete: 'finance:write',
        cancel: 'finance:write',
      },
    },
    freights: { read: 'fleet:read', write: 'fleet:write', actions: { tripExpense: 'finance:write' } },
    reports: {
      read: 'reports:read',
      write: 'reports:read',
      actions: { dossier: 'finance:read', emitDossier: 'finance:read', saveDossier: 'finance:write' },
    },
    settings: { read: 'settings:admin', write: 'settings:admin' },
  }),
});
export const createSecurityService = (p) =>
  createProductSecurity(p, {
    productId: 'fleet-maintenance',
    policyDefinition: SECURITY_POLICY,
    presentationAccess: PRESENTATION_ACCESS,
  });
