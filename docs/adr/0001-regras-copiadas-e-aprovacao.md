# 0001: regras copiadas para cá e aprovação humana

**Data:** 25/12/2026. **Situação:** aceita.

## Decisão
1. As regras dos sistemas ficam copiadas em `sistemas/`, com o commit de origem. O repositório roda sozinho.
2. A IA nunca calcula nem grava. Ela escolhe ferramentas; a regra calcula; uma pessoa aprova o que altera algo.
3. O banco do sistema tem um dono só. O agente recebe o banco ou serviço aberto pelo sistema e guarda fila, auditoria e gasto em arquivo próprio.

## Consequências
- Mudança de regra na origem exige `npm run sistemas:atualizar` e nova versão deste pacote.
- Cópia e banco do cliente precisam ser de versões compatíveis.
- Arquivos TypeScript são convertidos para JavaScript na cópia. Leitura de extrato XLSX, ODS e QIF e impressão do PDV foram substituídas por um erro claro, para não trazer bibliotecas que os agentes não usam.
- Ação cujo resultado não dá para saber fica `incerta` e não é repetida: uma pessoa confere.
