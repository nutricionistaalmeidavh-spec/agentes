import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ErroDefinitivo, ErroTransitorio, falhar } from '../nucleo/erros.mjs';

/**
 * Cada conector recebe o serviço JÁ CRIADO pelo sistema dono dos dados.
 * Nenhum conector abre o banco do sistema: assim só o próprio sistema grava nele.
 */

/** Frota: usa a fachada oficial, que aplica permissão, trava e auditoria. */
export function conectarFrota({ apresentacao, persistencia, regras, contexto = {} }) {
  const linhas = (r) => r.rows ?? r;
  return {
    economia: (periodo) => apresentacao.action('analytics', 'query', periodo, contexto),
    consumo: async () => regras.fuelConsumption((await persistencia.listRecords('fleet.fuelings')).map((r) => r.payload)),
    precoMinimo: regras.quoteMinimum,
    preventivas: async () => linhas(await apresentacao.load('preventive-plans', contexto)),
    ordens: async () => linhas(await apresentacao.load('work-orders', contexto)),
    abrirOrdem: (ordem) => apresentacao.action('work-orders', 'create', ordem, contexto),
  };
}

/** Rastreio-Frota (Campo): API HTTP. `pedir(metodo, caminho, corpo)` cuida do login e devolve o JSON. */
export function conectarCampo({ pedir, distanciaMetros, fuso = 'America/Sao_Paulo', desvio = '-03:00', duracaoPadraoMin = 60 }) {
  const dia = (iso) => iso ? new Intl.DateTimeFormat('en-CA', { timeZone: fuso }).format(new Date(iso)) : null;
  const resumo = (o, situacao) => ({ id: o.id, numero: o.numero, cliente: o.cliente, status: o.status, dia: dia(o.inicio_previsto), inicio: o.inicio_previsto, tecnicoId: o.tecnico_id, tecnico: o.tecnico, endereco: [o.endereco, o.cidade].filter(Boolean).join(', '), ...situacao });
  return {
    distanciaMetros,
    async ordens(d) {
      const de = new Date(`${d}T00:00:00${desvio}`), r = await pedir('GET', `/api/agenda?${new URLSearchParams({ de: de.toISOString(), ate: new Date(de.getTime() + 86_400_000).toISOString() })}`);
      if (r.cortada) falhar('RESULTADO_GRANDE', 'Há ordens demais nesse dia para listar com segurança.');
      return [...r.marcadas.map((o) => resumo(o)), ...r.semData.map((o) => resumo(o, { semData: true }))];
    },
    ordem: async (id) => { const o = await pedir('GET', `/api/ordens/${encodeURIComponent(id)}`); return o && resumo(o, { lat: o.lat ?? null, lng: o.lng ?? null }); },
    async tecnicos() {
      const [r, agora] = await Promise.all([pedir('GET', '/api/responsaveis'), pedir('GET', '/api/rastreio/agora')]);
      const posicoes = new Map(agora.pessoas.filter((p) => p.estado === 'ao_vivo').map((p) => [p.id, p.posicao]));
      return r.pessoas.filter((p) => p.perfil === 'tecnico').map((p) => ({ id: p.id, nome: p.nome, posicao: posicoes.get(p.id) ?? null }));
    },
    async designar({ ordemId, tecnicoId, dia: d, hora }) {
      const caminho = `/api/ordens/${encodeURIComponent(ordemId)}`, o = await pedir('GET', caminho), inicio = new Date(`${d}T${hora}:00${desvio}`);
      const duracao = o.inicio_previsto && o.fim_previsto ? Date.parse(o.fim_previsto) - Date.parse(o.inicio_previsto) : duracaoPadraoMin * 60_000;
      // Conflito de agenda continua sendo recusado pela API; o agente não envia `aceitar_conflito`.
      return pedir('PUT', caminho, { cliente_id: o.cliente_id, local_id: o.local_id, tipo: o.tipo, prioridade: o.prioridade, descricao: o.descricao, dados: o.dados, tecnico_id: tecnicoId, equipe_id: null, inicio_previsto: inicio.toISOString(), fim_previsto: new Date(inicio.getTime() + duracao).toISOString(), revisao: o.revisao });
    },
  };
}

