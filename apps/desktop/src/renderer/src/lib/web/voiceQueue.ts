import { VOICE_AUDIO_CHUNK_MAX, VOICE_SAMPLE_RATE } from '@oide/protocol';

/**
 * A voice session's commands over HTTP (wiki web-mode.md › The microphone). Each `invoke` is a request of its own, and
 * separate requests can arrive out of order, so a session's `voice.audio`, `voice.tap`, `voice.hold` and `voice.close`
 * go one after another: each waits for the answer to the one before it. Audio that waits is joined into fewer requests.
 *
 * Half a request is never sent. When a request fails, does not answer in `VOICE_ANSWER_MS`, or more than
 * `VOICE_WAIT_MAX_MS` of audio waits, the session is lost: nothing more of it goes out but its cancel, and every call for
 * it is refused with `[connection_lost]` and a line for the person. A cancel (Esc) never waits behind audio.
 */

/** How much audio may wait for a slow connection. */
export const VOICE_WAIT_MAX_MS = 10_000;
/** How long the server may take to answer a chunk, a tap or a hold (`voice.close` answers once the words are sent). */
export const VOICE_ANSWER_MS = 10_000;
/** A cancel that did not get through is told again this often, this many times in all. */
const CANCEL_RETRY_MS = 2_000;
const CANCEL_TRIES = 5;

export const VOICE_LOST = 'The connection to the oIDE server was lost, so what you said was not sent.';
export const VOICE_TOO_SLOW = 'The connection to the oIDE server is too slow for voice, so what you said was not sent.';
/** The words were complete and on their way to the orchestrator. */
export const VOICE_MAYBE_LOST = 'The connection to the oIDE server was lost. What you said may not have been sent: check the conversation.';

const LOST = '[connection_lost] ';
export const connectionLost = (line: string): Error => new Error(LOST + line);
/** The line for the person when a call failed because the session's connection was lost. */
export function connectionLostLine(err: unknown): string | undefined {
  const message = String((err as Error)?.message ?? err);
  return message.startsWith(LOST) ? message.slice(LOST.length) : undefined;
}

/** A failed call to the web server: `answered` by the command itself, or not (no connection, or only an HTTP `status`). */
export class WebCallError extends Error {
  constructor(
    message: string,
    readonly answered: boolean,
    readonly status?: number,
  ) {
    super(message);
  }
}

const QUEUED = ['voice.audio', 'voice.tap', 'voice.hold', 'voice.close'] as const;
type QueuedCommand = (typeof QUEUED)[number];
export const isQueuedVoiceCommand = (command: string): command is QueuedCommand => (QUEUED as readonly string[]).includes(command);

type Input = { sessionId: string; pcm?: string; cancel?: boolean };
type Call = (command: QueuedCommand, input: Input, signal?: AbortSignal) => Promise<unknown>;

/** The most samples' bytes one `voice.audio` takes: whole groups of 4 base64 characters, and whole 16-bit samples. */
const REQUEST_BYTES = Math.floor(Math.floor(VOICE_AUDIO_CHUNK_MAX / 4) * 3 / 2) * 2;
const WAIT_BYTES = (VOICE_WAIT_MAX_MS / 1000) * VOICE_SAMPLE_RATE * 2;

/** A proxy gave up waiting, not the server: it has the whole request and still sends it. */
const PROXY_TIMEOUT = [408, 504, 524];

interface Step {
  command: QueuedCommand;
  input: Input;
  /** `voice.audio`: the chunks this request joins. */
  pcm: string[];
  bytes: number;
  callers: Array<{ resolve(value: unknown): void; reject(err: Error): void }>;
}

interface SessionQueue {
  id: string;
  waiting: Step[];
  waitingBytes: number;
  sending: Step | undefined;
  abort: AbortController | undefined;
  /** Set once it is cancelled or lost: nothing of it goes out any more. */
  over: Error | undefined;
}

const base64Bytes = (s: string) => (s.length / 4) * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
/** One base64 text for several: each has its own padding, so they cannot just be put together. */
const joinPcm = (parts: string[]) => (parts.length === 1 ? parts[0]! : btoa(parts.map((p) => atob(p)).join('')));

export class VoiceQueue {
  /** An ended session stays known (a few bytes), so a call that comes late is refused, not sent. */
  private readonly sessions = new Map<string, SessionQueue>();

  constructor(private readonly call: Call) {}

