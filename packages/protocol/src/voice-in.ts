import { z } from 'zod';
import { ORCHESTRATOR_STT_MODELS, OrchestratorSttModel } from './orchestrator.js';

/**
 * Voice in (ADR 0059 Decision 9, ADR 0060, wiki voice-in.md): the person talks to the orchestrator. The renderer
 * captures the microphone (one 16 kHz mono stream, `lib/voice/microphone.ts`) and streams it to main, where an
 * on-device Whisper model (sherpa-onnx, in its own utility process) turns it into text. Only the final transcript
 * reaches the orchestrator (`orchestrator.send(text, 'voice')`); in local mode no audio is stored or sent anywhere. In
 * web mode the browser streams it to the oIDE server, where main runs, and it goes no further.
 */

/** The sample rate of every voice stream: what Whisper takes. */
export const VOICE_SAMPLE_RATE = 16_000;

/** Longest `voice.audio` chunk: one second of 16-bit samples, base64 (32,000 bytes → 42,668 chars). */
export const VOICE_AUDIO_CHUNK_MAX = 44_000;

/**
 * Whisper hears at most 30 s at once: the longest piece of audio it gets. A push or a tap longer than this is
 * transcribed in pieces and sent as one message; a request after the wake word ends (and is sent) at this length.
 */
export const VOICE_UTTERANCE_MAX_MS = 28_000;

/** A push or a tap stops listening at this length, and what was heard is sent: the microphone is never left open. */
export const VOICE_MESSAGE_MAX_MS = 15 * 60_000;

/** A tap that ends with the next press (`tapSend: 'press'`) stops listening after this long without speech. */
export const VOICE_DICTATION_QUIET_MS = 2 * 60_000;

/** Stands in the message where a piece could not be transcribed. */
export const VOICE_GAP_MARK = '[a part here could not be transcribed]';

/** One file of a speech model, pinned to a revision and checked by its SHA-256 after download. */
export interface SttModelFile {
  role: 'encoder' | 'decoder' | 'tokens';
  name: string;
  bytes: number;
  sha256: string;
}

export interface SttModelInfo {
  id: OrchestratorSttModel;
  label: string;
  /** Hugging Face repository and the commit every file is pinned to. */
  repo: string;
  revision: string;
  files: readonly SttModelFile[];
  /** Total download, bytes (the sum of `files`). */
  bytes: number;
}

const TOKENS_SHA256 = 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126';

function model(id: OrchestratorSttModel, label: string, revision: string, encoder: [number, string], decoder: [number, string]): SttModelInfo {
  const size = id.replace('whisper-', '');
  const files: SttModelFile[] = [
    { role: 'encoder', name: `${size}-encoder.int8.onnx`, bytes: encoder[0], sha256: encoder[1] },
    { role: 'decoder', name: `${size}-decoder.int8.onnx`, bytes: decoder[0], sha256: decoder[1] },
    { role: 'tokens', name: `${size}-tokens.txt`, bytes: 816_730, sha256: TOKENS_SHA256 },
  ];
  return { id, label, repo: `csukuangfj/sherpa-onnx-whisper-${size}`, revision, files, bytes: files.reduce((n, f) => n + f.bytes, 0) };
}

/**
 * The on-device speech-to-text models (Settings › Orchestrator › `sttModel`): OpenAI's multilingual Whisper (MIT),
 * int8 ONNX exports for sherpa-onnx. Downloaded on first use into `<userData>/voice/stt/<id>/`.
 */
