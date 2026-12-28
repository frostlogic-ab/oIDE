import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { AgentSummary, VaultRequest } from '@oide/protocol';
import { Button, Dialog, Icon } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../../lib/bridge';
import { useTouch } from '../../../lib/phone';
import { useKeymapScope, useShortcutLabel } from '../../../lib/useKeymap';
import { VisibleText } from '../../../lib/visibleText';
import { toast } from '../../../stores/ui';
import { openVaultDialog, useVault } from '../../../stores/vault';
import { dropVaultRequest, reloadVaultRequests, requestOf, startNeeds, useVaultRequests, waitsToStart } from '../../../stores/vaultRequests';
import { NEEDS_HTTPS, NEEDS_HTTPS_WHY } from '../../Vault/parts';
import { useCutOff } from '../../Wall/line/AnswerStrip';
import { askedUse, hostKeysText, lateText, placesOf, secretInText, startedByText, whatOideDoes, type VaultDecision } from '../model/vaultRequest';
import { ASK_ACTIONS, ASK_FRAME, ASK_TEXT, ASK_TITLE } from './askFrame';
import { useSidePanelsContext } from './SidePanels';
import { AlwaysAllowDialog, ConfirmTabDialog } from './VaultRequestDialogs';

interface Props {
  agent: AgentSummary;
  /** The answer went through and its button is gone. Not after a key from outside the card. */
  onAnswered(): void;
}

/**
 * What the agent wants from the Vault, with the answer on it (ADR 0068): in Focus alone, since the Wall shows only that
 * it asks. While the Vault is locked there is nothing to show yet but that.
 */
export function VaultCard({ agent, onAnswered }: Props) {
  const status = useVault((s) => s.status);
  const { data, error } = useVaultRequests();
  const found = requestOf(data, agent);

  if (status?.refused) return <Note title={NEEDS_HTTPS} text={NEEDS_HTTPS_WHY} />;
  if (status?.state === 'locked') return <Locked agent={agent} />;
  if (status?.state !== 'unlocked') return null;
  if (found) {
    const { request, more } = found;
    // A new request, or one that means something else now, starts afresh: what was about to be clicked was the old one.
    const meaning = [request.id, request.outside, ...(request.hostKeys ?? []).map((k) => k.fingerprint)].join(' ');
    return <RequestCard key={meaning} agent={agent} request={request} more={more} places={placesOf(request.use, data?.entries.find((e) => e.id === request.entry.id))} onAnswered={onAnswered} />;
  }
  if (!error) return null;
  return (
    <Note title="The vault request could not be read" text={error}>
      <Button size={32} variant="warn-outline" onClick={() => void reloadVaultRequests()}>
        Try again
      </Button>
    </Note>
  );
}

function Note({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div role="group" aria-label="Vault request" className={ASK_FRAME.warn}>
      <span className={`${ASK_TITLE} flex items-center gap-2`}>
        <Icon name="lock" size={15} className="text-warn shrink-0" />
        {title}
      </span>
      <p className={ASK_TEXT}>{text}</p>
      {children && <div className={ASK_ACTIONS}>{children}</div>}
    </div>
  );
}

function Locked({ agent }: { agent: AgentSummary }) {
  const { noAnswer, requestId } = agent.vaultWait ?? {};
  const startsThen = waitsToStart(agent);
  const then = requestId ? 'Unlock it to see the request and answer it.' : noAnswer ? 'Once you unlock it, oIDE tells the agent to ask again.' : 'Once you unlock it, you see what for, and answer.';
  return (
    <Note title="The vault is locked" text={startsThen ? `${startNeeds(agent, "this agent's")} in it. The agent starts once you unlock it.` : `This agent wants to use something from it. ${then}`}>
      <Button size={32} variant="warn" onClick={() => openVaultDialog('unlock')}>
        Unlock
      </Button>
    </Note>
  );
}

