import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
const arquivos = globSync(['src/**/*.mjs', 'testes/**/*.mjs', 'scripts/*.mjs']);
for (const a of arquivos) execFileSync(process.execPath, ['--check', a], { stdio: 'inherit' });
console.log(`${arquivos.length} arquivos sem erro de sintaxe`);
