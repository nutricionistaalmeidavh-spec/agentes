'use strict';
// Substituído no agentes: Recurso disponível só no PDV-ARTISYS.
const indisponivel = () => { throw new Error("Recurso disponível só no PDV-ARTISYS."); };
module.exports = { renderSaleReceipt: indisponivel, configurationDetails: indisponivel, paymentReceiptLabel: indisponivel, money: indisponivel, fit: indisponivel, center: indisponivel, columns: indisponivel };