export const STT_MODELS: Record<OrchestratorSttModel, SttModelInfo> = {
  'whisper-tiny': model(
    'whisper-tiny',
    'Whisper tiny',
    '65176e2deb88badc814a94058666cadccc29b61c',
    [12_937_772, 'd24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434'],
    [89_855_401, 'd2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925'],
  ),
  'whisper-base': model(
    'whisper-base',
    'Whisper base',
    'bb53ee204431c90d314c1cc08d28d23e5b7927cc',
    [29_120_534, '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11'],
    [130_672_026, '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d'],
  ),
  'whisper-small': model(
    'whisper-small',
    'Whisper small',
    '8f3c18b358db4d1f2fc1eae49d75cd20989e4309',
    [112_442_483, '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9'],
    [262_226_114, 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee'],
  ),
};

/** The download URL of one model file (pinned revision: the bytes never change under the same URL). */
export function sttModelFileUrl(m: SttModelInfo, file: SttModelFile): string {
  return `https://huggingface.co/${m.repo}/resolve/${m.revision}/${file.name}`;
}

/** "160 MB": a model's download size as the person reads it. */
export function formatModelSize(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

/** Every model id, smallest first (the order of `ORCHESTRATOR_STT_MODELS`). */
export const STT_MODEL_IDS: readonly OrchestratorSttModel[] = ORCHESTRATOR_STT_MODELS;

/**
 * What opened a voice session. `push`: the shortcut is held (the utterance ends when it is let go). `toggle`: it was
 * tapped (the utterance ends at a pause, or at the next tap; with `tapSend: 'press'` only at the next tap). `wake`: the
 * wake word is on; the microphone stays open and only speech that starts with "Hey oIDE" is heard, until a pause.
 */
export const VoiceTrigger = z.enum(['push', 'toggle', 'wake']);
export type VoiceTrigger = z.infer<typeof VoiceTrigger>;

const SessionId = z.string().regex(/^v[0-9a-z]{1,24}$/);

export const VoiceOpenInput = z.object({ trigger: VoiceTrigger }).strict();
export const VoiceOpenOutput = z.object({ sessionId: SessionId });

/** One chunk of the microphone stream: 16 kHz mono, signed 16-bit little-endian, base64. */
export const VoiceAudioInput = z
  .object({
    sessionId: SessionId,
    pcm: z
      .string()
      .max(VOICE_AUDIO_CHUNK_MAX)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  })
  .strict();
export type VoiceAudioInput = z.infer<typeof VoiceAudioInput>;

/** `voice.tap`: the push-to-talk key was let go quickly, so the held session becomes a toggled one. */
export const VoiceTapInput = z.object({ sessionId: SessionId }).strict();

/**
 * `voice.hold`: the key is still down after a tap's time, so the press is a hold. Sent only with a cloud voice and
 * `tapSend: 'press'`: until then main keeps the audio, since a tap is transcribed on this computer and never streamed.
 */
export const VoiceHoldInput = z.object({ sessionId: SessionId }).strict();

/** End a session. `cancel`: drop what was heard (Esc), nothing is sent. */
export const VoiceCloseInput = z.object({ sessionId: SessionId, cancel: z.boolean().default(false) }).strict();

/** The speech model of Settings › Orchestrator on this computer. */
export const VoiceModelStatus = z.object({
  model: OrchestratorSttModel,
  label: z.string().max(100),
  /** Download size, bytes. */
  bytes: z.number().int().nonnegative(),
  installed: z.boolean(),
  /** While it downloads: bytes so far of `bytes`. */
  download: z.object({ received: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).optional(),
  /** The last download or load failed. */
  error: z.string().max(500).optional(),
});
export type VoiceModelStatus = z.infer<typeof VoiceModelStatus>;

/**
 * Whether the push-to-talk shortcut works while another app has focus (a global shortcut). `taken`: another app holds
 * it. `unusable`: it cannot be a global shortcut (no modifier, or a key the system does not take).
 */
export const VoiceShortcutState = z.enum(['working', 'taken', 'unusable']);
export type VoiceShortcutState = z.infer<typeof VoiceShortcutState>;

/** The last result for one shortcut (`orchestrator.pushToTalk`); a window ignores it once the setting is another one. */
export const VoiceShortcutStatus = z.object({ combo: z.string().min(1).max(40), state: VoiceShortcutState });
export type VoiceShortcutStatus = z.infer<typeof VoiceShortcutStatus>;

export const VoiceStatus = z.object({
  /** False where voice in does not run. */
  available: z.boolean(),
  model: VoiceModelStatus,
  /** Unset: not tried yet, or the orchestrator is off. */
  shortcut: VoiceShortcutStatus.optional(),
});
export type VoiceStatus = z.infer<typeof VoiceStatus>;

/** What the voice session is doing, for the listening pill (and the orchestrator button). */
export const VoiceState = z.enum(['idle', 'spotting', 'listening', 'transcribing']);
export type VoiceState = z.infer<typeof VoiceState>;

/** What the person must know about a message: a piece was lost, or why listening stopped on its own. */
export const VoiceNotice = z.enum(['gap', 'quiet', 'length']);
export type VoiceNotice = z.infer<typeof VoiceNotice>;

export const VOICE_NOTICE_LINES: Readonly<Record<VoiceNotice, string>> = {
  gap: 'A part of what you said could not be turned into text. The message marks where.',
  quiet: `Listening stopped after ${VOICE_DICTATION_QUIET_MS / 60_000} minutes without speech.`,
  length: `Listening stopped: ${VOICE_MESSAGE_MAX_MS / 60_000} minutes is the longest one message can be.`,
};

/** `voice.event`: main → renderer. Text is shown in the window only; it is never logged or sent anywhere else. */
export const VoiceEvent = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('state'), sessionId: SessionId.optional(), state: VoiceState }),
  /** What was heard so far of the utterance (it changes as the person speaks); the end of it when it is long. */
  z.object({ kind: z.literal('partial'), text: z.string().max(2000) }),
  /** How long the person has been talking, pauses included: once a second, from 30 s on. */
  z.object({ kind: z.literal('spoken'), sessionId: SessionId, seconds: z.number().int().nonnegative() }),
  /** Something the person must know about this message (`VOICE_NOTICE_LINES`). */
  z.object({ kind: z.literal('notice'), sessionId: SessionId, notice: VoiceNotice }),
  /**
   * The utterance's final text; `sent` when it went to the orchestrator. Empty and not sent: the person pressed and
   * nothing was heard. It can come after the window let go of the session, so it names it (a cloud voice's turn does not).
   */
  z.object({ kind: z.literal('final'), sessionId: SessionId.optional(), text: z.string().max(2000), sent: z.boolean() }),
  /** Voice activity: the person started or stopped speaking (barge-in for spoken replies). */
  z.object({ kind: z.literal('speech'), speaking: z.boolean() }),
  z.object({ kind: z.literal('model'), status: VoiceModelStatus }),
  /**
   * The utterance was kept while the speech model downloads (voice setup): it is transcribed and sent once the model
   * is ready, with no second press.
   */
  z.object({ kind: z.literal('waiting'), sessionId: SessionId }),
  /**
   * The session ended on main's side: close the microphone. `ended`: it is over (a toggled utterance was sent at a
   * pause, nothing was said in time, the engine failed, or the window closed it). `replaced`: another session (maybe
   * in another window) took the one microphone slot; the window must not reopen its wake word session on its own.
   */
  z.object({ kind: z.literal('closed'), sessionId: SessionId, reason: z.enum(['ended', 'replaced']) }),
  /** The push-to-talk shortcut was pressed while no oIDE window had focus (a global shortcut gives no key-up: a tap). */
  z.object({ kind: z.literal('toggle') }),
  /** Whether the push-to-talk shortcut works from other apps changed (`VoiceStatus.shortcut`), for every window. */
  z.object({ kind: z.literal('shortcut'), status: VoiceShortcutStatus.optional() }),
  /** Another app holds the push-to-talk shortcut: sent to one window, once per shortcut, which warns the person. */
  z.object({ kind: z.literal('shortcut-taken'), combo: VoiceShortcutStatus.shape.combo }),
  /**
   * The push-to-talk shortcut went down, or up, or Esc was pressed, while an iframe of this window (a design preview,
   * an extension panel) had the keyboard focus: the window itself never sees those keys, so main tells it.
   */
  z.object({ kind: z.literal('press') }),
  z.object({ kind: z.literal('release') }),
  z.object({ kind: z.literal('cancel') }),
  /** The session, or its utterance, failed; it can come after the key was let go. Only the session's window shows it. */
  z.object({ kind: z.literal('error'), sessionId: SessionId, message: z.string().max(500) }),
]);
export type VoiceEvent = z.infer<typeof VoiceEvent>;

