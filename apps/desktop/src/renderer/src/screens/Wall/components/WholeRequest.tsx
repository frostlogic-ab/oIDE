import { useEffect, useRef, useState, type RefObject } from 'react';
import type { AgentSummary, PermissionRequest } from '@oide/protocol';
import { Button, Dialog, cn } from '@oide/ui';
import { useTouch } from '../../../lib/phone';
import { useKeymapScope, useShortcutLabel } from '../../../lib/useKeymap';
import { useAgent } from '../../../stores/agents';
import { answerPermission } from '../actions';
import { allowedFromTile, permissionView, type PermissionView } from '../logic';
import { requestText } from '../line/asks';
import { useWall } from '../wallState';

/**
 * What an agent asks, for a view that offers to allow it: `target` is all of what is allowed. `permissionView` alone has
 * only a short summary of a tool without words of its own (an MCP tool).
 */
export function askedView(agent: Pick<AgentSummary, 'subagents'>, request: PermissionRequest): PermissionView {
  const view = permissionView(request, agent.subagents);
  return allowedFromTile(request) ? { ...view, target: requestText(request).target || view.target } : view;
}

/** "Wants to run:", or "Subagent deps wants to run:". */
export const askedBy = ({ subagent, verb }: PermissionView): string => (subagent ? `Subagent ${subagent} ${verb}` : verb[0]!.toUpperCase() + verb.slice(1));

/** All of a request's text in a box that scrolls. It takes the focus, so the arrow keys scroll it and a screen reader reads it. */
export function WholeText({ id, text, className, ref }: { id?: string; text: string; className?: string; ref?: RefObject<HTMLDivElement | null> }) {
  return (
    <div
      ref={ref}
      id={id}
      role="region"
      aria-label="All of what it asks for"
      tabIndex={0}
      // Selecting text or dragging the scrollbar must not open the agent, as a click on its tile does.
      onClick={(e) => e.stopPropagation()}
      className={cn('overflow-y-auto font-mono text-[12px] text-warn whitespace-pre-wrap [overflow-wrap:anywhere] rounded-sm outline-none focus-visible:ring-2 ring-accent', className)}
    >
      {text}
    </div>
  );
}

export const wholeTextId = (requestId: string): string => `whole-request-${requestId}`;

/** Show all of a request on its tile, and go on in that text with the keyboard. */
export function openOnTile(agentId: string, requestId: string): void {
  useWall.getState().setSeen(agentId, { requestId, how: 'opened' });
  requestAnimationFrame(() => document.getElementById(wholeTextId(requestId))?.focus());
}

/**
 * The Line's answer to Y while the focused row's tooltip does not show all of the request: the whole text, with Allow once
 * and Deny. It is for that one request, and goes away with it.
 */
export function WholeRequestDialog() {
  const reading = useWall((s) => s.reading);
  const agent = useAgent(reading?.agentId);
  const request = agent?.status === 'needs-permission' && agent.pendingPermission?.requestId === reading?.requestId ? agent.pendingPermission : undefined;
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const touch = useTouch();
  const allowLabel = useShortcutLabel('permission.allow');
  const denyLabel = useShortcutLabel('permission.deny');
  const allowKey = touch ? '' : allowLabel;
  const denyKey = touch ? '' : denyLabel;
  const close = () => useWall.getState().read(null);
  // Not open again when the person comes back to Agents.
  useEffect(() => close, []);

  const answer = async (choice: 'allow' | 'deny') => {
    if (!agent || !request || busy) return;
    setBusy(true);
    const ok = await answerPermission(agent.id, request, choice);
    setBusy(false);
    if (ok && useWall.getState().reading?.requestId === request.requestId) close();
  };
  useKeymapScope(
    'whole-request',
    {
      // Held down since the press that opened this: not an answer to what it shows.
      'permission.allow': (e) => void (e.repeat || answer('allow')),
      'permission.deny': (e) => void (e.repeat || answer('deny')),
    },
    { modal: true, enabled: !!request },
  );
  if (!agent || !request) return null;
  const view = askedView(agent, request);
  return (
    <Dialog
      open
      onClose={close}
      width={560}
      showClose
      initialFocus={box}
      title={agent.title}
      description={askedBy(view)}
      footer={
        <>
          <Button size={32} variant="warn-outline" disabled={busy} kbd={denyKey || undefined} onClick={() => void answer('deny')}>
            Deny
          </Button>
          <Button size={32} variant="warn" disabled={busy} kbd={allowKey || undefined} onClick={() => void answer('allow')}>
            Allow once
          </Button>
        </>
      }
    >
      <WholeText ref={box} text={view.target} className="max-h-[50vh] px-2.5 py-2 bg-chrome" />
      {view.note && <p className="m-0 text-[12.5px] text-ink-3 break-words">{view.note}</p>}
    </Dialog>
  );
}
