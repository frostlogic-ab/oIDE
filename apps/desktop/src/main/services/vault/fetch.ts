import { Agent as HttpAgent, request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import type { VaultAccessInfo, VaultEntryKind, VaultEntrySummary, VaultFetchFailed, VaultLogResult, VaultUse, VaultUseStopped } from '@oide/protocol';
import { VAULT_FETCH_LIMITS, type VaultFetchInput, type VaultFetchOutcome } from '@oide/mcp-server';
import { vaultEntrySummary, type VaultEntry, type VaultStore } from '@oide/store';
import { IpcError } from '../../ipc/router.js';
import { refuseSignInFromAgent, type VaultAccess } from './access.js';
import type { VaultAsks } from './ask.js';
import { allowsHost, readHost } from './places.js';
import { valueRemover } from './redact.js';
import type { VaultService } from './vault.js';

type Credential = NonNullable<VaultFetchInput['credential']>;
type Why = VaultUseStopped | VaultFetchFailed;
type Answered = Extract<VaultFetchOutcome, { outcome: 'answered' }>;

/** For tests: a server on this computer with a certificate of its own, under any name. */
export type VaultFetchConnection = Pick<RequestOptions, 'lookup'> & { ca?: string };

export interface VaultFetchesOptions {
  store: Pick<VaultStore, 'readEntry'>;
  vault: Pick<VaultService, 'status' | 'onLock'>;
  access: Pick<VaultAccess, 'request' | 'onEnd' | 'countOpen'>;
  asks: Pick<VaultAsks, 'ask' | 'entryId'>;
  /** Each request that was allowed, once it is over (telemetry). */
  sent?: (agent: string, s: { kind: VaultEntryKind; as: Credential['as']; result: 'ok' | 'redirect' | 'refused' | 'server-error' | Why; ms: number }) => void;
  connection?: VaultFetchConnection;
  timeoutMs?: number;
}

/** One request as it will be sent, but for the credential. */
export interface PlannedFetch {
  use: Extract<VaultUse, { url: string }>;
  secure: boolean;
  /** Of `use.host`, so what was checked is what is connected to. */
  hostname: string;
  port: number;
  path: string;
  headers: Array<[name: string, value: string]>;
  body?: string;
  credential?: Credential;
}

/** One use that may go ahead now. `done` logs how it went. */
interface Allowed {
  entry: VaultEntrySummary;
  access: VaultAccessInfo;
  done: (result: VaultLogResult) => void;
}

interface Running {
  agent: string;
  entry: string;
  access: string;
  stop: (why: VaultUseStopped) => void;
}

const classOf = (status: number) => (status < 300 ? 'ok' : status < 400 ? 'redirect' : status < 500 ? 'refused' : 'server-error');

/** Ends a request without an answer. Nothing of the error it came from is kept: it could quote what was sent. */
class NoAnswer extends Error {
  constructor(
    readonly why: Why,
    readonly code?: string,
  ) {
    super(why);
  }
}

/**
 * Sends an agent's web request with the credential of an entry added (ADR 0068, wiki vault.md › Web requests). The value
 * goes to the host the person or the entry allows and nowhere else: not into the address, a log, an error or the answer.
 */
export class VaultFetches {
  private readonly running = new Set<Running>();
  private disposed = false;

  constructor(private readonly o: VaultFetchesOptions) {
    o.access.countOpen(() => [...this.running].map((r) => r.access));
    o.access.onEnd(({ entry, access }) => this.stop((r) => r.entry === entry && (access === undefined || r.access === access), access === undefined ? 'removed' : 'revoked'));
    o.vault.onLock(() => this.stop(() => true, 'locked'));
  }

  async fetch({ agentId }: { agentId: string }, input: VaultFetchInput, signal?: AbortSignal): Promise<VaultFetchOutcome> {
    const plan = readFetch(input);
    const { use } = plan;
    const { reason } = input;
    refuseSignInFromAgent({ use, reason }, [...plan.headers.flat(), plan.body ?? '', ...Object.values(plan.credential ?? {})]);
    const check = (id: string): VaultEntrySummary => {
      const entry = vaultEntrySummary(this.o.store.readEntry(id));
      credentialFor(entry.kind, plan.credential);
      refusePlainHttp(plan, entry);
      return entry;
    };
    // Its id once it is known: the person may rename it during the wait.
    let wanted = input.entry;
    // As `VaultRuns.run`: the access is used in the step that starts the request, so a lock or a revoke cannot come between.
    for (;;) {
      if (signal?.aborted || this.disposed) return { outcome: 'dropped' };
      if (this.o.vault.status().state !== 'locked') {
        const entry = check(this.o.asks.entryId(wanted));
        wanted = entry.id;
        const asked = this.o.access.request({ agent: agentId, entry: entry.id, use, reason });
        if (asked.state === 'allowed') return this.send(agentId, plan, { entry, access: asked.access, done: asked.done }, signal);
      }
      const answer = await this.o.asks.ask({ agentId }, { entry: wanted, use, reason, check }, signal);
      if (answer.outcome !== 'allowed') return answer;
    }
  }

  /** Archived or removed. Access given to it always stays, so `onEnd` does not say it. */
  agentGone(id: string): void {
    this.stop((r) => r.agent === id, 'archived');
  }

  /** At quit, before the Vault closes. */
  dispose(): void {
    this.disposed = true;
    this.stop(() => true, 'quit');
  }

  private stop(which: (r: Running) => boolean, why: VaultUseStopped): number {
    const found = [...this.running].filter(which);
    for (const r of found) r.stop(why);
    return found.length;
  }

  /** Up to its first wait this runs in the step that used the access. */
  private async send(agent: string, plan: PlannedFetch, { entry, access, done }: Allowed, signal?: AbortSignal): Promise<VaultFetchOutcome> {
    const began = Date.now();
    const as = credentialFor(entry.kind, plan.credential);
    const abort = new AbortController();
    let stopped: VaultUseStopped | undefined;
    const over = (result: number | Why) => {
      done(typeof result === 'number' ? { ok: result < 400, code: result } : { ok: false, stopped: result });
      this.o.sent?.(agent, { kind: entry.kind, as: as.as, result: typeof result === 'number' ? classOf(result) : result, ms: Date.now() - began });
    };
    // Logged at once: the connection may take its time to close.
    const stop = (why: VaultUseStopped) => {
      if (stopped) return;
      stopped = why;
      this.running.delete(running);
      over(why);
      abort.abort();
    };
    const running: Running = { agent, entry: entry.id, access: access.id, stop };
    this.running.add(running);
    const timer = setTimeout(() => stop('timed-out'), this.o.timeoutMs ?? VAULT_FETCH_LIMITS.seconds * 1000);
    const dropped = () => stop('cancelled');
    signal?.addEventListener('abort', dropped, { once: true });
    if (signal?.aborted) dropped();
    try {
      if (stopped) return { outcome: 'stopped', why: stopped };
      refuseOtherHost(plan, entry, access);
      const answer = await exchange(plan, as, this.o.store.readEntry(entry.id), abort.signal, this.o.connection);
      if (stopped) return { outcome: 'stopped', why: stopped };
      over(answer.status);
      return answer;
    } catch (e) {
      if (stopped) return { outcome: 'stopped', why: stopped };
      const { why, code } = e instanceof NoAnswer ? e : new NoAnswer('not-sent');
      over(why);
      if (e instanceof IpcError) throw e;
      return { outcome: 'stopped', why, ...(code ? { code } : {}) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', dropped);
      this.running.delete(running);
    }
  }
}

// ------------------------------------------------------------------ what may be sent

const refuse = (message: string) => new IpcError(message, 'invalid_input');

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** What decides where the request goes, who it is from and where it ends. */
const NOT_THE_AGENTS = /^(?:host|authorization|cookie2?|proxy-.*|content-length|transfer-encoding|connection|keep-alive|te|trailer|upgrade|expect|accept-encoding|forwarded|via|x-forwarded-.*)$/i;
/** Some servers follow these instead of the method and address the person saw. */
const SAYS_OTHERWISE = /^x-(?:http-)?method(?:-override)?$|^x-(?:original|rewrite)-url$/i;

/** Reads what the agent asks for, before anyone is asked. Throws with the reason for what is never sent. */
export function readFetch({ method, url: text, headers, body, credential }: VaultFetchInput): PlannedFetch {
  if (/[^\x21-\x7e]|\\/.test(text)) {
    throw refuse('The url may hold only plain ASCII characters, without spaces or backslashes. Percent-encode others, and write a host with other letters in its xn-- form.');
  }
  if (!URL.canParse(text)) throw refuse('That is not a full url, such as https://api.example.com/v1/items.');
  const url = new URL(text);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw refuse('Only https urls can be used.');
  if (url.username || url.password || /^[a-z]+:\/*[^/?#]*@/i.test(text)) throw refuse('The url may not hold a user name or password. oIDE adds the credential itself.');
  url.hash = '';
  const secure = url.protocol === 'https:';
  // Port 0 stays 0, which `readHost` refuses: the usual port would not be the one the person sees.
  const port = url.port === '' ? (secure ? 443 : 80) : Number(url.port);
  const host = readHost(`${url.hostname}:${port}`, 'token');
  if (host === undefined) throw refuse('The url needs a full host name such as api.example.com, localhost or an IPv4 address, and a port from 1 to 65535 if it names one.');
  const hostname = host.replace(/:\d+$/, '');
  if (!secure && hostname !== 'localhost' && hostname !== '127.0.0.1') throw refuse('Plain http is only for localhost: anyone on the way could read the credential. Use https.');

  const given = new Map<string, [string, string]>();
  const own = credential?.as === 'header' ? credential.header.toLowerCase() : undefined;
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (!HEADER_NAME.test(name)) throw refuse('A header name has a character that is not allowed there.');
    if (NOT_THE_AGENTS.test(name)) throw refuse(`You cannot set the header ${name}: oIDE sets it when it is needed.`);
    if (SAYS_OTHERWISE.test(name)) throw refuse(`You cannot set the header ${name}: the user is shown the method and url, so give the real ones.`);
    if (/[\r\n]/.test(value)) throw refuse(`The header ${name} has a line break in it.`);
    if (!/^[\t\x20-\x7e]*$/.test(value)) throw refuse(`The header ${name} has a character that is not allowed there.`);
    if (key === own) throw refuse(`Leave the header ${name} out: oIDE puts the credential there.`);
    if (given.has(key)) throw refuse(`The header ${name} is there twice.`);
    given.set(key, [name, value]);
  }
  if (given.size > VAULT_FETCH_LIMITS.headers) throw refuse(`At most ${VAULT_FETCH_LIMITS.headers} headers.`);
  if (credential?.as === 'header') {
    const { header } = credential;
    if (!HEADER_NAME.test(header)) throw refuse('The name of the header for the credential has a character that is not allowed there.');
    if ((NOT_THE_AGENTS.test(header) && own !== 'authorization') || SAYS_OTHERWISE.test(header) || own === 'content-type') throw refuse(`The credential cannot go in the header ${header}.`);
  }
  if (credential && 'secretAt' in credential) {
    if (!given.has('content-type')) given.set('content-type', ['Content-Type', credential.as === 'json' ? 'application/json' : 'application/x-www-form-urlencoded']);
    // Now, not after the person said yes.
    fillBody(credential, body, { secret: '', username: '' });
  }
  if (!given.has('user-agent')) given.set('user-agent', ['User-Agent', 'oIDE']);
  if (body !== undefined && Buffer.byteLength(body) > VAULT_FETCH_LIMITS.bytes) throw refuse(`The body is larger than ${VAULT_FETCH_LIMITS.bytes} bytes.`);

  return {
    use: { host, method, url: url.href },
    secure,
    hostname,
    port,
    path: url.pathname + url.search,
    headers: [...given.values()],
    ...(body !== undefined ? { body } : {}),
    ...(credential ? { credential } : {}),
  };
}

/** Where the credential goes. Throws for a kind of entry, or a way, that cannot be used in a web request. */
function credentialFor(kind: VaultEntryKind, asked: Credential | undefined): Credential {
  if (kind === 'file' || kind === 'ssh-key') throw new IpcError(`${kind === 'file' ? 'A file' : 'An SSH key'} cannot be used in a web request, only a token or a login.`, 'wrong_kind');
  const as: Credential = asked ?? { as: kind === 'login' ? 'basic' : 'bearer' };
  if (kind === 'token') {
    if ('usernameAt' in as && as.usernameAt !== undefined) throw new IpcError('A token has no user name: leave usernameAt out.', 'wrong_kind');
    return as;
  }
  if (as.as === 'bearer' || as.as === 'header') throw new IpcError('A login goes in as basic, form or json.', 'wrong_kind');
  if (as.as === 'basic' && as.username !== undefined) throw new IpcError('The login has its own user name: leave username out.', 'wrong_kind');
  return as;
}

/** `readFetch` let only localhost through; for that the entry itself must name it. */
function refusePlainHttp({ secure, use }: PlannedFetch, entry: VaultEntrySummary): void {
  if (!secure && !allowsHost(entry, use.host)) throw new IpcError(`Plain http to ${use.host} is only possible when the entry names that host and port.`, 'not_allowed_host');
}

/** The last check before the value is read: the host is the entry's, port included, or the person allowed this one use of it. */
export function refuseOtherHost(plan: PlannedFetch, entry: VaultEntrySummary, access?: Pick<VaultAccessInfo, 'how' | 'use'>): void {
  refusePlainHttp(plan, entry);
  const { host } = plan.use;
  if (allowsHost(entry, host)) return;
  if (access?.how === 'once' && access.use && 'host' in access.use && access.use.host === host) return;
  throw new IpcError(`${host} is not one of the hosts of this entry.`, 'not_allowed_host');
}

// ------------------------------------------------------------------ with the credential

interface Secret {
  secret: string;
  username?: string;
}

function secretOf(entry: VaultEntry): Secret {
  if (entry.kind === 'token') return { secret: entry.secret.value };
  if (entry.kind === 'login') return { secret: entry.secret.password, username: entry.secret.username };
  throw new NoAnswer('not-sent');
}

const pairOf = (as: Credential, { secret, username }: Secret) => `${username ?? (as.as === 'basic' ? (as.username ?? '') : '')}:${secret}`;

function headerFor(as: Credential, s: Secret): [string, string] | undefined {
  if ('secretAt' in as) return undefined;
  if (as.as === 'basic') return ['Authorization', `Basic ${Buffer.from(pairOf(as, s)).toString('base64')}`];
  if (!/^[\x20-\x7e]+$/.test(s.secret)) throw new NoAnswer('not-sent');
  return as.as === 'bearer' ? ['Authorization', `Bearer ${s.secret}`] : [as.header, s.secret];
}

/** The body with the credential in its named places. */
function fillBody(as: Extract<Credential, { secretAt: string }>, body: string | undefined, { secret, username }: Secret): string {
  const places: Array<[string, string]> = [[as.secretAt, secret], ...(as.usernameAt !== undefined && username !== undefined ? [[as.usernameAt, username] as [string, string]] : [])];
  if (as.as === 'form') {
    const form = new URLSearchParams(body ?? '');
    for (const [name, value] of places) form.set(name, value);
    return form.toString();
  }
  let json: unknown;
  try {
    json = body?.trim() ? parseExactly(body) : {};
  } catch {
    throw refuse('The body is not valid JSON.');
  }
  for (const [pointer, value] of places) setAt(json, pointer, value);
  return JSON.stringify(json);
}

/** Keeps each number as it was written: one with more digits than a double holds would come out as another. */
function parseExactly(text: string): unknown {
  const { rawJSON } = JSON as unknown as { rawJSON(source: string): unknown };
  const reviver = (_key: string, value: unknown, context?: { source: string }) => (typeof value === 'number' && context ? rawJSON(context.source) : value);
  return JSON.parse(text, reviver as (key: string, value: unknown) => unknown);
}

/** Only through what the body itself holds, so `/__proto__/x` is a field like any other and never reaches oIDE's own objects. */
function setAt(json: unknown, pointer: string, value: string): void {
  if (!pointer.startsWith('/')) throw refuse('Give the place in a JSON body as a JSON Pointer, such as /auth/token.');
  const { isRawJSON } = JSON as unknown as { isRawJSON(value: unknown): boolean };
  const keys = pointer.slice(1).split('/').map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
  const put = (into: object, key: string, v: unknown) => Object.defineProperty(into, key, { value: v, enumerable: true, configurable: true, writable: true });
  let at = json;
  keys.forEach((key, i) => {
    if (typeof at !== 'object' || at === null || isRawJSON(at) || (Array.isArray(at) && !/^(?:0|[1-9]\d{0,3})$/.test(key))) throw refuse(`The JSON body has no place ${pointer}.`);
    if (i === keys.length - 1) put(at, key, value);
    else {
      if (!Object.hasOwn(at, key)) put(at, key, {});
      at = (at as Record<string, unknown>)[key];
    }
  });
}

// ------------------------------------------------------------------ the connection

/** Sends it, once and to `use.host` only: no proxy, no redirect, no other connection reused. */
async function exchange(plan: PlannedFetch, as: Credential, entry: VaultEntry, signal: AbortSignal, connection: VaultFetchConnection = {}): Promise<Answered> {
  const secret = secretOf(entry);
  // Made first: a value that could not be removed is not sent.
  const clean = valueRemover([pairOf(as, secret), secret.secret].flatMap(misread));
  const body = 'secretAt' in as ? fillBody(as, plan.body, secret) : plan.body;
  const own = headerFor(as, secret);
  const bodyless = body === undefined && ['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(plan.use.method);
  const headers = Object.fromEntries([...plan.headers, ...(own ? [own] : []), ['Accept-Encoding', 'identity'], ...(bodyless ? [] : [['Content-Length', String(Buffer.byteLength(body ?? ''))]])] as Array<[string, string]>);
  const options: RequestOptions = { method: plan.use.method, hostname: plan.hostname, port: plan.port, path: plan.path, headers, signal, ...(connection.lookup ? { lookup: connection.lookup } : {}) };

  try {
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      // An agent of its own: the shared one can be set to a proxy from the environment, and that would be another host.
      const req: ClientRequest = plan.secure
        ? httpsRequest({ ...options, agent: new HttpsAgent(), rejectUnauthorized: true, ...(connection.ca ? { ca: connection.ca } : {}) })
        : httpRequest({ ...options, agent: new HttpAgent() });
      req.on('response', resolve);
      req.on('error', reject);
      req.on('close', () => reject(new NoAnswer('connection')));
      req.end(body);
    });
    return { outcome: 'answered', status: res.statusCode ?? 0, ...readHeaders(res, clean), body: await readBody(res, clean) };
  } catch (e) {
    if (e instanceof NoAnswer) throw e;
    const code = (e as { code?: unknown }).code;
    const known = typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(code) ? code : undefined;
    throw new NoAnswer(known && !known.startsWith('ERR_SSL') && /CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|CRL|HOSTNAME_MISMATCH/.test(known) ? 'certificate' : 'connection', known);
  }
}

/** The text, and how it looks when its UTF-8 is read as Latin-1, as many services do with letters outside ASCII. */
const misread = (text: string): string[] => [text, Buffer.from(text).toString('latin1'), new TextDecoder('windows-1252').decode(Buffer.from(text))];

/** Node reads a header as Latin-1. Most services mean UTF-8. */
function headerText(value: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'latin1'));
  } catch {
    return value;
  }
}

