/**
 * "Auto mode blocked <action>." above the composer, in Focus and in an artifact's Agent panel, while the agent's
 * summary has `autoBlocked` (agent-core sets it when a turn ends with an action Claude Code's Auto mode classifier
 * blocked and the agent never got done; wiki agent-supervisor › What Auto mode blocked).
 *
 * - Retry and ask me: `agents.setMode` to `default` (Manual, never Bypass), then one message asking the agent to try
 *   that exact action again. In Manual the CLI hands it to `mcp__oide__permission_prompt`, so the person decides at
 *   the usual permission prompt. The mode picker shows Manual, so the person can set Auto back.
 * - Dismiss: hides the banner for this block. The reducer clears `autoBlocked` on the person's next message or a
 *   mode change, so the next turn starts without it; a new block shows it again.
 */
import { useState } from 'react';
import type { AgentSummary, AutoBlocked } from '@oide/protocol';
import { Button, Icon } from '@oide/ui';
import { create } from 'zustand';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { trackAutoBlockAnswered } from '../../../lib/telemetry';
import { toast } from '../../../stores/ui';

/** Blocks dismissed this session (`agentId:toolUseId:at`), shared by Focus and the Agent panel. */
const useDismissed = create<{ keys: ReadonlySet<string>; dismiss(key: string): void }>((set) => ({
  keys: new Set(),
  dismiss: (key) => set((s) => ({ keys: new Set([...s.keys, key]) })),
}));

const blockKey = (agentId: string, b: AutoBlocked): string => `${agentId}:${b.last.toolUseId}:${b.last.at}`;

/** What the banner names: the permission prompt's summary of the call, else the tool. */
export function autoBlockedAction(b: AutoBlocked): string {
  return b.last.summary.trim() || b.last.tool;
}

/** The one message Retry and ask me sends, after switching the agent to Manual. */
export function autoBlockRetryMessage(b: AutoBlocked): string {
  const what = autoBlockedAction(b);
  const tool = b.last.tool && b.last.tool !== 'unknown' && b.last.tool !== what ? ` (${b.last.tool})` : '';
  return (
    `Auto mode blocked this action: ${what}${tool}. I switched you to Manual mode. ` +
    'Please try that exact action again, with the same tool and input, so I can allow or deny it at the permission prompt. Do not work around it another way.'
  );
}

export function AutoBlockedBanner({ agent, surface }: { agent: AgentSummary; surface: 'focus' | 'artifact_panel' }) {
  const blocked = agent.autoBlocked;
  const dismissed = useDismissed((s) => (blocked ? s.keys.has(blockKey(agent.id, blocked)) : false));
  const [busy, setBusy] = useState(false);
  if (!blocked || dismissed || agent.archived) return null;
  const action = autoBlockedAction(blocked);
  const more = blocked.count > 1 ? ` It blocked ${blocked.count - 1} more ${blocked.count === 2 ? 'action' : 'actions'} before that.` : '';

  const retry = async () => {
    if (busy) return;
    setBusy(true);
    try {
      // Manual, never Bypass: the retry goes to the permission prompt and the person decides.
      await oide.invoke('agents.setMode', { agentId: agent.id, mode: 'default' });
      await oide.invoke('agents.send', { agentId: agent.id, message: { kind: 'text', text: autoBlockRetryMessage(blocked) } });
      trackAutoBlockAnswered('retry', surface);
    } catch (err) {
      toast(ipcErrorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const dismiss = () => {
    useDismissed.getState().dismiss(blockKey(agent.id, blocked));
    trackAutoBlockAnswered('dismiss', surface);
  };

  return (
    <div role="note" aria-label="Auto mode blocked an action" className="flex flex-col gap-2 px-3.5 py-2.5 rounded-lg border border-warn-line bg-card text-[12.5px] leading-normal">
      <div className="flex items-start gap-2">
        <Icon name="warning" size={14} className="shrink-0 mt-[2px] text-warn" />
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-ink">
            Auto mode blocked <span className="font-mono text-[12px] text-ink-2 break-words">{action}</span>.
          </span>
          <span className="text-ink-3">
            Retry and ask me switches this agent to Manual and asks it to try again; you then allow or deny it.{more}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" size={28} onClick={dismiss} disabled={busy}>
          Dismiss
        </Button>
        <Button variant="warn" size={28} onClick={() => void retry()} loading={busy} title="Switches the agent to Manual (you can set Auto back in the mode picker) and asks it to retry">
          Retry and ask me
        </Button>
      </div>
    </div>
  );
}