  send(command: QueuedCommand, input: Input): Promise<unknown> {
    const q = this.of(input.sessionId);
    if (command === 'voice.close' && input.cancel) return this.cancel(q);
    if (q.over) return Promise.reject(q.over);
    return new Promise((resolve, reject) => {
      const caller = { resolve, reject };
      const audio = command === 'voice.audio' ? (input.pcm ?? '') : '';
      const bytes = base64Bytes(audio);
      const last = q.waiting.at(-1);
      if (command === 'voice.audio' && last?.command === command && last.bytes + bytes <= REQUEST_BYTES) {
        last.pcm.push(audio);
        last.bytes += bytes;
        last.callers.push(caller);
      } else q.waiting.push({ command, input, pcm: [audio], bytes, callers: [caller] });
      q.waitingBytes += bytes;
      if (q.waitingBytes > WAIT_BYTES) this.lose(q, VOICE_TOO_SLOW);
      else if (!q.sending) void this.run(q);
    });
  }

  private of(id: string): SessionQueue {
    let q = this.sessions.get(id);
    if (!q) this.sessions.set(id, (q = { id, waiting: [], waitingBytes: 0, sending: undefined, abort: undefined, over: undefined }));
    return q;
  }

  private async run(q: SessionQueue): Promise<void> {
    for (let step = q.waiting.shift(); step; step = q.waiting.shift()) {
      q.sending = step;
      q.waitingBytes -= step.bytes;
      try {
        const value = await this.request(q, step);
        for (const c of step.callers) c.resolve(value);
      } catch (err) {
        const why = lostBy(step.command, err);
        if (why && !q.over) this.lose(q, why);
        for (const c of step.callers) c.reject(q.over ?? (err as Error));
      }
    }
    q.sending = undefined;
  }

  private async request(q: SessionQueue, step: Step): Promise<unknown> {
    const abort = (q.abort = new AbortController());
    let late = false;
    const timer =
      step.command === 'voice.close'
        ? undefined
        : setTimeout(() => {
            late = true;
            abort.abort();
          }, VOICE_ANSWER_MS);
    try {
      return await this.call(step.command, step.command === 'voice.audio' ? { ...step.input, pcm: joinPcm(step.pcm) } : step.input, abort.signal);
    } catch (err) {
      throw late ? connectionLost(VOICE_TOO_SLOW) : err;
    } finally {
      clearTimeout(timer);
      q.abort = undefined;
    }
  }

  private lose(q: SessionQueue, line: string): void {
    this.end(q, connectionLost(line));
    // The request under way may never be answered.
    q.abort?.abort();
    void this.tellCancel(q.id).catch(() => this.retryCancel(q.id));
  }

  private async cancel(q: SessionQueue): Promise<unknown> {
    if (!q.over) this.end(q, new Error('[cancelled] The voice session was cancelled'));
    try {
      return await this.tellCancel(q.id);
    } catch (err) {
      void this.retryCancel(q.id);
      throw err;
    }
  }

  private end(q: SessionQueue, why: Error): void {
    q.over = why;
    q.waitingBytes = 0;
    for (const step of q.waiting.splice(0)) for (const c of step.callers) c.reject(why);
  }

  private tellCancel(sessionId: string): Promise<unknown> {
    return this.call('voice.close', { sessionId, cancel: true });
  }

  /** The server ends the session on its own once this tab's event stream is gone; a stream that stays up needs the cancel. */
  private async retryCancel(sessionId: string): Promise<void> {
    for (let i = 1; i < CANCEL_TRIES; i++) {
      await new Promise((r) => setTimeout(r, CANCEL_RETRY_MS));
      try {
        await this.tellCancel(sessionId);
        return;
      } catch (err) {
        if (err instanceof WebCallError && err.answered) return;
      }
    }
  }
}

/** The line when this failure loses the session; undefined when the command itself refused (`needs_model`). */
function lostBy(command: QueuedCommand, err: unknown): string | undefined {
  const line = connectionLostLine(err);
  if (line) return line;
  const e = err instanceof WebCallError ? err : undefined;
  // A chunk that did not arrive leaves a hole, whatever the reason.
  if (command === 'voice.audio') return VOICE_LOST;
  if (e?.answered) return undefined;
  if (command !== 'voice.close') return VOICE_LOST;
  return e?.status !== undefined && PROXY_TIMEOUT.includes(e.status) ? undefined : VOICE_MAYBE_LOST;
}