function readHeaders(res: IncomingMessage, clean: (text: string) => string): Pick<Answered, 'headers' | 'cookiesLeftOut'> {
  const headers: Array<[string, string]> = [];
  let cookiesLeftOut = false;
  for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
    const name = res.rawHeaders[i]!;
    if (/^set-cookie2?$/i.test(name)) cookiesLeftOut = true;
    else headers.push([clean(name), clean(headerText(res.rawHeaders[i + 1]!))]);
  }
  return { headers, cookiesLeftOut };
}

const TEXT = /^(?:text\/.*|application\/(?:.*\+)?(?:json|xml|yaml)|application\/(?:x-)?(?:ndjson|javascript|ecmascript|yaml|www-form-urlencoded|graphql|sql|toml))$/;

async function readBody(res: IncomingMessage, clean: (text: string) => string): Promise<Answered['body']> {
  const type = clean(res.headers['content-type'] ?? '');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > VAULT_FETCH_LIMITS.bytes) {
      res.destroy();
      // Not the first part of it: that could end inside the value.
      return { type, why: 'too-large' };
    }
    chunks.push(chunk);
  }
  const text = bytes ? textOf(Buffer.concat(chunks), res.headers) : '';
  return text === undefined ? { type, bytes, why: 'not-text' } : { text: clean(text) };
}

/** Undefined unless all of it is text: in what is not, nobody could look for the value. */
function textOf(bytes: Buffer, { 'content-type': type = '', 'content-encoding': encoding = 'identity' }: IncomingMessage['headers']): string | undefined {
  const mime = type.split(';')[0]!.trim().toLowerCase();
  if (encoding.trim().toLowerCase() !== 'identity' || (mime && !TEXT.test(mime))) return undefined;
  const charset = /;\s*charset\s*=\s*"?([^\s;"]+)/i.exec(type)?.[1] ?? 'utf-8';
  try {
    const text = new TextDecoder(charset, { fatal: true }).decode(bytes);
    return text.includes('\0') ? undefined : text;
  } catch {
    return undefined;
  }
}