/** How long a new card takes no answer. A key pressed meanwhile starts it again: the person is typing. */
export const VAULT_SETTLE_MS = 700;

function useSettled(): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (settled) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setSettled(true), VAULT_SETTLE_MS);
    };
    wait();
    window.addEventListener('keydown', wait, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', wait, true);
    };
  }, [settled]);
  return settled;
}

function RequestCard({ agent, request, more, places, onAnswered }: Props & { request: VaultRequest; more: number; places: readonly string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const settled = useSettled();
  const [busy, setBusy] = useState(false);
  /** On a server, what waits for the passphrase; or the Always dialog. */
  const [dialog, setDialog] = useState<'once' | 'session' | 'always'>();
  const allowLabel = useShortcutLabel('permission.allow');
  const denyLabel = useShortcutLabel('permission.deny');
  const touch = useTouch();
  const allowKey = touch ? '' : allowLabel;
  const denyKey = touch ? '' : denyLabel;
  const panels = useSidePanelsContext();
  const { entry, use, outside, reason, hostKeys } = request;
  const { label, text, secretIn } = askedUse(use);
  const late = lateText(agent, request);

  const done = (moveFocus = true) => {
    setDialog(undefined);
    dropVaultRequest(request.id);
    if (moveFocus) onAnswered();
  };
  /** Answered elsewhere, or the agent is gone. */
  const gone = () => {
    setDialog(undefined);
    toast('This request is not open any more.', 'info');
    void reloadVaultRequests();
  };

  const answer = async (decision: VaultDecision, moveFocus?: boolean) => {
    if (!settled || busy) return;
    if (decision === 'always') return setDialog('always');
    setBusy(true);
    try {
      await oide.invoke('vault.answerRequest', { id: request.id, decision });
      return done(moveFocus);
    } catch (err) {
      const code = ipcErrorCode(err);
      if (code === 'needs_proof' && decision !== 'denied') setDialog(decision);
      else if (code === 'not_found') gone();
      else {
        toast(ipcErrorMessage(err), 'error');
        // The entry may have changed, and with it what can be answered.
        void reloadVaultRequests();
      }
    }
    setBusy(false);
  };
  const byKey = (e: { repeat?: boolean }, decision: 'once' | 'denied') => {
    // What is allowed is what was shown: no answer by key while the agent list or the Inspector lies over the card.
    if (!e.repeat && !panels?.covers()) void answer(decision, ref.current?.contains(document.activeElement));
  };
  useKeymapScope('focus-vault', { 'permission.allow': (e) => byKey(e, 'once'), 'permission.deny': (e) => byKey(e, 'denied') });

  const off = !settled || busy || undefined;
  return (
    <div ref={ref} role="group" aria-label="Vault request" className={ASK_FRAME.warn}>
      <span className={`${ASK_TITLE} flex items-center gap-2 min-w-0`}>
        <Icon name="key" size={15} className="text-warn shrink-0" />
        <span className="min-w-0 wrap-anywhere">
          Wants to use{' '}
          <span className="text-warn">
            <VisibleText text={entry.name} />
          </span>
        </span>
      </span>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px] leading-[1.45] [&_dt]:text-ink-3 [&_dd]:m-0 [&_dd]:min-w-0 [&_dd]:wrap-anywhere">
        <dt>Agent</dt>
        <dd>
          <VisibleText text={request.agent.name} />
          <span className="text-ink-3">
            , <VisibleText text={startedByText(request)} />
          </span>
        </dd>
        <dt>Project</dt>
        <dd>
          <VisibleText text={request.project.name} />
        </dd>
        <dt>{label}</dt>
        <dd>
          <Whole label={label} text={text} code />
        </dd>
        {secretIn && (
          <>
            <dt>Secret</dt>
            <dd>{secretInText(secretIn)}</dd>
          </>
        )}
        {hostKeys?.length ? (
          <>
            <dt>{hostKeys.length === 1 ? 'Server key' : 'Server keys'}</dt>
            <dd>
              {hostKeys.map((k) => (
                <div key={k.fingerprint}>
                  <span className="font-mono text-[12px]">{k.fingerprint}</span> <span className="text-ink-3">{k.type}</span>
                </div>
              ))}
              <span className="text-ink-3">{hostKeysText(hostKeys)}</span>
            </dd>
          </>
        ) : null}
      </dl>
      <div className="mt-0.5 flex flex-col gap-1 rounded-md border border-warn-line bg-card px-2.5 py-2">
        <span className="text-[11px] text-ink-3">Reason, in the agent’s own words</span>
        <Whole label="Reason" text={reason} />
      </div>
      {outside && (
        <p className={ASK_TEXT}>
          <span className="text-warn">Not one of this entry’s {'command' in use ? 'commands' : 'addresses'}</span>
          {places.length > 0 && ` (${places.join(', ')})`}.
        </p>
      )}
      <p className={ASK_TEXT}>{whatOideDoes(request)}</p>
      {late && <p className={ASK_TEXT}>{late}</p>}
      {more > 0 && <p className={ASK_TEXT}>{more === 1 ? 'One more request of this agent comes after this one.' : `${more} more requests of this agent come after this one.`}</p>}
      {/* On a phone Deny sits beside Allow once, and the two that last longer under them. */}
      <div className={`${ASK_ACTIONS} phone:grid phone:grid-cols-2 [&>[aria-disabled]]:opacity-60`}>
        <Button variant="warn" size={32} kbd={allowKey || undefined} aria-disabled={off} onClick={() => void answer('once')}>
          Allow once
        </Button>
        {!outside && (
          <>
            <Button variant="warn-outline" size={32} aria-disabled={off} className="phone:order-last" onClick={() => void answer('session')}>
              This session
            </Button>
            <Button variant="warn-outline" size={32} aria-disabled={off} className="phone:order-last" onClick={() => void answer('always')}>
              Always…
            </Button>
          </>
        )}
        <Button variant="warn-outline" size={32} kbd={denyKey || undefined} aria-disabled={off} onClick={() => void answer('denied')}>
          Deny
        </Button>
      </div>
      {dialog === 'always' && <AlwaysAllowDialog request={request} places={places} onClose={() => setDialog(undefined)} onDone={() => done()} onGone={gone} />}
      {(dialog === 'once' || dialog === 'session') && <ConfirmTabDialog request={request} decision={dialog} onClose={() => setDialog(undefined)} onDone={() => done()} onGone={gone} />}
    </div>
  );
}

