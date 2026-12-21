import { floatToPcm16, REALTIME_OUTPUT_RATE, REALTIME_SEND_TOOL, VOICE_SAMPLE_RATE, type OrchestratorRealtimeProvider } from '@oide/protocol';

/**
 * The two cloud realtime providers' wire formats (ADR 0059 Decision 10, wiki realtime-voice.md): what main sends to
 * OpenAI Realtime and Gemini Live over their WebSocket, and what it reads back, as a few provider-neutral events.
 * Pure: no socket, no key storage. One adapter per connection (it keeps the input transcript it is building).
 *
 * Every session is offered exactly one tool, `orchestrator_send { text }` (`realtimeTool`); nothing else of oIDE.
 */

/** Where each provider lives; tests point these at a fake server on localhost. */
export interface RealtimeEndpoint {
  /** The WebSocket URL, without the model or key. */
  ws: string;
  /** The REST base used only to tell a refused key from an unreachable provider after a failed handshake. */
  http: string;
}

export const REALTIME_ENDPOINTS: Record<OrchestratorRealtimeProvider, RealtimeEndpoint> = {
  'openai-realtime': { ws: 'wss://api.openai.com/v1/realtime', http: 'https://api.openai.com/v1' },
  'gemini-live': {
    ws: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    http: 'https://generativelanguage.googleapis.com/v1beta',
  },
};

/** The model when Settings › Orchestrator leaves it empty. */
export const REALTIME_DEFAULT_MODELS: Record<OrchestratorRealtimeProvider, string> = {
  'openai-realtime': 'gpt-realtime',
  'gemini-live': 'gemini-live-2.5-flash-preview',
};

/** The one tool, as the person's request handed to the CLI orchestrator. */
export const REALTIME_TOOL_DESCRIPTION =
  "Hand a request to oIDE's orchestrator, which does the work through the person's own agent CLI. Use it for anything that needs oIDE: starting, checking or changing agents, projects, designs, boards, reviews or settings.";
const TEXT_DESCRIPTION = 'The request in one clear sentence, in the person’s words where possible.';

/** What a provider said, provider-neutral. */
export type ProviderEvent =
  /** The session took its setup: audio may flow. */
  | { type: 'ready' }
  /** The model's voice: base64 16-bit PCM at `rate`. */
  | { type: 'audio'; pcm: string; rate: number }
  /** What the person said so far in this turn (`final` once the provider is done with it). */
  | { type: 'input-transcript'; text: string; final: boolean }
  /** The person started speaking: stop playing the model's voice (barge-in). */
  | { type: 'interrupted' }
  /** The model calls a tool. */
  | { type: 'tool-call'; id: string; name: string; args: unknown }
  | { type: 'response-started' }
  | { type: 'response-done' }
  /** The provider refused the key or the account (auth, quota) after the socket opened. */
  | { type: 'refused' }
  /** Any other error the provider reported; `message` comes from the provider (scrub it before logging). */
  | { type: 'error'; message: string };

export interface SetupInput {
  instructions: string;
  model: string;
  voice?: string | undefined;
}

export interface RealtimeAdapter {
  readonly provider: OrchestratorRealtimeProvider;
  /** The full WebSocket URL (Gemini carries the key in it: never log it). */
  url(endpoint: RealtimeEndpoint, key: string, model: string): string;
  /** WebSocket subprotocols (OpenAI carries the key in one: never log them). */
  protocols(key: string): string[] | undefined;
  /** What to send as soon as the socket opens. */
  setup(input: SetupInput): unknown[];
  /** One chunk of the microphone (16 kHz mono floats). */
  audio(samples: Float32Array): unknown[];
  /** The person stopped talking (push-to-talk let go, a pause): close their turn. */
  endOfInput(): unknown[];
  /** The result of a tool call. */
  toolOutput(call: { id: string; name: string }, output: string): unknown[];
  /** Text for the model to say in its own words (the orchestrator's reply, an oIDE notice). */
  say(text: string): unknown[];
  /** The person's own words, transcribed on the device (what followed the wake word in the same breath). */
  userText(text: string): unknown[];
  /** Ask for a response after `toolOutput` / `say` (OpenAI); Gemini answers on its own. */
  respond(): unknown[];
  /** Read one message from the socket. */
  parse(data: unknown): ProviderEvent[];
  /** A close code and reason that mean the key was refused (no probe needed). */
  refusedClose(code: number, reason: string): boolean;
  /** A REST request that answers 401/403 (or 400 for Gemini) when the key is refused. */
  probe(endpoint: RealtimeEndpoint, key: string): { url: string; init: RequestInit };
}

