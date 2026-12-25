export const TRANSCRIBE_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const STRUCTURE_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const VOICE_CALLS_PER_HOUR = 40;
export class VoiceError extends Error {
    status;
    constructor(message, status = 400){
        super(message), this.status = status;
        this.name = 'VoiceError';
    }
}
const ALLOWED_TYPES = /^audio\/(webm|ogg|mp4|mpeg|mp3|aac|x-m4a|m4a|wav|x-wav)(;.*)?$/i;
const clean = (value, max)=>String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export function decodedSize(base64) {
    const body = base64.replace(/\s/g, '');
    return Math.floor(body.length * 3 / 4) - (body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0);
}
export async function transcribeFieldAudio(ai, input) {
    if (!ai) throw new VoiceError('A transcrição por voz ainda não está ativada neste servidor.', 503);
    const mimeType = String(input.mimeType || '');
    const data = String(input.data || '').replace(/^data:[^,]*,/, '');
    if (!ALLOWED_TYPES.test(mimeType)) throw new VoiceError('Formato de áudio não suportado.');
    if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) throw new VoiceError('Áudio inválido.');
    const size = decodedSize(data);
    if (size < 512) throw new VoiceError('A gravação ficou curta demais. Segure e fale de novo.');
    if (size > MAX_AUDIO_BYTES) throw new VoiceError('Gravação longa demais. Divida em partes de até 3 minutos.');
    const result = await ai.run(TRANSCRIBE_MODEL, {
        audio: data.replace(/\s/g, ''),
        task: 'transcribe',
        language: 'pt',
        vad_filter: true,
        initial_prompt: `Relato de obra de construção civil em português do Brasil. ${clean(input.context, 400)}`.trim()
    });
    const text = clean(result?.text, 4000);
    if (!text) throw new VoiceError('Não deu para entender o áudio. Tente falar mais perto do celular.', 422);
    return text;
}
const DRAFT_SCHEMA = {
    type: 'object',
    properties: {
        note: {
            type: 'string'
        },
        occurrences: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    text: {
                        type: 'string'
                    }
                },
                required: [
                    'text'
                ]
            }
        },
        issues: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    title: {
                        type: 'string'
                    },
                    description: {
                        type: 'string'
                    }
                },
                required: [
                    'title',
                    'description'
                ]
            }
        }
    },
    required: [
        'note',
        'occurrences',
        'issues'
    ]
};
const SYSTEM = [
    'Você organiza o relato falado de um encarregado de obra de construção civil.',
    'Separe o texto em: note (resumo geral do dia, clima, andamento), occurrences (fatos pontuais do dia: chuva, falta, acidente, entrega, visita, atraso) e issues (problemas que precisam de ação depois: defeito, material faltando, bloqueio).',
    'Use só o que foi dito. Não invente números, nomes, pavimentos nem prazos. Escreva em português claro, frases curtas.',
    'Se algo não se encaixar, deixe em note. Listas podem ficar vazias. Título de pendência com no máximo 8 palavras.'
].join(' ');
export function sanitizeDraft(raw, transcript) {
    let value = raw;
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch  {
            value = null;
        }
    }
    const record = value && typeof value === 'object' ? value : {};
    const list = (v)=>Array.isArray(v) ? v : [];
    const occurrences = list(record.occurrences).map((o)=>({
            text: clean(o?.text, 300)
        })).filter((o)=>o.text).slice(0, 10);
    const issues = list(record.issues).map((i)=>({
            title: clean(i?.title, 80),
            description: clean(i?.description, 500)
        })).filter((i)=>i.title).slice(0, 10);
    const note = clean(record.note, 2000);
    return note || occurrences.length || issues.length ? {
        note,
        occurrences,
        issues
    } : {
        note: transcript,
        occurrences: [],
        issues: []
    };
}
export async function structureFieldDictation(ai, transcript) {
    if (!ai) throw new VoiceError('A transcrição por voz ainda não está ativada neste servidor.', 503);
    try {
        const result = await ai.run(STRUCTURE_MODEL, {
            messages: [
                {
                    role: 'system',
                    content: SYSTEM
                },
                {
                    role: 'user',
                    content: transcript
                }
            ],
            response_format: {
                type: 'json_schema',
                json_schema: DRAFT_SCHEMA
            },
            max_tokens: 1200,
            temperature: 0.1
        });
        return sanitizeDraft(result?.response, transcript);
    } catch  {
        return {
            note: transcript,
            occurrences: [],
            issues: []
        };
    }
}
export async function allowVoiceCall(db, subject, now = Date.now()) {
    const bucket = Math.floor(now / 3_600_000);
    const row = await db.prepare(`INSERT INTO api_rate_limits(key,bucket,count,updated_at) VALUES(?,?,1,?)
    ON CONFLICT(key,bucket) DO UPDATE SET count=count+1,updated_at=excluded.updated_at RETURNING count`).bind(`field-voice:${subject}`, bucket, new Date(now).toISOString()).first();
    return (row?.count ?? VOICE_CALLS_PER_HOUR + 1) <= VOICE_CALLS_PER_HOUR;
}
export async function handleFieldVoice(env, subject, body) {
    if (!await allowVoiceCall(env.DB, subject)) throw new VoiceError('Muitas gravações em pouco tempo. Aguarde alguns minutos.', 429);
    const transcript = await transcribeFieldAudio(env.AI, {
        data: body.data,
        mimeType: body.mimeType,
        context: String(body.context || '')
    });
    if (body.mode !== 'day') return {
        transcript
    };
    return {
        transcript,
        draft: await structureFieldDictation(env.AI, transcript)
    };
}
