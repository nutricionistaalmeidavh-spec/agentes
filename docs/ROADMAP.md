# Roadmap: 26 agentes

`[x]` só com código e teste neste repositório. Ligar o agente dentro de cada sistema (tela, login, banco do cliente) é uma etapa separada, ainda não feita para nenhum.

**Pronto para um cliente** = roda sobre o sistema em uso, passa nos testes, pede aprovação antes de enviar ou gravar e registra tudo.

## P0: ponte
- [x] Conectores, aprovação humana, auditoria, execução única, limite de gasto, aviso de valor sem origem
- [ ] Teste com a API do Claude real
- [ ] Primeira ligação dentro de um sistema

## P1: qualquer empresa
- [x] 1 Caixa e Cobrança (Financeiro)
- [x] 2 Atendimento e Vendas (WppProspector)
- [x] 3 Gerente (Financeiro, PDV, Obra)
- [x] 4 Notas e Documentos (Financeiro, Obra). O XML de NF-e e o painel de obras estão ligados, mas sem teste com o banco da Obra

## P2: obra e logística
- [x] 5 Diário de Obra por voz (Obra na Mão). Gravar o rascunho depende de o sistema entregar essa função
- [x] 6 Compras e Estoque (Almoxarifado)
- [x] 7 Orçamento e Quantitativo (CompatibilizaBIM)
- [x] 8 Compatibilização de Projetos (CompatibilizaBIM)
- [x] 9 Custo de Frota (Frota)
- [x] 10 Manutenção Preventiva (Frota)
- [x] 11 Despacho de Campo (Rastreio-Frota, pela API). Testado com respostas simuladas da API
  - [ ] Distância até o cliente: a API do Rastreio-Frota ainda não devolve a posição do local
- [x] 12 Rotas de Entrega (cálculo novo, feito aqui). Sem servidor de mapas, os km são estimados

## P3: comércio e serviços
- [x] 13 Comprador da Loja (PDV)
- [x] 14 Pedidos de Restaurante (PDV)
- [x] 15 Pós-venda Mercado Livre (MercadoLivre). Testado com o Mercado Livre simulado
- [x] 16 Agenda e Retorno (Barbearia)
  - [ ] PetShop
- [x] 17 Reservas de Locadora (Locadora)

## P4: saúde, RH e jurídico (sempre com revisão profissional)
- [ ] 18 Recepção da Clínica
- [ ] 19 Prontuário por voz
- [ ] 20 Convênio e Faturamento
- [ ] 21 Apoio ao Nutricionista (NutriWay)
- [ ] 22 Ponto e Folha (Holerite, RH Total)
- [ ] 23 Triagem Jurídica e Prazos (regra ainda não existe)

## P5: agro
- [ ] 24 Safra e Insumos (Lavoura)
- [ ] 25 Rebanho (Pecuária, regras a conferir)

## Em paralelo
- [ ] 26 Segurança (Blindora)