/** Barbearia. `modulos` = { agenda, clientes, catalogo, comandos } de apps/server/src. */
export function conectarBarbearia({ db, modulos: { agenda, clientes, catalogo, comandos }, usuario, hoje, agora: relogio = () => new Date() }) {
  const paraCliente = (c) => c && { id: c.id, nome: c.name, telefone: db.prepare('SELECT phone_e164 FROM client WHERE id=?').get(c.id)?.phone_e164 ?? null };
  return {
    dia: (d) => agenda.agendaDay(db, d),
    servicos: () => catalogo.listServices(db),
    buscarClientes: (q) => clientes.searchClients(db, { q, limit: 20 }).items.map(paraCliente),
    cliente: (id) => db.prepare('SELECT 1 FROM client WHERE id=? AND active=1').get(id) ? paraCliente(clientes.getClient(db, id)) : null,
    livres({ profissionalId, dia, servicos }) {
      const barbeiro = catalogo.listBarbers(db).find((b) => b.id === profissionalId) ?? falhar('NAO_ENCONTRADO', 'Profissional não encontrado.');
      const duracao = servicos.reduce((s, id) => { const x = barbeiro.services?.find((y) => y.serviceId === id && y.enabled !== false) ?? catalogo.listServices(db).find((y) => y.id === id) ?? falhar('NAO_ENCONTRADO', `Serviço ${id} não encontrado.`); return s + x.durationMin; }, 0);
      const agora = relogio(), minutos = dia === hoje() ? agora.getHours() * 60 + agora.getMinutes() : 0;
      return { profissional: barbeiro.name, dia, duracaoMin: duracao, horarios: agenda.nextFree(db, { barberId: profissionalId, date: dia, duration: duracao, from: minutos }) };
    },
    sumidos: (dias) => db.prepare(`SELECT c.id, c.name AS nome, c.phone_e164 AS telefone, MAX(a.date) AS ultimaVisita FROM client c JOIN appointment a ON a.client_id=c.id AND a.status='done'
      WHERE c.active=1 AND NOT EXISTS(SELECT 1 FROM appointment f WHERE f.client_id=c.id AND f.date>=? AND f.status NOT IN ('cancelled','no_show','done'))
      GROUP BY c.id HAVING ultimaVisita < date(?, ?) ORDER BY ultimaVisita LIMIT 100`).all(hoje(), hoje(), `-${Number(dias)} days`),
    marcar({ clienteId, profissionalId, dia, hora, servicos, comandoId }) {
      const corpo = { commandId: comandoId, clientId: clienteId, barberId: profissionalId, date: dia, start: hora, serviceIds: servicos };
      try { return comandos.transact(db, 'agente:/api/appointments', corpo, () => agenda.createAppointment(db, usuario, corpo, { authorizeAdmin: () => falhar('SEM_PERMISSAO', 'Encaixe só pela tela da agenda.') }), 201).body; }
      catch (e) { if (e?.status) throw new ErroDefinitivo(e.message, e.details); throw e; }
    },
  };
}

/** Mercado Livre: mesmo Worker e mesmas regras da automação. `modulos` = { mercadolivre, automacao, alertas, repositorio }. */
export function conectarMercadoLivre({ env, vendedorId, modulos: { mercadolivre: ml, automacao, alertas, repositorio } }) {
  const buscar = async (id) => {
    const pedido = await ml.fetchOrder(env, id, vendedorId), apta = ml.evaluateOrderEligibility(pedido);
    return { pedido, apta };
  };
  return {
    alertas: () => alertas.listAlerts(env, { limit: 50, status: 'active' }),
    async pedido(id) {
      const { pedido, apta } = await buscar(id), regras = await repositorio.getItemMessageRules(env, vendedorId, pedido.itemIds), texto = automacao.buildMessageFromRules(pedido, regras);
      return { pedidoId: String(id), comprador: automacao.resolveBuyerDisplayName(pedido), apta: apta.eligible, motivo: apta.reason, textoDaRegra: texto.ok ? texto.text : null, problemaNaRegra: texto.ok ? null : texto.reason };
    },
    async enviar({ pedidoId, mensagem, comandoId }) {
      if (String(env.ML_AUTOMATION_MODE).toLowerCase() !== 'production') throw new ErroDefinitivo('A integração está em modo de teste. Nada foi enviado.');
      const { pedido, apta } = await buscar(pedidoId);
      if (!apta.eligible) throw new ErroDefinitivo(`Venda não apta: ${apta.reason}`);
      const conversa = pedido.packId || pedidoId, politica = await ml.fetchMessagePolicy(env, conversa, vendedorId, mensagem);
      if (!politica.allowed) throw new ErroDefinitivo(`O Mercado Livre não permite esta mensagem agora: ${politica.reason}`);
      let r;
      try { r = await ml.sendPostSaleMessage(env, { packId: conversa, sellerId: vendedorId, orderId: pedidoId, text: politica.text, idempotencyKey: `agente:${comandoId}`, channel: politica.channel ?? null }); }
      // Recusa clara do Mercado Livre é falha; erro 5xx ou de rede fica "incerta", para ninguém reenviar às cegas.
      catch (e) { if (e?.statusCode && e.statusCode < 500) throw new ErroDefinitivo(e.message); throw e; }
      return { enviada: true, mensagemId: r?.id ?? r?.message_id ?? null };
    },
  };
}