// ------------------------------------------------------------------ what came of a press of push-to-talk

/** How push-to-talk was pressed: the shortcut in an oIDE window, the orchestrator button, or the shortcut in another app. */
export const VoicePressSource = z.enum(['key', 'button', 'global']);
export type VoicePressSource = z.infer<typeof VoicePressSource>;

/**
 * What came of one press. `listening`: it listens. `ended`: it ended the tapped session that was listening.
 * `cancelled`: Esc or a second tap before it listened. Every other one is a reason it does not listen
 * (`VOICE_PRESS_LINES`).
 */
export const VoicePressOutcome = z.enum([
  'listening',
  'ended',
  'cancelled',
  'off',
  'needs-model',
  'not-set-up',
  'mic-blocked',
  'no-mic',
  'mic-not-opened',
  'mic-needs-https',
  'released-early',
  'no-window',
  'failed',
]);
export type VoicePressOutcome = z.infer<typeof VoicePressOutcome>;
export type VoicePressFailure = Exclude<VoicePressOutcome, 'listening' | 'ended' | 'cancelled'>;

/**
 * Why a press does not listen, as the person reads it: in the window's pill, and in the desktop notification for a
 * press in another app. The pill has more to say for two of them: the download offer (`needs-model`) and the error
 * itself (`failed`), which never leaves the window.
 */
