/**
 * The orchestrator's panel (ADR 0059, wiki orchestrator.md › The top bar button): opened by its top bar button, under
 * the button or pinned as a right sidebar over every screen. On a phone it is a sheet between the top bar and the bottom bar
 * (wiki orchestrator.md › On a phone), the same mounted element, and there is no pin.
 *
 * - The active plan's stepper above the transcript (`PlanStepper`).
 * - The transcript: the person's lines, its replies, and each oIDE action as one short line linking to what it touched
 *   (routed as `ui_open` routes, `openUiRequest`); one that failed says why under it and links to where to fix it. The person's words main holds while a turn runs (`status.waiting`)
 *   follow as their lines marked "waiting: read when the current step ends", until they went out.
 * - One continuous thread over every orchestrator agent (`thread.ts`): scrolling up loads older lines and keeps the
 *   place, small separators name the days, and nothing marks a new session.
 * - Its own permission prompt or question, while one waits: answered here only (it has no tile), with no Always (it
 *   belongs to no project) and no Allow / Deny keys (beside the Wall they answer the focused tile).
 * - After it stopped: why, and Start again (`OrchestratorStopNotice`), above the text box.
 * - A text box (on touch Enter adds a line and Send sends): the first message starts it when it is off (main's `orchestrator.send`) and turns its switch in Settings
 *   on; one line says so once (`TurnedOnLine`). Beside it the microphone button, where voice is available (`MicButton`).
 * - Stop interrupts the running turn, as does Esc twice. Messages that still waited come back to the text box (the store's `takeBack`).
 * - Show me / In the background: drive or background for the next request only.
 * - "Bypass on" in the header while Settings › Orchestrator › Bypass all permissions is on (ADR 0063); it opens that setting.
 * - While notifications are paused (and voice is available): one line that its voice is paused and until when. Text only; the status bar bell resumes.
 * - Voice setup: once it is on with local voice and a model missing, the one offer to download both (`VoiceSetupLine`).
 */
import { Fragment, memo, useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Button, Icon, IconButton, SegmentedControl, Spinner, cn, isPhone, isTouch } from '@oide/ui';
import { actionVerbText, ESC_TWICE_MS, type OrchestratorPresentation, type OrchestratorState, type UiOpenRequest } from '@oide/protocol';
import { formatDay, formatResetTime } from '../../lib/format';
import { enterSends } from '../../lib/enterKey';
import { usePhone, useTouch, useWritingLow } from '../../lib/phone';
import { onResize } from '../../lib/roomAbove';
import { useSheet } from '../../lib/useSheet';
import { useKeyboardOpen } from '../../lib/viewport';
import { useSnoozedUntil } from '../../lib/snooze';
import { useVoiceOutAvailable, voiceOut } from '../../lib/voice/voiceOut';
import { conversationArtifact, useAgents } from '../../stores/agents';
import { orchestratorAgentId, orchestratorBusy, useOrchestrator } from '../../stores/orchestrator';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { openUiRequest } from '../../lib/uiOpen';
import { trackOrchestratorPanel } from '../../lib/telemetry';
import { useOrchestratorThread } from './thread';
import type { TranscriptLine } from './transcript';
import { MicButton } from './MicButton';
import { OrchestratorStopNotice } from './OrchestratorStopNotice';
import { PlanStepper } from './PlanStepper';
import { TurnedOnLine } from './TurnedOnLine';
import { VoiceSetupHost } from './VoiceSetupLine';
import { PermissionPrompt } from '../../screens/Focus/components/PermissionPrompt';
import { useNow } from '../../screens/Wall/actions';
import { useRealtimeVoice } from '../../lib/voice/realtimeVoice';

/** Pixels from the top of the transcript at which older lines load, and from its end that still count as the end. */
const NEAR_TOP = 240;
const NEAR_END = 40;

const STATE_LABEL: Record<OrchestratorState, string> = {
  off: 'Off',
  starting: 'Starting',
  idle: 'Ready',
  working: 'Working',
  paused: 'Paused',
  'needs-you': 'Waits for you',
  error: 'Stopped after an error',
};

const EMPTY: never[] = [];

/** The mark under the person's line that waits for the running turn (main holds it, `OrchestratorStatus.waiting`). */
export const WAITING_MARK = 'waiting: read when the current step ends';

/** While a native dialog of a command it ran waits: the dialog may be behind another window. */
export const DIALOG_WAITS = 'Waiting for your answer in the dialog';