/** Obra na Mão. `dominio` = packages/domain-core; `voz` = apps/web/backend/field-voice.ts. */
export function conectarObra({ db = null, dominio = null, lerXml = null, voz = null, ia, gravarRascunhoDiario = null }) {
  return {
    ...(db && dominio ? { painel: (f) => dominio.financeDashboard(db, f), reconhecerMateriais: (p) => dominio.recognizeNfeMaterials(db, p) } : {}),
    ...(db && dominio && lerXml ? { conferirNfe: (p) => dominio.inspectNfeSource(db, p, lerXml) } : {}),
    ...(voz ? { transcrever: async (a) => ({ texto: await voz.transcribeFieldAudio(ia, a) }), organizarRelato: (t) => voz.structureFieldDictation(ia, t) } : {}),
    ...(gravarRascunhoDiario ? { gravarRascunhoDiario } : {}),
  };
}

/** Motor de orçamento 5D do CompatibilizaBIM, em Python, pela própria linha de comando dele. */
export function orcadorBim({ raiz, python = 'python3', tempoLimiteMs = 100_000 }) {
  return async (quantitativos, tabela) => {
    const pasta = await mkdtemp(path.join(tmpdir(), 'orcamento-'));
    try {
      const [q, t, saida] = ['quantitativos.json', 'precos.json', 'orcamento.json'].map((n) => path.join(pasta, n));
      await Promise.all([writeFile(q, JSON.stringify(quantitativos)), writeFile(t, JSON.stringify(tabela))]);
      await new Promise((ok, erro) => {
        const p = spawn(python, ['-m', 'compatibilizabim.budget_cli', q, t, '--output', saida], { cwd: path.join(raiz, 'modules'), env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['ignore', 'ignore', 'pipe'], timeout: tempoLimiteMs });
        let texto = ''; p.stderr.on('data', (d) => { texto = (texto + d).slice(-2000); });
        p.on('error', () => erro(new ErroDefinitivo('Python não encontrado para calcular o orçamento.')));
        p.on('close', (c) => c === 0 ? ok() : erro(new ErroDefinitivo(`O orçamento falhou: ${texto.trim().split('\n').at(-1) || `código ${c}`}`)));
      });
      return JSON.parse(await readFile(saida, 'utf8'));
    } finally { await rm(pasta, { recursive: true, force: true }); }
  };
}

/** Matriz de distâncias reais de um servidor OSRM próprio. */
export function matrizOsrm({ url, buscar = globalThis.fetch, tempoLimiteMs = 15_000 }) {
  return async (pontos) => {
    let r;
    try {
      const resposta = await buscar(`${url.replace(/\/$/, '')}/table/v1/driving/${pontos.map((p) => `${p.lng},${p.lat}`).join(';')}?annotations=distance,duration`, { signal: AbortSignal.timeout(tempoLimiteMs) });
      r = await resposta.json();
    } catch { throw new ErroTransitorio('O serviço de mapas não respondeu.'); }
    if (r.code !== 'Ok' || r.distances?.flat().some((x) => x == null)) falhar('SEM_ROTA', 'O mapa não encontrou caminho entre todos os pontos.');
    return { metros: r.distances, minutos: r.durations.map((l) => l.map((s) => s / 60)), estimada: false };
  };
}