export const VOICE_PRESS_LINES: Readonly<Record<VoicePressFailure, string>> = {
  off: 'The orchestrator is off. Turn it on in Settings › Orchestrator.',
  'needs-model': 'Voice needs the speech model. Download it in Settings › Orchestrator.',
  'not-set-up': 'Voice is not set up. Set it up in Settings › Orchestrator; typing works now.',
  'mic-blocked': 'oIDE may not use the microphone. Allow it in your system settings, then try again.',
  'no-mic': 'No microphone was found.',
  'mic-not-opened': 'The microphone did not open. Check that it is connected, or pick another in Settings › Orchestrator.',
  'mic-needs-https': 'The browser allows the microphone only over HTTPS or on localhost. Open oIDE at an https:// address to talk to it.',
  'released-early': 'The microphone was still opening. Hold until you see Listening.',
  'no-window': 'No oIDE window is open. Open oIDE, then press again.',
  failed: 'Voice could not start. Try again.',
};

/** The lines that differ in web mode, where the browser guards the microphone. */
export const VOICE_PRESS_LINES_WEB: Readonly<Partial<Record<VoicePressFailure, string>>> = {
  'mic-blocked': "The browser does not let oIDE use the microphone. Allow it for this site in the browser's site settings, then try again.",
};

/** `voice.pressed`: enums only, never what was said, an error's text or the microphone's name. Main finds `no-window` itself. */
export const VoicePressedInput = z.object({ source: VoicePressSource, outcome: VoicePressOutcome.exclude(['no-window']) }).strict();
export type VoicePressedInput = z.infer<typeof VoicePressedInput>;

// ------------------------------------------------------------------ transcript helpers (pure, shared)

interface Word {
  text: string;
  /** Index in the original text just after this word. */
  end: number;
}

