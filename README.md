# agentes

Agentes de IA da ArtiSys. A IA entra antes (entender o pedido) e depois (explicar e propor). No meio, quem calcula é a regra de negócio dos sistemas.

```
pergunta → IA escolhe a ferramenta → regra do sistema calcula → IA explica ou propõe → pessoa aprova → sistema grava
```

**Tudo o que é necessário está aqui.** As regras usadas pelos agentes foram copiadas para `sistemas/`; nenhum outro repositório é baixado para instalar, testar ou rodar.

## O que não é
- Não tem tela nem servidor próprio: é um pacote para ser instalado dentro de cada sistema.
- Não traz dados. Cada sistema entrega o banco (ou o serviço) dele ao agente.
- Não decide sozinho: enviar ou gravar passa por aprovação.

## Situação
Agentes 1 a 17 implementados e testados com as regras copiadas, em bancos de teste. Ainda não foram ligados a nenhum sistema em uso, nem testados com a API do Claude de verdade (nos testes a IA é simulada). Detalhes e limites: [docs/ROADMAP.md](docs/ROADMAP.md).

## Rodar
```bash
npm ci
npm test
```
Precisa de Node 22.18 ou mais novo e, para o agente 7, Python 3.10 ou mais novo.

## Usar
```js
import { DatabaseSync } from 'node:sqlite';
import { AGENTES, ArmazenamentoSqlite, Executor, ModeloClaude, Orcamento, montarAgente } from '@artisys/agentes';
import { financeiro } from '@artisys/agentes/sistemas';

const armazenamento = new ArmazenamentoSqlite(new DatabaseSync('agentes.sqlite')); // separado do banco do sistema
const executor = new Executor({ armazenamento });
const modelo = new ModeloClaude({ chave: process.env.ANTHROPIC_API_KEY, orcamento: new Orcamento({ armazenamento, limiteUsd: 10 }) });
const caixa = montarAgente(AGENTES[0], { servicos: { financeiro: financeiro({ db }) }, executor, modelo });

const r = await caixa.perguntar('Quem está me devendo?', { ator: usuario });
// r.resposta, r.propostas (esperando aprovação) e r.avisos (valores que a IA citou sem origem)
await executor.decidir({ id: r.propostas[0].comandoId, ator: usuario, aprovar: true });
await executor.executar({ id: r.propostas[0].comandoId, ator: usuario });
```
`usuario` é `{ id, tipo: 'humano', permissoes: [...] }`, vindo do login do sistema. Ferramentas cujo serviço não foi entregue simplesmente não aparecem.

## Atualizar as cópias
Uma regra mudada no sistema de origem **não** chega aqui sozinha. Com os clones numa pasta:
```bash
npm run sistemas:atualizar -- ../sistemas-clonados            # todos
npm run sistemas:atualizar -- ../sistemas-clonados PDV-ARTISYS # um só
npm test
```
`sistemas/ORIGEM.json` registra o commit de origem. Não edite `sistemas/` à mão: um teste acusa.

A versão da cópia precisa ser compatível com a versão do banco do cliente. Quem cria e migra o banco é o sistema dono, nunca o agente.