/** Open what an action line names. An agent of an artifact opens in its artifact's Agent panel, as `ui_open` does. */
function openLine(open: UiOpenRequest, failed: boolean): void {
  trackOrchestratorPanel(failed ? 'fix-link' : 'link');
  // A phone's panel would cover it.
  if (isPhone()) useOrchestrator.getState().closePanel();
  if (open.to === 'agent' && !open.artifactId) {
    const artifactId = conversationArtifact(useAgents.getState().byId[open.agentId]);
    openUiRequest(artifactId ? { ...open, artifactId } : open);
    return;
  }
  openUiRequest(open);
}

export function OrchestratorPanel({ variant }: { variant: 'popover' | 'sidebar' }) {
  const status = useOrchestrator((s) => s.status);
  const next = useOrchestrator((s) => s.nextPresentation);
  const agentId = useAgents((s) => orchestratorAgentId(status, s.byId, s.order));
  const { lines, loading, more, failed, older } = useOrchestratorThread();
  const pending = useAgents((s) => (agentId ? s.byId[agentId]?.pendingPermission : undefined));
  const bypass = useSettings((s) => s.settings?.orchestrator.bypassApprovals ?? false);
  const pausedUntil = useSnoozedUntil();
  const phone = usePhone();
  const writingLow = useWritingLow();
  const touch = useTouch();
  const keyboard = useKeyboardOpen();
  const sheet = phone && variant === 'popover';
  const speaks = useVoiceOutAvailable();
  const today = dayStart(useNow());
  const busy = orchestratorBusy(status);
  const waiting = status?.waiting ?? EMPTY;
  const state = status?.state ?? 'off';
  const dialog = status?.dialog === true;
  const stateLabel = dialog ? STATE_LABEL['needs-you'] : state === 'error' && status?.stopKind === 'plan-limit' ? 'Plan limit reached' : STATE_LABEL[state];
  const presentation: OrchestratorPresentation = next ?? status?.presentation ?? 'drive';

  const draft = useOrchestrator((s) => s.draft);
  const sending = useOrchestrator((s) => s.sendingDraft);
  const lastEsc = useRef(0);
  const listRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const onSheetKeyDown = useSheet(panelRef, sheet, () => useOrchestrator.getState().closePanel());

  // A kept draft shows from its start, with the cursor at its end. Focus scrolls to the cursor, so the scroll comes last.
  // On touch the box gets no focus: the on-screen keyboard would cover the chat at once.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.setSelectionRange(el.value.length, el.value.length);
    if (variant === 'popover') (isTouch() ? panelRef.current : el)?.focus({ preventScroll: true });
    el.scrollTop = 0;
  }, [variant]);

  // Follow the newest line while the person is at the end, and take them there when they said something. Otherwise keep
  // their place: what was the first line stays where it was on the screen when older ones land above it.
  const atEnd = useRef(true);
  const said = useRef<{ key?: string; waiting: number }>({ waiting: 0 });
  const first = useRef<{ line: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const last = lines.at(-1);
    const spoke = (last?.kind === 'person' && last.key !== said.current.key) || waiting.length > said.current.waiting;
    said.current = { key: last?.key, waiting: waiting.length };
    if (atEnd.current || spoke) {
      el.scrollTop = el.scrollHeight;
      atEnd.current = true;
    } else if (first.current?.line.isConnected) {
      const moved = first.current.line.offsetTop - first.current.top;
      if (moved) el.scrollTop += moved;
    }
    const line = el.querySelector<HTMLElement>('[data-line]');
    first.current = line && { line, top: line.offsetTop };
    // Too few lines to scroll up through (a tall sidebar): there would be no way to the older ones.
    if (more && !loading && !failed && el.clientHeight > 0 && el.scrollHeight - el.clientHeight <= NEAR_TOP) void older();
  });

  // A lower window (the on-screen keyboard) keeps the last lines in view for someone who reads there. On a phone the lines at
  // the bottom of the window (BottomLines.tsx) stand above what is under the transcript.
  const asking = !!(agentId && pending);
  useLayoutEffect(() => {
    const el = listRef.current;
    const panel = panelRef.current;
    if (!el || !panel) return;
    const root = document.documentElement.style;
    const stop = onResize([el, panel, footRef.current], () => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
      if (sheet) root.setProperty('--panel-lift', `${Math.round(panel.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom)}px`);
    });
    return () => {
      stop();
      if (sheet) root.removeProperty('--panel-lift');
    };
  }, [sheet, asking]);

  const trackedOlder = useRef(false);
  const loadOlder = () => {
    const el = listRef.current;
    if (!el || el.scrollTop > NEAR_TOP || !more || loading || failed) return;
    if (!trackedOlder.current) trackOrchestratorPanel('older');
    trackedOlder.current = true;
    void older();
  };
  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END;
    if (!atEnd.current) loadOlder();
  };

  const send = () => void useOrchestrator.getState().sendDraft();

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape') return;
    const now = Date.now();
    // Esc twice within a second stops its speech and its turn (voice out, ADR 0061), and the cloud realtime voice
    // while it is connected (wiki realtime-voice.md).
    if (busy || useOrchestrator.getState().voice === 'speaking' || useRealtimeVoice.getState().active) {
      e.preventDefault();
      e.stopPropagation();
      if (now - lastEsc.current <= ESC_TWICE_MS) {
        lastEsc.current = 0;
        voiceOut?.silence();
        void useOrchestrator.getState().stop('esc');
      } else lastEsc.current = now;
      return;
    }
    if (variant === 'popover') {
      e.stopPropagation();
      useOrchestrator.getState().closePanel();
    }
  };

  return (
    <section
      ref={panelRef}
      tabIndex={sheet || touch ? -1 : undefined}
      aria-modal={sheet || undefined}
      role={variant === 'popover' ? 'dialog' : 'complementary'}
      aria-label="Orchestrator"
      data-orchestrator-ui=""
      onKeyDown={(e) => {
        onKeyDown(e);
        if (!e.isPropagationStopped()) onSheetKeyDown(e);
      }}
      className={cn(
        'flex flex-col min-h-0 bg-panel text-ink outline-none',
        variant === 'popover'
          ? 'absolute right-0 top-[calc(100%+8px)] z-50 w-[400px] h-[min(560px,calc(var(--app-height)-110px))] rounded-[10px] border border-line-3 shadow-dialog phone:fixed phone:inset-x-0 phone:top-[calc(var(--app-top)+var(--spacing-header))] phone:z-[44] phone:w-auto phone:h-[calc(var(--app-height)-var(--spacing-header)-var(--frame-bottom,0px))] phone:rounded-none phone:border-0 phone:shadow-none'
          : 'w-[380px] shrink-0 border-l border-line',
      )}
    >
      <header className={cn('h-11 shrink-0 flex items-center gap-2 px-3 border-b border-line phone:pl-4 phone:pr-1', writingLow && 'hidden')}>
        <Icon name="orchestrator" className="text-accent phone:hidden" />
        <h2 className="text-[13px] font-semibold">Orchestrator</h2>
        <span className="flex-1 min-w-0 text-[12px] text-ink-3 truncate" title={stateLabel} aria-live="polite">
          {stateLabel}
        </span>
        {bypass && (
          <button
            type="button"
            aria-label="Bypass on: open its setting"
            title="Bypass all permissions is on: it acts without asking. Open the setting."
            onClick={() => {
              // The popover would cover the setting it opens; a pinned panel stays.
              if (variant === 'popover') useOrchestrator.getState().closePanel();
              navigate('settings', { section: 'orchestrator', anchor: 'orchestrator-approvals' });
            }}
            className="shrink-0 h-[22px] px-1.5 rounded-sm border border-warn-line bg-warn-bg text-warn text-[11px] font-medium whitespace-nowrap hover:border-warn touch:relative touch:after:absolute touch:after:-inset-y-3 touch:after:-inset-x-1"
          >
            Bypass on
          </button>
        )}
        {!phone && (
          <IconButton
            icon="pin"
            aria-label={variant === 'sidebar' ? 'Unpin the orchestrator sidebar' : 'Pin as a sidebar'}
            aria-pressed={variant === 'sidebar'}
            title={variant === 'sidebar' ? 'Unpin' : 'Pin as a sidebar'}
            className={variant === 'sidebar' ? 'text-accent' : undefined}
            onClick={() => useOrchestrator.getState().setPinned(variant !== 'sidebar')}
          />
        )}
        <IconButton icon="close" aria-label="Close the orchestrator panel" title="Close" className="phone:min-w-11 phone:min-h-11" onClick={() => useOrchestrator.getState().closePanel()} />
      </header>

      <PlanStepper />

      {/* No scroll anchoring of the browser's own: the effect above keeps the place. */}
      <ol
        ref={listRef}
        aria-label="Orchestrator transcript"
        onScroll={onScroll}
        className={cn('relative flex-1 min-h-0 overflow-y-auto [overflow-anchor:none] px-3 py-3 flex flex-col gap-2.5', !asking && !writingLow && 'phone:min-h-[72px]')}
      >
        {failed ? (
          <li className="flex items-center justify-center gap-1.5 text-[12px] text-ink-3">
            Could not load earlier messages.
            <button type="button" onClick={() => void older()} className="text-link hover:underline">
              Try again
            </button>
          </li>
        ) : (
          loading && (
            <li className="flex items-center justify-center gap-2 text-[12px] text-ink-3">
              <Spinner size={12} label="" aria-hidden /> Loading earlier messages…
            </li>
          )
        )}
        {lines.length === 0 && waiting.length === 0 && !loading && !failed ? (
          <li className="m-auto max-w-[300px] text-center text-[12.5px] text-ink-3 leading-normal">
            {state === 'off'
              ? 'Ask for something, such as "Create a design for this brief". Your first message starts the orchestrator.'
              : 'Ask for something, such as "Create a design for this brief".'}
          </li>
        ) : (
          <Lines lines={lines} today={today} />
        )}
        {waiting.map((text, i) => (
          <li key={`waiting-${i}`} data-waiting="" className="self-end max-w-[85%] flex flex-col items-end gap-1">
            <span className="rounded-[10px] rounded-br-sm border border-dashed border-line-3 px-3 py-2 text-[13px] text-ink-2 whitespace-pre-wrap break-words">
              <span className="sr-only">You: </span>
              {text}
            </span>
            <span className="text-[11px] text-ink-3">{WAITING_MARK}</span>
          </li>
        ))}
        {/* Also after Stop: the dialog stays open until the person answers it. */}
        {dialog ? (
          <li className="flex items-center gap-2 text-[12px] text-warn">
            <Spinner size={12} label="" aria-hidden /> {DIALOG_WAITS}
          </li>
        ) : busy && (
          <li className="flex items-center gap-2 text-[12px] text-ink-3">
            <Spinner size={12} label="" aria-hidden /> {state === 'starting' ? 'Starting…' : state === 'needs-you' ? 'Waiting for your answer…' : 'Working…'}
          </li>
        )}
      </ol>

      {agentId && pending && (
        // A container, so the prompt stacks its buttons under the text at this width; a long one scrolls in place.
        <div className={cn('@container min-h-[120px] phone:min-h-[96px] max-h-[55%] overflow-y-auto border-t border-line p-3', writingLow && 'min-h-0!')}>
          <PermissionPrompt agentId={agentId} request={pending} projectName="" shortcuts={false} always={false} />
        </div>
      )}

      {/* One box, but on a phone two: the lines above the message row scroll in a window too low for all of them (the keyboard), and the row is always in view. */}
      <div className="shrink-0 border-t border-line p-3 flex flex-col gap-2 phone:contents">
        <div className="contents phone:flex phone:flex-col phone:gap-2 phone:min-h-0 phone:overflow-y-auto phone:border-t phone:border-line phone:px-3 phone:py-2 phone:empty:hidden">
          {state !== 'error' && <TurnedOnLine popover={variant === 'popover'} />}
          {/* Its switch on (by the person or their first message): the one voice setup offer (not while a prompt waits, the message that it stopped shows or the on-screen keyboard is open: they need the room), its progress and "Voice is ready". */}
          <VoiceSetupHost offer={state !== 'off' && state !== 'error' && !pending && !keyboard} />
          {state === 'error' && status && (
            <OrchestratorStopNotice
              status={status}
              onStarted={() => {
                if (!isTouch()) inputRef.current?.focus();
              }}
              onSettings={() => {
                // The popover would cover the settings it opens; a pinned panel stays.
                if (variant === 'popover') useOrchestrator.getState().closePanel();
              }}
            />
          )}
          {pausedUntil && speaks && <p className="text-[11.5px] text-ink-3 text-balance">Voice paused until {formatResetTime(pausedUntil)}. {phone ? 'Resume in More › Status.' : 'Resume from the bell in the status bar.'}</p>}
        </div>
        <div ref={footRef} className="contents phone:flex phone:flex-col phone:gap-2 phone:shrink-0 phone:border-t phone:border-line phone:p-3 turned:flex-row turned:items-end turned:p-2">
          <div className="flex items-center gap-2 turned:shrink-0">
            <SegmentedControl
              label="Next request"
              variant="inset"
              options={[
                { value: 'drive', label: 'Show me' },
                { value: 'background', label: 'In the background' },
              ]}
              value={presentation}
              onChange={(p) => useOrchestrator.getState().setNextPresentation(p === status?.presentation ? null : p)}
            />
            <span className="flex-1" />
            {busy && (
              <Button size={28} variant="danger" onClick={() => void useOrchestrator.getState().stop()} className="shrink-0" title={`Stop the orchestrator's turn${touch ? '' : ' (Esc twice)'}. Messages still waiting come back to the text box.`}>
                <Icon name="stop" size={14} /> Stop
              </Button>
            )}
          </div>
          <div className="flex items-end gap-2 turned:flex-1 turned:min-w-0">
            <textarea
              ref={inputRef}
              value={draft}
              rows={2}
              aria-label="Message the orchestrator"
              placeholder={state === 'off' ? 'Type to start the orchestrator…' : state === 'error' ? 'Type to start it again with a message…' : 'Ask the orchestrator…'}
              onChange={(e) => useOrchestrator.getState().setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (enterSends(e) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              className="flex-1 min-w-0 resize-none rounded-md bg-card border border-line-2 px-2.5 py-2 text-[13px] text-ink placeholder:text-ink-4 focus:border-accent outline-none"
            />
            <MicButton />
            <IconButton icon="arrow-up" variant="accent" size={32} aria-label="Send" title={touch ? 'Send' : 'Send (Enter)'} disabled={sending || !draft.trim()} onClick={send} />
          </div>
        </div>
      </div>
    </section>
  );
}

const dayStart = (ts: number) => new Date(ts).setHours(0, 0, 0, 0);

/** The lines, with a separator where a day begins; a thread of today alone has none. `today`: when today began. */
const Lines = memo(function Lines({ lines, today }: { lines: TranscriptLine[]; today: number }) {
  return lines.map((l, i) => {
    const newDay = dayStart(l.at) !== (i > 0 ? dayStart(lines[i - 1]!.at) : today);
    return (
      <Fragment key={l.key}>
        {newDay && (
          <li data-day="" className="self-center pt-1 text-[11px] text-ink-3">
            {formatDay(l.at, today)}
          </li>
        )}
        <Line line={l} />
      </Fragment>
    );
  });
});

const Line = memo(function Line({ line }: { line: TranscriptLine }) {
  switch (line.kind) {
    case 'person':
      return (
        <li data-line="" className="self-end max-w-[85%] rounded-[10px] rounded-br-sm bg-selected px-3 py-2 text-[13px] text-ink whitespace-pre-wrap break-words">
          <span className="sr-only">You: </span>
          {line.text}
        </li>
      );
    case 'reply':
      return (
        <li data-line="" className="self-start max-w-[92%] text-[13px] text-ink-2 leading-normal whitespace-pre-wrap break-words">
          <span className="sr-only">Orchestrator: </span>
          {line.text}
        </li>
      );
    case 'expired':
      return (
        <li data-line="" className="flex items-start gap-1.5 text-[12px] text-warn">
          <Icon name="alert-circle" size={12} className="mt-[3px] shrink-0" />
          <span className="min-w-0 break-words">{line.text}</span>
        </li>
      );
    case 'action': {
      const body = (
        <>
          {actionVerbText(line)}
          {line.name && (
            <>
              {' '}
              <em className="not-italic font-medium text-ink">{line.name}</em>
            </>
          )}
          {line.rest && ` ${line.rest}`}
          {line.state === 'pending' && '…'}
        </>
      );
      const what = line.open ? (
        <button type="button" onClick={() => openLine(line.open!, line.state === 'failed')} className="text-left text-link hover:underline touch:min-h-11">
          {body}
        </button>
      ) : (
        <span>{body}</span>
      );
      return (
        <li data-line="" className={cn('flex gap-1.5 text-[12px]', line.reason ? 'items-start' : 'items-center', line.state === 'failed' ? 'text-bad' : 'text-ink-3')}>
          {line.state === 'pending' ? (
            <span aria-hidden="true" className="size-3 flex items-center justify-center">
              <span className="size-1.5 rounded-full bg-ink-3 motion-safe:animate-orch-pulse" />
            </span>
          ) : (
            <Icon name={line.state === 'failed' ? 'alert-circle' : 'check'} size={12} className={line.state === 'done' ? 'text-ok' : line.reason ? 'mt-[3px] shrink-0' : undefined} />
          )}
          {line.reason ? (
            <div className="min-w-0 break-words">
              {what}
              <p className="mt-0.5 text-ink-3">{line.reason}</p>
            </div>
          ) : (
            what
          )}
        </li>
      );
    }
  }
});
