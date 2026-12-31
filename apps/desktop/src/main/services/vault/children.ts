import type { ChildProcess } from 'node:child_process';
import { killTree } from '@oide/agent-core';
import type { VaultRunOutput } from '@oide/mcp-server';
import type { VaultUseStopped } from '@oide/protocol';
import type { VaultAccessEnd } from './access.js';

/** `kept`: bytes of each stream, its end. `answer`: characters of that which the agent gets. `grace`: before SIGKILL. */
export const VAULT_RUN_LIMITS = { timeMs: 10 * 60_000, graceMs: 2000, pipesMs: 1000, kept: 1024 * 1024, answer: 30_000 } as const;

/** Whose process it is, and the access it runs with. */
export interface ChildOf {
  agent: string;
  entry: string;
  readonly access: string;
}

export interface ChildEnd {
  /** Missing when a signal ended it, or it never started. */
  code?: number;
  stopped?: VaultUseStopped;
  /** Why it did not start. */
  failed?: string;
  ms: number;
  stdout: VaultRunOutput;
  stderr: VaultRunOutput;
}

export interface FollowOptions {
  signal?: AbortSignal | undefined;
  /** Removes secrets from a stream. */
  clean?: (text: string, cut?: boolean) => string;
  /** The process itself has ended; its output may still come. */
  exited?: () => void;
  /** Once, in the same step as the end: at quit the Vault closes right after. */
  settled: (end: ChildEnd) => void;
}

/**
 * The processes that main runs for agents with an entry of the Vault (`run.ts`, `ssh-run.ts`). Each ends by itself, at the
 * time limit, or with what allowed it: a revoke, a lock, the archive. Started with `detached` except on Windows, so that
 * all it started ends with it.
 */
export class VaultChildren {
  private readonly running = new Set<{ of: ChildOf; stop: (why: VaultUseStopped) => void }>();

  constructor(private readonly timeMs: number = VAULT_RUN_LIMITS.timeMs) {}

  /** The access of each. */
  open(): string[] {
    return [...this.running].map((r) => r.of.access);
  }

  /** For `VaultAccess.onEnd`: how many it ended. */
  accessEnded({ entry, access }: VaultAccessEnd): number {
    return this.stop((r) => r.entry === entry && (access === undefined || r.access === access), access === undefined ? 'removed' : 'revoked');
  }

  stop(which: (r: ChildOf) => boolean, why: VaultUseStopped): number {
    const found = [...this.running].filter((r) => which(r.of));
    for (const r of found) r.stop(why);
    return found.length;
  }

  follow(of: ChildOf, child: ChildProcess, { signal, clean = (text) => text, exited, settled }: FollowOptions): void {
    const began = Date.now();
    const [out, err] = [new Tail(), new Tail()];
    // Without free file descriptors Node makes no streams at all, and says so with 'error' in the next tick.
    child.stdout?.on('data', (b: Buffer) => out.push(b));
    child.stderr?.on('data', (b: Buffer) => err.push(b));
    let stopped: VaultUseStopped | undefined;
    let failed: string | undefined;
    let hard: NodeJS.Timeout | undefined;
    let over = false;
    let done = false;

    /** The command itself has ended. What it left running still has the secret, so it ends too. */
    const ended = () => {
      if (over) return;
      over = true;
      clearTimeout(limit);
      clearTimeout(hard);
      endGroup(child, 'SIGKILL');
      exited?.();
    };
    const settle = () => {
      if (done) return;
      done = true;
      ended();
      this.running.delete(run);
      signal?.removeEventListener('abort', cancelled);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const code = child.exitCode !== null && child.exitCode >= 0 ? child.exitCode : undefined;
      settled({
        ...(code !== undefined ? { code } : {}),
        ...(stopped ? { stopped } : {}),
        ...(failed ? { failed } : {}),
        ms: Date.now() - began,
        stdout: out.read(clean),
        stderr: failed ? { text: failed, cut: false } : err.read(clean),
      });
    };
    const run = {
      of,
      stop: (why: VaultUseStopped) => {
        if (!over) stopped ??= why;
        // No time to wait for it: oIDE is going away.
        if (why === 'quit') return settle();
        if (over || hard) return;
        endGroup(child, 'SIGTERM');
        hard = setTimeout(() => {
          endGroup(child, 'SIGKILL');
          pipes();
        }, VAULT_RUN_LIMITS.graceMs);
      },
    };
    /** A process that got away can hold the output open. */
    const pipes = () => void setTimeout(settle, VAULT_RUN_LIMITS.pipesMs);
    const cancelled = () => run.stop('cancelled');
    const limit = setTimeout(() => run.stop('timed-out'), this.timeMs);

    this.running.add(run);
    signal?.addEventListener('abort', cancelled, { once: true });
    child.on('error', (e) => {
      if (child.pid !== undefined) return;
      failed = notStarted(e);
      settle();
    });
    child.on('exit', () => {
      ended();
      pipes();
    });
    child.on('close', settle);
    if (signal?.aborted) cancelled();
  }
}

export const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : 'unknown';
};

/** Never the error's own text: Node quotes the value it could not take. */
export const notStarted = (e: unknown): string => `The command could not be started (${codeOf(e)}).`;

/** The command and all it started. After the command itself has ended, Windows cannot find the rest any more. */
function endGroup(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') return killTree(child);
  try {
    process.kill(-child.pid, signal);
  } catch {
    /* nothing of it runs any more */
  }
}

/** Keeps the end of a stream: that is where a command says what went wrong. */
class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  private cut = false;

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size - this.chunks[0]!.length >= VAULT_RUN_LIMITS.kept) {
      this.size -= this.chunks.shift()!.length;
      this.cut = true;
    }
  }

  /** The secret goes before anything is cut to the answer's length, so no piece of it is left at an edge. */
  read(clean: (text: string, cut?: boolean) => string): VaultRunOutput {
    const text = clean(Buffer.concat(this.chunks).toString('utf8'), this.cut);
    this.chunks = [];
    return text.length > VAULT_RUN_LIMITS.answer ? { text: text.slice(-VAULT_RUN_LIMITS.answer), cut: true } : { text, cut: this.cut };
  }
}
