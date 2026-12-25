/**
 * Onde ficam comandos, auditoria e gasto com IA.
 * Mudança de estado e auditoria são gravadas na mesma transação.
 */
export class ArmazenamentoMemoria {
  #comandos = new Map(); #auditoria = []; #gastos = new Map();
  inserir(comando, registro) {
    if (this.#comandos.has(comando.id)) return false;
    this.#comandos.set(comando.id, structuredClone(comando));
    this.#auditoria.push(structuredClone(registro));
    return true;
  }
  obter(id) { return structuredClone(this.#comandos.get(id) ?? null); }
  trocar(comando, revisaoEsperada, registro) {
    if (this.#comandos.get(comando.id)?.revisao !== revisaoEsperada) return false;
    this.#comandos.set(comando.id, structuredClone(comando));
    this.#auditoria.push(structuredClone(registro));
    return true;
  }
  listar({ status = null, limite = 100 } = {}) {
    return [...this.#comandos.values()].filter((c) => !status || c.status === status)
      .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)).slice(0, limite).map((c) => structuredClone(c));
  }
  auditoria(comandoId) { return structuredClone(this.#auditoria.filter((r) => r.entityId === comandoId)); }
  gasto(mes) { return this.#gastos.get(mes) ?? 0; }
  reservarGasto(mes, valor, limite) {
    if (this.gasto(mes) + valor > limite) return false;
    this.#gastos.set(mes, this.gasto(mes) + valor);
    return true;
  }
  ajustarGasto(mes, diferenca) { this.#gastos.set(mes, Math.max(0, this.gasto(mes) + diferenca)); }
}

export class ArmazenamentoSqlite {
  /** @param db conexão `DatabaseSync` de um arquivo próprio dos agentes, nunca o banco do sistema. */
  constructor(db) {
    this.db = db;
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS agente_comandos(id TEXT PRIMARY KEY, status TEXT NOT NULL, revisao INTEGER NOT NULL, criado_em TEXT NOT NULL, dados TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS agente_comandos_status ON agente_comandos(status, criado_em);
      CREATE TABLE IF NOT EXISTS agente_auditoria(seq INTEGER PRIMARY KEY, comando_id TEXT NOT NULL, dados TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS agente_auditoria_comando ON agente_auditoria(comando_id, seq);
      CREATE TRIGGER IF NOT EXISTS agente_auditoria_fixa BEFORE UPDATE ON agente_auditoria BEGIN SELECT RAISE(ABORT,'auditoria não pode ser alterada'); END;
      CREATE TRIGGER IF NOT EXISTS agente_auditoria_sem_apagar BEFORE DELETE ON agente_auditoria BEGIN SELECT RAISE(ABORT,'auditoria não pode ser apagada'); END;
      CREATE TABLE IF NOT EXISTS agente_gastos(mes TEXT PRIMARY KEY, micro_usd INTEGER NOT NULL);`);
  }
  #transacao(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  #auditar(r) { this.db.prepare('INSERT INTO agente_auditoria(comando_id,dados) VALUES(?,?)').run(r.entityId, JSON.stringify(r)); }
  inserir(c, registro) {
    return this.#transacao(() => {
      const r = this.db.prepare('INSERT OR IGNORE INTO agente_comandos VALUES(?,?,?,?,?)').run(c.id, c.status, c.revisao, c.criadoEm, JSON.stringify(c));
      if (r.changes) this.#auditar(registro);
      return Boolean(r.changes);
    });
  }
  obter(id) { const r = this.db.prepare('SELECT dados FROM agente_comandos WHERE id=?').get(id); return r ? JSON.parse(r.dados) : null; }
  trocar(c, revisaoEsperada, registro) {
    return this.#transacao(() => {
      const r = this.db.prepare('UPDATE agente_comandos SET status=?,revisao=?,dados=? WHERE id=? AND revisao=?').run(c.status, c.revisao, JSON.stringify(c), c.id, revisaoEsperada);
      if (r.changes) this.#auditar(registro);
      return Boolean(r.changes);
    });
  }
  listar({ status = null, limite = 100 } = {}) {
    const linhas = status ? this.db.prepare('SELECT dados FROM agente_comandos WHERE status=? ORDER BY criado_em DESC LIMIT ?').all(status, limite)
      : this.db.prepare('SELECT dados FROM agente_comandos ORDER BY criado_em DESC LIMIT ?').all(limite);
    return linhas.map((l) => JSON.parse(l.dados));
  }
  auditoria(id) { return this.db.prepare('SELECT dados FROM agente_auditoria WHERE comando_id=? ORDER BY seq').all(id).map((l) => JSON.parse(l.dados)); }
  gasto(mes) { return Number(this.db.prepare('SELECT micro_usd FROM agente_gastos WHERE mes=?').get(mes)?.micro_usd ?? 0); }
  reservarGasto(mes, valor, limite) {
    return this.#transacao(() => {
      if (this.gasto(mes) + valor > limite) return false;
      this.db.prepare('INSERT INTO agente_gastos VALUES(?,?) ON CONFLICT(mes) DO UPDATE SET micro_usd=micro_usd+excluded.micro_usd').run(mes, valor);
      return true;
    });
  }
  ajustarGasto(mes, diferenca) { this.db.prepare('UPDATE agente_gastos SET micro_usd=MAX(0,micro_usd+?) WHERE mes=?').run(diferenca, mes); }
}