/** The tool's JSON schema (both providers take an OpenAPI-like schema). */
export function realtimeTool(provider: OrchestratorRealtimeProvider): Record<string, unknown> {
  if (provider === 'openai-realtime') {
    return {
      type: 'function',
      name: REALTIME_SEND_TOOL,
      description: REALTIME_TOOL_DESCRIPTION,
      parameters: { type: 'object', properties: { text: { type: 'string', description: TEXT_DESCRIPTION } }, required: ['text'], additionalProperties: false },
    };
  }
  return {
    name: REALTIME_SEND_TOOL,
    description: REALTIME_TOOL_DESCRIPTION,
    parameters: { type: 'OBJECT', properties: { text: { type: 'STRING', description: TEXT_DESCRIPTION } }, required: ['text'] },
  };
}

/** The prefix on text the model should speak, so it never mistakes it for the person. */
export const ORCHESTRATOR_TEXT_PREFIX = '[From the orchestrator, say this to the person in your own words]';

const AUTH_WORDS = /api[ _-]?key|unauthori[sz]ed|authenticat|permission denied|forbidden|quota|billing/i;

function text(data: unknown): string | undefined {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
  return undefined;
}

function json(data: unknown): Record<string, unknown> | undefined {
  const t = text(data);
  if (t === undefined) return undefined;
  try {
    const v = JSON.parse(t) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** 16 kHz → `rate` by linear interpolation (OpenAI takes 24 kHz). */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to || samples.length === 0) return samples;
  const n = Math.floor((samples.length * to) / from);
  const out = new Float32Array(n);
  const step = from / to;
  for (let i = 0; i < n; i++) {
    const at = i * step;
    const lo = Math.floor(at);
    const hi = Math.min(lo + 1, samples.length - 1);
    const f = at - lo;
    out[i] = samples[lo]! * (1 - f) + samples[hi]! * f;
  }
  return out;
}

/** The rate in an audio mime type ("audio/pcm;rate=24000"). */
function rateOf(mime: string): number {
  const m = /rate=(\d+)/.exec(mime);
  const r = m ? Number(m[1]) : REALTIME_OUTPUT_RATE;
  return r >= 8000 && r <= 48000 ? r : REALTIME_OUTPUT_RATE;
}

// ------------------------------------------------------------------ OpenAI Realtime

const OPENAI_RATE = 24_000;

