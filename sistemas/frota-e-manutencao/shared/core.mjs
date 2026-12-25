const text = (v, l) => {
  if (typeof v !== 'string' || !v.trim()) throw new TypeError(`${l} is required.`);
  return v.trim();
};
export function createEntityRepository(persistence, { collection, idOf = (e) => e?.id, validate = (e) => e } = {}) {
  return Object.freeze({
    async save(entity, { expectedVersion } = {}) {
      const e = validate(entity),
        id = text(idOf(e), 'Entity id');
      return persistence.putRecord(collection, id, e, { expectedVersion });
    },
    get: (id, o) => persistence.getRecord(collection, text(id, 'Entity id'), o),
    list: (o) => persistence.listRecords(collection, o),
    remove: (id, o) => persistence.softDeleteRecord(collection, text(id, 'Entity id'), o),
    history: (id) => persistence.recordHistory(collection, text(id, 'Entity id')),
  });
}
export function createFinancialEntry({
  id,
  direction,
  amountMinor,
  description,
  currency = 'BRL',
  dueDate = null,
  partyId = null,
  allocation = null,
  metadata = {},
} = {}) {
  if (!['income', 'expense'].includes(direction)) throw new TypeError('Direction must be income or expense.');
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new TypeError('Amount must be positive.');
  return Object.freeze({
    id: text(id, 'Financial entry id'),
    direction,
    amountMinor,
    currency,
    description: text(description, 'Description'),
    dueDate,
    partyId,
    allocation: allocation ? Object.freeze({ ...allocation }) : null,
    status: 'open',
    settlements: Object.freeze([]),
    metadata: Object.freeze({ ...metadata }),
  });
}
export function createShellModel({ brand, capabilities = [], navigation = [] } = {}) {
  const set = new Set(capabilities);
  return Object.freeze({
    brand: Object.freeze({ ...brand }),
    capabilities: Object.freeze([...set]),
    navigation: Object.freeze(
      navigation.filter((i) => (i.requires ?? []).every((c) => set.has(c))).map((i) => Object.freeze({ ...i })),
    ),
  });
}
const labels = {
  save: 'Salvar',
  create: 'Criar',
  addItem: 'Adicionar item',
  authorize: 'Autorizar',
  start: 'Iniciar',
  complete: 'Concluir',
  cancel: 'Cancelar',
  remove: 'Excluir',
  receive: 'Receber',
  consume: 'Consumir',
  reserve: 'Reservar',
  release: 'Liberar',
  addExpense: 'Adicionar despesa',
  backup: 'Criar backup',
  restore: 'Restaurar',
  csv: 'Gerar CSV',
  issue: 'Emitir',
};
export function createFunctionalPresentation({ shell, screens = {}, services = {} } = {}) {
  const map = new Map();
  for (const item of shell.navigation) {
    const s = screens[item.id];
    if (!s) throw new Error(`Missing functional screen: ${item.id}.`);
    const actions = Object.freeze({ ...s.actions }),
      actionDefinitions = Object.freeze(
        Object.fromEntries(
          Object.keys(actions).map((n) => [
            n,
            { name: n, label: labels[n] ?? n, fields: [], requiresSelection: false },
          ]),
        ),
      );
    map.set(
      item.id,
      Object.freeze({
        id: item.id,
        title: s.title ?? item.label,
        kind: s.kind ?? 'workspace',
        load: s.load ?? (async () => ({})),
        actions,
        actionDefinitions,
      }),
    );
  }
  return Object.freeze({
    shell,
    services: Object.freeze({ ...services }),
    screenIds: () => Object.freeze([...map.keys()]),
    screen: (id) => map.get(id),
    async load(id, c) {
      return map.get(id).load(c);
    },
    async action(id, n, input, c) {
      const fn = map.get(id).actions[n];
      if (!fn) throw new Error(`Unknown action ${n}`);
      return fn(input, c);
    },
  });
}
const esc = (v) => {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[\s]*[=+\-@]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
export function createProductDocumentService({ productId, definitions = {}, persistence = null } = {}) {
  return Object.freeze({
    definitions,
    buildCsv(type, rows = []) {
      const d = definitions[type];
      if (!d) throw new Error(`Unknown document/report type: ${type}.`);
      return {
        type,
        title: d.title,
        format: 'csv',
        content: [
          (d.columns ?? []).join(','),
          ...rows.map((r) => (d.columns ?? []).map((c) => esc(r[c])).join(',')),
        ].join('\n'),
        mimeType: 'text/csv',
        rowCount: rows.length,
      };
    },
    async issue({ id, type, format, content, title = null, metadata = {}, issuedAt = new Date().toISOString() }) {
      const d = definitions[type],
        b = content instanceof Uint8Array ? content : new TextEncoder().encode(String(content)),
        hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) =>
          x.toString(16).padStart(2, '0'),
        ).join(''),
        rec = {
          id,
          productId,
          type,
          format,
          title: title ?? d.title,
          sha256: hash,
          size: b.byteLength,
          issuedAt,
          metadata,
        };
      if (persistence) await persistence.putRecord('issued-documents', id, rec, { expectedVersion: 0 });
      return rec;
    },
  });
}
export function createProductInventoryService(persistence, { namespace } = {}) {
  const col = `inventory:${namespace}`;
  async function load() {
    return (
      (await persistence.getRecord(col, 'ledger', { includeDeleted: true })) ?? {
        payload: { state: {}, events: [] },
        version: 0,
      }
    );
  }
  async function save(p, v) {
    return persistence.putRecord(col, 'ledger', p, { expectedVersion: v });
  }
  return Object.freeze({
    async snapshot() {
      const r = await load();
      return { ...r.payload, version: r.version };
    },
    async apply(input, { adjustmentDelta = null } = {}) {
      const r = await load(),
        sku = String(input.sku),
        kind = input.kind ?? 'in',
        qty = Number(input.quantity ?? Math.abs(input.delta ?? 0)),
        delta = kind === 'adjustment' ? Number(adjustmentDelta) : ['in', 'return'].includes(kind) ? qty : -qty,
        cur = r.payload.state[sku] ?? { sku, onHand: 0, reserved: 0 };
      if (!(qty > 0)) throw new RangeError('quantity must be > 0');
      if (cur.onHand + delta < 0) throw new RangeError('insufficient stock');
      const event = {
          ...input,
          sku,
          kind,
          quantity: qty,
          delta,
          occurredAt: input.occurredAt ?? new Date().toISOString(),
        },
        state = { ...r.payload.state, [sku]: { ...cur, onHand: cur.onHand + delta } };
      return { record: await save({ state, events: [...r.payload.events, event] }, r.version), event, movement: event };
    },
    async reserve(sku, amount, meta = {}) {
      const r = await load(),
        k = String(sku),
        cur = r.payload.state[k] ?? { sku: k, onHand: 0, reserved: 0 };
      if (cur.onHand - cur.reserved < amount) throw new RangeError('insufficient stock');
      const state = { ...r.payload.state, [k]: { ...cur, reserved: cur.reserved + Number(amount) } },
        event = { ...meta, sku: k, quantity: Number(amount), type: 'reserve' };
      return { record: await save({ state, events: [...r.payload.events, event] }, r.version), event };
    },
    async release(sku, amount, meta = {}) {
      const r = await load(),
        k = String(sku),
        cur = r.payload.state[k];
      if (!cur || cur.reserved < amount) throw new RangeError('invalid release');
      const state = { ...r.payload.state, [k]: { ...cur, reserved: cur.reserved - Number(amount) } },
        event = { ...meta, sku: k, quantity: Number(amount), type: 'release' };
      return { record: await save({ state, events: [...r.payload.events, event] }, r.version), event };
    },
  });
}
const enc = new TextEncoder(),
  hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''),
  fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
