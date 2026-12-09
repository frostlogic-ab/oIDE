/**
 * New artifact › Import from a Figma link (ADR 0047): is there a Figma MCP server in the user's
 * Claude Code CLI? Checked before Retrieve starts an agent, so a missing connector is reported in
 * the dialog instead of after an agent run fails. The CLI answers with its own `claude mcp list`
 * (agent env allow-list, no model call); oIDE reads no config or credential file. The answer is kept
 * two minutes per folder (`mcp list` checks every server's health, which takes seconds); a check for
 * the same folder while one runs shares it.
 */
import { figmaConnectorFrom, listMcpServers, type ListedMcpServer } from '@oide/agent-core';
import type { FigmaConnectorStatus } from '@oide/protocol';

export const FIGMA_CHECK_TTL_MS = 2 * 60_000;

export interface FigmaConnectorDeps {
  /** The `claude` binary found by CLI detection, or undefined when there is none. */
  cliPath: () => Promise<string | undefined>;
  list?: (cliPath: string, opts: { cwd?: string }) => Promise<ListedMcpServer[] | null>;
  now?: () => number;
}

export class FigmaConnectorChecker {
  private readonly cache = new Map<string, { at: number; status: FigmaConnectorStatus }>();
  private readonly running = new Map<string, Promise<FigmaConnectorStatus>>();

  constructor(private readonly deps: FigmaConnectorDeps) {}

  check(cwd: string, refresh = false): Promise<FigmaConnectorStatus> {
    const now = (this.deps.now ?? Date.now)();
    const hit = this.cache.get(cwd);
    if (!refresh && hit && now - hit.at < FIGMA_CHECK_TTL_MS) return Promise.resolve(hit.status);
    const inFlight = this.running.get(cwd);
    if (inFlight) return inFlight;
    const p = this.run(cwd).finally(() => this.running.delete(cwd));
    this.running.set(cwd, p);
    return p;
  }

  private async run(cwd: string): Promise<FigmaConnectorStatus> {
    const path = await this.deps.cliPath().catch(() => undefined);
    if (!path) return { state: 'unknown' };
    const servers = await (this.deps.list ?? listMcpServers)(path, { cwd }).catch(() => null);
    if (!servers) return { state: 'unknown' };
    const status = figmaConnectorFrom(servers);
    // A connected answer and a missing one are kept; "unknown" and a failing server are asked again next time.
    if (status.state !== 'unknown' && status.state !== 'failed')
      this.cache.set(cwd, { at: (this.deps.now ?? Date.now)(), status });
    return status;
  }
}