/** Words of a transcript, lower case, without punctuation, spelled letters joined ("O. I. D. E." → "oide"). */
function transcriptWords(text: string): Word[] {
  const out: Word[] = [];
  let run: Word | undefined;
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)) {
    // "I'd" stays one word ("i'd"), so a contraction is never read as spelled letters.
    const w = m[0].toLowerCase().replace(/’/gu, "'");
    const end = m.index + m[0].length;
    if (w.length === 1 && /\p{L}/u.test(w)) {
      if (run) {
        run.text += w;
        run.end = end;
      } else out.push((run = { text: w, end }));
      continue;
    }
    run = undefined;
    out.push({ text: w, end });
  }
  return out;
}

/** Lower case, no punctuation, single spaces, and spelled letters joined ("o. i. d. e" → "oide"). */
export function normalizeTranscript(text: string): string {
  return transcriptWords(text)
    .map((w) => w.text)
    .join(' ');
}

const WAKE_GREETINGS = new Set(['hey', 'hi', 'hello', 'hallo', 'hay', 'hei', 'okay', 'ok']);
/** A greeting Whisper ran together with the "o" of oIDE ("Heyo ID"): the name that follows lacks its "o". */
const WAKE_GREETINGS_O = new Set(['heyo', 'hayo', 'hio']);
/** How Whisper writes "oIDE" after a greeting, normalized (`normalizeTranscript`). */
const WAKE_NAMES = ['oide', 'oh ide', 'o ide', 'oh id', 'o id', 'ide', 'id', 'oid', 'oyd', 'oidy', 'oidee', 'oid e', 'oh eyed', 'oh idea', 'o idea'];
const WAKE_NAMES_AFTER_O = ['ide', 'id', 'idee', 'idea', 'eyed'];

/**
 * The wake word ("Hey oIDE") at the start of a transcript (within its first three words), and what was said after
 * it, in the person's own casing. Matched on the normalized text, so "Hey, O.I.D.E.", "hey oide" and "Hey OID" count.
 */
export function matchWakeWord(text: string): { matched: boolean; rest: string } {
  const words = transcriptWords(text);
  for (let i = 0; i < Math.min(words.length, 3); i++) {
    const names = WAKE_GREETINGS.has(words[i]!.text) ? WAKE_NAMES : WAKE_GREETINGS_O.has(words[i]!.text) ? WAKE_NAMES_AFTER_O : [];
    for (const name of names) {
      const parts = name.split(' ');
      if (!parts.every((p, k) => words[i + 1 + k]?.text === p)) continue;
      const end = words[i + parts.length]!.end;
      return { matched: true, rest: text.slice(end).replace(/^[\s,.!?;:-]+/u, '').trim() };
    }
  }
  return { matched: false, rest: '' };
}

const OPEN_ENDINGS = new Set(['and', 'or', 'but', 'so', 'the', 'a', 'an', 'to', 'with', 'for', 'of', 'in', 'on', 'that', 'um', 'uh', 'then', 'because', 'my', 'your', 'this']);

/**
 * "Start working before I finish talking" (`startOnPartial`): a transcript reads as a complete request when it has at
 * least three words, ends a sentence (. ? !, not "…"), and its last word does not leave it open ("and", "the", "um").
 */
export function isClearlyComplete(text: string): boolean {
  const t = text.trim();
  if (!/[.?!]$/u.test(t) || /(\.\.\.|…)$/u.test(t)) return false;
  const words = normalizeTranscript(t).split(' ').filter(Boolean);
  if (words.length < 3) return false;
  return !OPEN_ENDINGS.has(words[words.length - 1]!);
}

/**
 * Whisper's text for silence or noise ("[BLANK_AUDIO]", "(music)", "Thank you." on an empty clip) is not a request.
 * Bracketed tags are removed; what is left is trimmed.
 */
export function cleanTranscript(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Signed 16-bit little-endian PCM bytes from samples in [-1, 1]. */
export function floatToPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return out;
}

/** Samples in [-1, 1] from signed 16-bit little-endian PCM bytes (an odd last byte is dropped). */
export function pcm16ToFloat(bytes: Uint8Array): Float32Array {
  const n = Math.floor(bytes.length / 2);
  const out = new Float32Array(n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
  return out;
}
