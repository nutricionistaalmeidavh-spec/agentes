import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { AGENTES } from '../../src/index.mjs';
test('as cópias dos sistemas são exatamente as registradas em ORIGEM.json', () => {
  const origem = JSON.parse(readFileSync('sistemas/ORIGEM.json', 'utf8'));
  for (const [nome, o] of Object.entries(origem)) {
    const alvo = path.resolve('sistemas', nome), h = createHash('sha256');
    for (const f of readdirSync(alvo, { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && x.parentPath.indexOf('__pycache__') < 0).map((x) => path.join(x.parentPath, x.name)).sort()) h.update(path.relative(alvo, f)).update(readFileSync(f));
    assert.equal(h.digest('hex'), o.sha256, `${nome} foi alterado à mão`);
  }
});
test('17 agentes, numerados e sem repetição', () => { assert.deepEqual(AGENTES.map((a) => a.numero), Array.from({ length: 17 }, (_, i) => i + 1)); assert.equal(new Set(AGENTES.map((a) => a.id)).size, 17); });