async function passwordHash(p, salt, it = 120000) {
  const k = await crypto.subtle.importKey('raw', enc.encode(p), 'PBKDF2', false, ['deriveBits']);
  return hex(
    new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(salt), iterations: it }, k, 256),
    ),
  );
}
const random = (n) => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return hex(b);
};
export function createProductSecurity(persistence, { productId, policyDefinition = {}, presentationAccess = {} } = {}) {
  const uc = `security-users:${productId}`,
    sc = `security-sessions:${productId}`,
    permissionFor = ({ screenId, mode = 'read', action = null }) => {
      const r = presentationAccess.screens?.[screenId] ?? {};
      return action && r.actions?.[action] !== undefined
        ? r.actions[action]
        : r[mode] !== undefined
          ? r[mode]
          : mode === 'write'
            ? presentationAccess.defaultWrite
            : presentationAccess.defaultRead;
    };
  const attempts = new Map();
  const asUser = (u, origin, fn) =>
    persistence.withActor
      ? persistence.withActor({ id: u.id, username: u.username, roles: u.roles, origin }, fn)
      : fn();
  async function byName(n) {
    return (await persistence.listRecords(uc)).find((r) => r.payload.username === String(n).toLowerCase());
  }
  async function auth({ sessionId, token, permission = null }) {
    const sr = await persistence.getRecord(sc, sessionId);
    if (!sr || sr.payload.revokedAt || Date.now() >= Date.parse(sr.payload.expiresAt))
      throw new Error('authentication required');
    const th = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(token)))));
    if (th !== sr.payload.tokenHash) throw new Error('authentication required');
    const ur = await persistence.getRecord(uc, sr.payload.userId);
    if (!ur?.payload?.active || (sr.payload.epoch ?? 0) !== (ur.payload.epoch ?? 0))
      throw new Error('authentication required');
    const roles = ur.payload.roles;
    if (
      permission &&
      !roles.some((r) => (policyDefinition[r] ?? []).includes('*') || (policyDefinition[r] ?? []).includes(permission))
    )
      throw new Error(`permission denied: ${permission}`);
    return {
      user: { id: ur.payload.id, username: ur.payload.username, roles },
      session: {
        id: sr.payload.id,
        userId: sr.payload.userId,
        roles,
        issuedAt: sr.payload.issuedAt,
        expiresAt: sr.payload.expiresAt,
      },
    };
  }
  async function verifyCredential(username, password, source = 'confirmation') {
    const key =
        source +
        ':' +
        String(username ?? '')
          .trim()
          .toLowerCase(),
      now = Date.now();
    for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
    const old = attempts.get(key) ?? { count: 0, until: now + 300000 };
    if (old.count >= 5) throw Error('Muitas tentativas. Aguarde cinco minutos.');
    if (!attempts.has(key) && attempts.size >= 1000) throw Error('Muitas tentativas. Aguarde cinco minutos.');
    attempts.set(key, { count: old.count + 1, until: old.until });
    const r = await byName(username),
      u = r?.payload;
    if (!u?.active || u.passwordHash !== (await passwordHash(password, u.passwordSalt, u.passwordIterations)))
      throw new Error('invalid credentials');
    attempts.delete(key);
    return u;
  }
  return Object.freeze({
    productId,
    permissionFor,
    canAccess: (roles, permission) =>
      !permission ||
      roles.some((r) => (policyDefinition[r] ?? []).includes('*') || (policyDefinition[r] ?? []).includes(permission)),
    async hasUsers() {
      return (await persistence.listRecords(uc)).length > 0;
    },
    async bootstrapUser({ id, username, password, roles = ['admin'] } = {}) {
      if (await this.hasUsers()) throw new Error('bootstrap is only allowed with no users');
      if (String(password).length < 8) throw new TypeError('password must have at least 8 characters');
      const salt = random(16),
        u = {
          id,
          username: String(username).toLowerCase(),
          passwordSalt: salt,
          passwordIterations: 120000,
          passwordHash: await passwordHash(password, salt),
          roles,
          active: true,
        };
      await asUser(u, 'bootstrap', () => persistence.putRecord(uc, id, u, { expectedVersion: 0 }));
      return { id, username: u.username, roles };
    },
    async accounts() {
      return (await persistence.listRecords(uc)).map(({ payload: u }) => ({
        id: u.id,
        username: u.username,
        roles: u.roles,
        active: u.active,
      }));
    },
    async changeAccount(i, actor) {
      if (!actor?.roles?.includes('admin')) throw Error('Somente administrador.');
      const username = String(i.username ?? '')
        .trim()
        .toLowerCase();
      if (!username || username.length > 80) throw Error('Usuário inválido.');
      const row = await byName(username);
      if (i.op === 'recovery') {
        if (row?.id !== actor.id) throw Error('Gere um código apenas para sua conta.');
        await this.confirmPassword(actor, i.password);
        const code = random(16),
          recoverySalt = random(16);
        await persistence.putRecord(
          uc,
          row.id,
          { ...row.payload, recoverySalt, recoveryHash: await passwordHash(code, recoverySalt) },
          { expectedVersion: row.version },
        );
        return { code };
      }
      if (row?.id === actor.id) throw Error('Use outra conta administrativa para alterar este usuário.');
      if ((i.op === 'create') === !!row) throw Error('Confira o usuário e a operação.');
      const u = row ? { ...row.payload } : { id: crypto.randomUUID(), username, active: true };
      if (['create', 'role'].includes(i.op)) {
        if (!Object.hasOwn(policyDefinition, i.role)) throw Error('Perfil inválido.');
        u.roles = [i.role];
      }
      if (['create', 'reset'].includes(i.op)) {
        if (typeof i.password !== 'string' || i.password.length < 8) throw Error('Senha mínima de oito caracteres.');
        u.passwordSalt = random(16);
        u.passwordIterations = 120000;
        u.passwordHash = await passwordHash(i.password, u.passwordSalt);
        delete u.recoveryHash;
      }
      if (!['create', 'role', 'reset', 'toggle'].includes(i.op)) throw Error('Operação inválida.');
      if (i.op === 'toggle') u.active = !u.active;
      u.epoch = (u.epoch ?? 0) + 1;
      await persistence.putRecord(uc, u.id, u, { expectedVersion: row?.version ?? 0 });
      return { username };
    },
    async recover({ username, code, password }) {
      const row = await byName(username),
        u = row?.payload;
      if (
        !u?.active ||
        !u.recoveryHash ||
        typeof password !== 'string' ||
        password.length < 8 ||
        u.recoveryHash !== (await passwordHash(String(code), u.recoverySalt))
      )
        throw Error('Recuperação inválida.');
      const passwordSalt = random(16);
      const next = {
        ...u,
        passwordSalt,
        passwordIterations: 120000,
        passwordHash: await passwordHash(password, passwordSalt),
        epoch: (u.epoch ?? 0) + 1,
      };
      delete next.recoveryHash;
      await asUser(u, 'recovery', () => persistence.putRecord(uc, row.id, next, { expectedVersion: row.version }));
      attempts.delete('local:' + u.username);
      return true;
    },
    async confirmPassword(actor, password) {
      const u = await verifyCredential(actor.username, password);
      if (u.id !== actor.id || !u.roles.includes('admin')) throw Error('Acesso negado.');
    },
    async authenticate({ username, password }, source = 'local') {
      const u = await verifyCredential(username, password, source);
      const token = random(32),
        issuedAt = new Date().toISOString(),
        s = {
          id: crypto.randomUUID(),
          userId: u.id,
          epoch: u.epoch ?? 0,
          roles: u.roles,
          tokenHash: hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(token)))),
          issuedAt,
          expiresAt: new Date(Date.now() + 28800000).toISOString(),
          revokedAt: null,
        };
      await asUser(u, source, () => persistence.putRecord(sc, s.id, s, { expectedVersion: 0 }));
      return { token, session: { ...s, tokenHash: undefined } };
    },
    authenticateSession: (a) => auth(a),
    authorize: (a) => auth(a),
    async revoke(a) {
      const x = await auth(a),
        r = await persistence.getRecord(sc, x.session.id),
        next = { ...r.payload, revokedAt: new Date().toISOString() };
      await asUser(x.user, 'logout', () => persistence.putRecord(sc, next.id, next, { expectedVersion: r.version }));
      return next;
    },
  });
}
