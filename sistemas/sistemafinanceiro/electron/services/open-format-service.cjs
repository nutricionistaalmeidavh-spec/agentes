'use strict';
// Substituído no agentes: Extrato em ODS ou QIF só pelo Financeiro.
const indisponivel = () => { throw new Error("Extrato em ODS ou QIF só pelo Financeiro."); };
module.exports = { parseStatementOds: indisponivel, inspectStatementOds: indisponivel, parseQif: indisponivel };