/** A text of the agent's, all of it: it scrolls, and what is out of sight opens in full. */
function Whole({ label, text, code }: { label: string; text: string; code?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const cut = useCutOff(ref, text);
  const shown = code ? <VisibleText text={text} code /> : <>“<VisibleText text={text} />”</>;
  const look = `whitespace-pre-wrap wrap-anywhere ${code ? 'font-mono text-[12px] text-warn' : 'text-[12.5px] leading-[1.45] text-ink'}`;
  return (
    <div className="flex flex-col items-start gap-1">
      {/* A box that scrolls must be reachable by keyboard. */}
      <div ref={ref} id={id} {...(cut ? { tabIndex: 0, role: 'group', 'aria-label': label } : {})} className={`w-full overflow-y-auto ${code ? 'max-h-40 phone:max-h-[calc(var(--app-height)*0.2)]' : 'max-h-24'} ${look}`}>
        {shown}
      </div>
      {cut && (
        <Button size={28} aria-describedby={id} onClick={() => setOpen(true)}>
          Show all
        </Button>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} width={720} title={code ? label : 'Reason, in the agent’s own words'} footer={<Button size={32} onClick={() => setOpen(false)}>Close</Button>}>
        <div tabIndex={0} role="group" aria-label={`Whole ${label.toLowerCase()}`} className={look}>
          {shown}
        </div>
      </Dialog>
    </div>
  );
}
