import type { AgentEvent } from '@oide/protocol';
import { SUBAGENT_TOOLS } from './subagents.js';

/** Tool-use ids kept per agent (the oldest go first); a call is checked within seconds of its tool_use line. */
const MAX_IDS = 4000;

interface Origins {
  /** tool_use id → the subagent's Agent tool_use id, or null for the lead's own call. */
  byId: Map<string, string | null>;
  /** The lead's Agent calls that have no tool_result yet (a subagent in the foreground). */
  open: Set<string>;
  waiters: Map<string, Array<() => void>>;
}

/** Who made a tool call: the lead, one of its subagents, or `unknown` when that cannot be told. */
export type ToolUseOrigin = 'lead' | 'subagent' | 'unknown';

/**
 * Which agent of a session made a tool call: the lead or one of its subagents (cli-integration.md ›
 * A planner's subagents). An MCP tool call carries its tool_use id in `_meta["claudecode/toolUseId"]`; the
 * tool_use line of that id on stdout carries `parent_tool_use_id` when a subagent made it. Fed every agent
 * event; main asks it before it lets a planner's subagent change the board.
 */
export class ToolUseOrigins {
  private agents = new Map<string, Origins>();

  observe(e: AgentEvent): void {
    if (e.type === 'exit') return this.forget(e.agentId);
    if (e.type !== 'tool-use' && e.type !== 'tool-result') return;
    let o = this.agents.get(e.agentId);
    if (!o) {
      o = { byId: new Map(), open: new Set(), waiters: new Map() };
      this.agents.set(e.agentId, o);
    }
    if (e.type === 'tool-result') {
      if (!e.parentToolUseId) o.open.delete(e.toolUseId);
      return;
    }
    o.byId.set(e.toolUseId, e.parentToolUseId ?? null);
    if (o.byId.size > MAX_IDS) o.byId.delete(o.byId.keys().next().value!);
    if (!e.parentToolUseId && SUBAGENT_TOOLS.has(e.name)) o.open.add(e.toolUseId);
    const wake = o.waiters.get(e.toolUseId);
    if (wake) {
      o.waiters.delete(e.toolUseId);
      for (const w of wake) w();
    }
  }

  forget(agentId: string): void {
    const o = this.agents.get(agentId);
    this.agents.delete(agentId);
    for (const ws of o?.waiters.values() ?? []) for (const w of ws) w();
  }

  /**
   * Whether the call was made by a subagent (or cannot be told apart from one). With a tool_use id: the
   * subagent that made it, waiting up to `waitMs` for its tool_use line (the MCP call and stdout race);
   * an id that never shows up counts as a subagent's. Without one (a CLI that sends no `_meta`): true while
   * the lead has a subagent in the foreground.
   */
  async fromSubagent(agentId: string, toolUseId: string | undefined, waitMs = 3000): Promise<boolean> {
    if (!toolUseId) return (this.agents.get(agentId)?.open.size ?? 0) > 0;
    return (await this.originOf(agentId, toolUseId, waitMs)) !== 'lead';
  }

  /**
   * Who made the call, with `unknown` kept apart: no tool_use id, or one whose tool_use line did not come within
   * `waitMs`. For a rule that lets only one of the two through (a research agent's `web_capture` and Vault calls).
   */
  async originOf(agentId: string, toolUseId: string | undefined, waitMs = 3000): Promise<ToolUseOrigin> {
    if (!toolUseId) return 'unknown';
    const known = () => this.agents.get(agentId)?.byId.get(toolUseId);
    if (known() === undefined && waitMs > 0) {
      let o = this.agents.get(agentId);
      if (!o) {
        o = { byId: new Map(), open: new Set(), waiters: new Map() };
        this.agents.set(agentId, o);
      }
      const waiters = o.waiters;
      await new Promise<void>((done) => {
        const finish = (): void => {
          clearTimeout(timer);
          const rest = (waiters.get(toolUseId) ?? []).filter((w) => w !== finish);
          if (rest.length) waiters.set(toolUseId, rest);
          else waiters.delete(toolUseId);
          done();
        };
        const timer = setTimeout(finish, waitMs);
        waiters.set(toolUseId, [...(waiters.get(toolUseId) ?? []), finish]);
      });
    }
    const parent = known();
    return parent === undefined ? 'unknown' : parent === null ? 'lead' : 'subagent';
  }
}