export function openAiAdapter(): RealtimeAdapter {
  /** Input transcripts being built, per conversation item. */
  const transcripts = new Map<string, string>();
  const calls = new Set<string>();
  return {
    provider: 'openai-realtime',
    url: (endpoint, _key, model) => `${endpoint.ws}?model=${encodeURIComponent(model)}`,
    // The key goes in a subprotocol: the WHATWG WebSocket in main cannot set an Authorization header.
    protocols: (key) => ['realtime', `openai-insecure-api-key.${key}`],
    setup: ({ instructions, model, voice }) => [
      {
        type: 'session.update',
        session: {
          type: 'realtime',
          model,
          instructions,
          output_modalities: ['audio'],
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: OPENAI_RATE },
              transcription: { model: 'gpt-4o-mini-transcribe' },
              turn_detection: { type: 'server_vad', create_response: true, interrupt_response: true },
            },
            output: { format: { type: 'audio/pcm', rate: OPENAI_RATE }, ...(voice ? { voice } : {}) },
          },
          tools: [realtimeTool('openai-realtime')],
          tool_choice: 'auto',
        },
      },
    ],
    audio: (samples) => [{ type: 'input_audio_buffer.append', audio: base64(floatToPcm16(resample(samples, VOICE_SAMPLE_RATE, OPENAI_RATE))) }],
    // 700 ms of silence lets the server's voice detection close the turn after push-to-talk is let go.
    endOfInput: () => [{ type: 'input_audio_buffer.append', audio: base64(new Uint8Array(Math.round(OPENAI_RATE * 0.7) * 2)) }],
    toolOutput: (call, output) => [{ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.id, output } }],
    say: (t) => [{ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${ORCHESTRATOR_TEXT_PREFIX} ${t}` }] } }],
    userText: (t) => [{ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] } }],
    respond: () => [{ type: 'response.create' }],
    parse(data) {
      const m = json(data);
      if (!m) return [];
      switch (m.type) {
        case 'session.updated':
          return [{ type: 'ready' }];
        case 'response.created':
          return [{ type: 'response-started' }];
        case 'response.done':
          return [{ type: 'response-done' }];
        case 'response.output_audio.delta':
        case 'response.audio.delta':
          return typeof m.delta === 'string' && m.delta ? [{ type: 'audio', pcm: m.delta, rate: OPENAI_RATE }] : [];
        case 'input_audio_buffer.speech_started':
          return [{ type: 'interrupted' }];
        case 'conversation.item.input_audio_transcription.delta': {
          const id = str(m.item_id);
          const t = (transcripts.get(id) ?? '') + str(m.delta);
          transcripts.set(id, t);
          return [{ type: 'input-transcript', text: t, final: false }];
        }
        case 'conversation.item.input_audio_transcription.completed': {
          const id = str(m.item_id);
          transcripts.delete(id);
          return [{ type: 'input-transcript', text: str(m.transcript), final: true }];
        }
        case 'response.function_call_arguments.done': {
          const id = str(m.call_id);
          if (!id || calls.has(id)) return [];
          calls.add(id);
          let args: unknown;
          try {
            args = JSON.parse(str(m.arguments) || '{}');
          } catch {
            args = undefined;
          }
          return [{ type: 'tool-call', id, name: str(m.name), args }];
        }
        case 'error': {
          const e = obj(m.error);
          const code = str(e.code);
          const message = str(e.message);
          if (['invalid_api_key', 'insufficient_quota', 'unauthorized'].includes(code) || AUTH_WORDS.test(message)) return [{ type: 'refused' }];
          return [{ type: 'error', message: `${code || str(e.type) || 'error'}: ${message}`.slice(0, 300) }];
        }
        default:
          return [];
      }
    },
    refusedClose: (code, reason) => code === 1008 || code === 4001 || code === 4003 || AUTH_WORDS.test(reason),
    probe: (endpoint, key) => ({ url: `${endpoint.http}/models`, init: { method: 'GET', headers: { Authorization: `Bearer ${key}` } } }),
  };
}

// ------------------------------------------------------------------ Gemini Live

export function geminiAdapter(): RealtimeAdapter {
  let input = '';
  let responding = false;
  return {
    provider: 'gemini-live',
    url: (endpoint, key) => `${endpoint.ws}?key=${encodeURIComponent(key)}`,
    protocols: () => undefined,
    setup: ({ instructions, model, voice }) => [
      {
        setup: {
          model: model.startsWith('models/') ? model : `models/${model}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            ...(voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } : {}),
          },
          systemInstruction: { parts: [{ text: instructions }] },
          tools: [{ functionDeclarations: [realtimeTool('gemini-live')] }],
          inputAudioTranscription: {},
        },
      },
    ],
    audio: (samples) => [{ realtimeInput: { audio: { mimeType: `audio/pcm;rate=${VOICE_SAMPLE_RATE}`, data: base64(floatToPcm16(samples)) } } }],
    endOfInput: () => [{ realtimeInput: { audioStreamEnd: true } }],
    toolOutput: (call, output) => [{ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { result: output } }] } }],
    say: (t) => [{ clientContent: { turns: [{ role: 'user', parts: [{ text: `${ORCHESTRATOR_TEXT_PREFIX} ${t}` }] }], turnComplete: true } }],
    userText: (t) => [{ clientContent: { turns: [{ role: 'user', parts: [{ text: t }] }], turnComplete: true } }],
    respond: () => [],
    parse(data) {
      const m = json(data);
      if (!m) return [];
      const out: ProviderEvent[] = [];
      if ('setupComplete' in m) out.push({ type: 'ready' });
      const tc = obj(m.toolCall);
      if (Array.isArray(tc.functionCalls)) {
        for (const f of tc.functionCalls) {
          const c = obj(f);
          out.push({ type: 'tool-call', id: str(c.id), name: str(c.name), args: c.args });
        }
      }
      const sc = obj(m.serverContent);
      const heard = str(obj(sc.inputTranscription).text);
      if (heard) {
        input += heard;
        out.push({ type: 'input-transcript', text: input.trim(), final: false });
      }
      if (sc.interrupted === true) {
        out.push({ type: 'interrupted' });
        if (responding) out.push({ type: 'response-done' });
        responding = false;
      }
      const parts = Array.isArray(obj(sc.modelTurn).parts) ? (obj(sc.modelTurn).parts as unknown[]) : [];
      for (const p of parts) {
        const d = obj(obj(p).inlineData);
        if (typeof d.data !== 'string' || !d.data || !str(d.mimeType).startsWith('audio/')) continue;
        if (!responding) {
          responding = true;
          out.push({ type: 'response-started' });
          // The model answers: what the person said is complete.
          if (input.trim()) out.push({ type: 'input-transcript', text: input.trim(), final: true });
          input = '';
        }
        out.push({ type: 'audio', pcm: d.data, rate: rateOf(str(d.mimeType)) });
      }
      if (sc.turnComplete === true) {
        if (input.trim()) out.push({ type: 'input-transcript', text: input.trim(), final: true });
        input = '';
        if (responding) out.push({ type: 'response-done' });
        responding = false;
      }
      const err = obj(m.error);
      if (str(err.message)) out.push(AUTH_WORDS.test(str(err.message)) ? { type: 'refused' } : { type: 'error', message: str(err.message).slice(0, 300) });
      return out;
    },
    // Gemini accepts the upgrade and then closes with 1008 (policy) and a reason such as "API key not valid".
    refusedClose: (code, reason) => (code === 1008 && AUTH_WORDS.test(reason)) || /api key not valid|api_key_invalid/i.test(reason),
    probe: (endpoint, key) => ({ url: `${endpoint.http}/models?key=${encodeURIComponent(key)}`, init: { method: 'GET' } }),
  };
}

export function adapterFor(provider: OrchestratorRealtimeProvider): RealtimeAdapter {
  return provider === 'openai-realtime' ? openAiAdapter() : geminiAdapter();
}
