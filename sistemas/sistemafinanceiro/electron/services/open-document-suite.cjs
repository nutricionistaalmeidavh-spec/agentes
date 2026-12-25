'use strict';
// Substituído no agentes: Extrato em XLSX só pelo Financeiro.
const indisponivel = () => { throw new Error("Extrato em XLSX só pelo Financeiro."); };
module.exports = { parseStatementXlsx: indisponivel, inspectStatementXlsx: indisponivel };
