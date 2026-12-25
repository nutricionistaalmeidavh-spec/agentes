import { definirAgente, ferramenta } from '../nucleo/agente.mjs';
import { data, lista, numero, objeto, texto } from '../nucleo/esquema.mjs';

export const diarioObra = definirAgente({
  id: 'diario', numero: 5, nome: 'Diário de Obra',
  papel: 'Transformar o relato do encarregado em diário de obra. Separe andamento, ocorrências e pendências. Use só o que foi dito: não invente quantidade, nome, pavimento nem prazo.',
  ferramentas: [
    ferramenta({ nome: 'transcrever_audio', descricao: 'Transcreve um áudio curto do canteiro.', entrada: objeto({ audioBase64: texto('Áudio em base64', { maxLength: 5_800_000 }), tipo: texto('Tipo, por exemplo audio/ogg', { maxLength: 60 }), contexto: texto('Nome da obra e frente') }, ['contexto']), requer: ['obra.transcrever'],
      executar: (e, { servicos }) => servicos.obra.transcrever({ data: e.audioBase64, mimeType: e.tipo, context: e.contexto }) }),
    ferramenta({ nome: 'organizar_relato', descricao: 'Separa um relato em nota do dia, ocorrências e pendências, com a regra do Obra na Mão.', entrada: objeto({ relato: texto('Relato falado ou escrito', { maxLength: 4000 }) }), requer: ['obra.organizarRelato'],
      executar: ({ relato }, { servicos }) => servicos.obra.organizarRelato(relato) }),
    ferramenta({ nome: 'gravar_diario', descricao: 'Grava o diário como rascunho na obra, para o responsável conferir.', risco: 'escrita', requer: ['obra.gravarRascunhoDiario'],
      entrada: objeto({ obraId: numero('Id da obra'), data: data('Dia'), nota: texto('Andamento do dia', { maxLength: 2000 }),
        ocorrencias: lista(texto('Ocorrência', { maxLength: 300 }), { minItems: 0, maxItems: 10 }), pendencias: lista(objeto({ titulo: texto('Título', { maxLength: 80 }), descricao: texto('Descrição') }), { minItems: 0, maxItems: 10 }) }),
      chave: (e) => [e.obraId, e.data],
      resumo: (e) => `Gravar diário de ${e.data} na obra ${e.obraId}: ${e.ocorrencias.length} ocorrência(s), ${e.pendencias.length} pendência(s). ${e.nota.slice(0, 200)}`,
      executar: (e, { servicos, comandoId }) => servicos.obra.gravarRascunhoDiario({ ...e, comandoId }) }),
  ],
});
