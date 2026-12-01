/**
 * A newline-delimited JSON-RPC 2.0 peer, as the Agent Client Protocol speaks it over stdio (ADR 0030).
 * Both sides send requests: the client sends `session/prompt`, the agent sends
 * `session/request_permission`. Lines that are not JSON-RPC are logged and ignored, never thrown.
 */

export type JsonRpcId = number | string;

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export class JsonRpcRequestError extends Error {
  override name = 'JsonRpcRequestError';
  constructor(
    readonly method: string,
    readonly error: JsonRpcError,
  ) {
    super(error.message || `${method} failed (${error.code})`);
  }
  get code(): number {
    return this.error.code;
  }
}

export class JsonRpcClosedError extends Error {
  override name = 'JsonRpcClosedError';
}

export class JsonRpcTimeoutError extends Error {
  override name = 'JsonRpcTimeoutError';
}

export interface IncomingRequest {
  id: JsonRpcId;
  method: string;
  params: unknown;
}

export interface JsonRpcPeerOptions {
  /** Writes one line (without the line end). Returns false when the stream is closed. */
  write: (line: string) => boolean;
  /** A request from the other side. Resolve with the result or throw a JsonRpcRequestError. */
  onRequest: (req: IncomingRequest) => Promise<unknown>;
  onNotification: (method: string, params: unknown) => void;
  log?: (message: string, detail?: unknown) => void;
}

/** How a request ended, as the response line was read. */
export type JsonRpcSettled = { ok: true; value: unknown } | { ok: false; error: JsonRpcRequestError };

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  settled?: (r: JsonRpcSettled) => void;
  timer?: NodeJS.Timeout;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, Pending>();
  private closed = false;

  constructor(private readonly opts: JsonRpcPeerOptions) {}

  /**
   * Send a request and wait for its response. `timeoutMs` 0 or unset waits as long as the peer lives.
   * `settled` runs synchronously while the response line is handled, before any line after it (the
   * promise settles a microtask later, after the rest of that chunk of output).
   */
  request<T = unknown>(method: string, params: unknown, timeoutMs?: number, settled?: (r: JsonRpcSettled) => void): Promise<T> {
    if (this.closed) return Promise.reject(new JsonRpcClosedError(`${method}: the agent process is not running`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const p: Pending = { method, resolve: resolve as (v: unknown) => void, reject, ...(settled ? { settled } : {}) };
      if (timeoutMs) {
        p.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new JsonRpcTimeoutError(`${method} timed out`));
        }, timeoutMs);
      }
      this.pending.set(id, p);
      if (!this.opts.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }))) {
        if (p.timer) clearTimeout(p.timer);
        this.pending.delete(id);
        reject(new JsonRpcClosedError(`${method}: the agent process is not running`));
      }
    });
  }

  notify(method: string, params: unknown): boolean {
    if (this.closed) return false;
    return this.opts.write(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  /** One line from the other side. Returns false for a line that is not JSON-RPC. */
  handleLine(line: string): boolean {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      this.opts.log?.('acp: ignoring a line that is not JSON');
      return false;
    }
    if (!isObj(msg)) return false;
    const { id, method } = msg;
    const hasId = typeof id === 'number' || typeof id === 'string';
    if (typeof method === 'string') {
      if (hasId) void this.answer({ id, method, params: msg.params });
      else {
        try {
          this.opts.onNotification(method, msg.params);
        } catch (err) {
          this.opts.log?.(`acp: notification handler for ${method} threw`, err);
        }
      }
      return true;
    }
    if (hasId && ('result' in msg || 'error' in msg)) {
      const p = this.pending.get(id);
      if (!p) return true;
      this.pending.delete(id);
      if (p.timer) clearTimeout(p.timer);
      const call = (r: JsonRpcSettled) => {
        try {
          p.settled?.(r);
        } catch (err) {
          this.opts.log?.(`acp: response handler for ${p.method} threw`, err);
        }
      };
      if ('error' in msg && msg.error !== undefined && msg.error !== null) {
        const e = isObj(msg.error) ? msg.error : {};
        const error = new JsonRpcRequestError(p.method, { code: typeof e.code === 'number' ? e.code : -32603, message: typeof e.message === 'string' ? e.message : 'Unknown error', ...('data' in e ? { data: e.data } : {}) });
        call({ ok: false, error });
        p.reject(error);
      } else {
        call({ ok: true, value: msg.result });
        p.resolve(msg.result);
      }
      return true;
    }
    this.opts.log?.('acp: ignoring a JSON line that is neither a request, a notification nor a response');
    return false;
  }

  private async answer(req: IncomingRequest): Promise<void> {
    try {
      const result = await this.opts.onRequest(req);
      this.opts.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: result ?? null }));
    } catch (err) {
      const error: JsonRpcError = err instanceof JsonRpcRequestError ? err.error : { code: -32603, message: (err as Error)?.message ?? 'Internal error' };
      this.opts.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, error }));
    }
  }

  /** The stream ended: every waiting request fails. */
  close(reason = 'The agent process exited'): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new JsonRpcClosedError(`${p.method}: ${reason}`));
      this.pending.delete(id);
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }
}
