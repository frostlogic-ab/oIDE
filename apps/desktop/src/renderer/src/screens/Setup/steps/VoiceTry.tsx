import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { AGENT_PROVIDER_LABELS, type AgentProvider, type OrchestratorSettings } from '@oide/protocol';
import { Badge, Button, Icon, cn } from '@oide/ui';
import { OrchestratorOrb } from '../../../components/orchestrator/OrchestratorOrb';
import { OrchestratorStopNotice, useOrchestratorCli, type OtherCli } from '../../../components/orchestrator/OrchestratorStopNotice';
import { useOrchestratorThread } from '../../../components/orchestrator/thread';
import type { TranscriptLine } from '../../../components/orchestrator/transcript';
import { useVoiceOnPage } from '../../../components/orchestrator/voiceOnPage';
import { comboLabel, keymap } from '../../../lib/keymap';
import { useTouch } from '../../../lib/phone';
import { useVoiceIn, voiceIn, type VoiceInView } from '../../../lib/voice/voiceIn';
import { useVoiceOut } from '../../../lib/voice/voiceOut';
import { useAgy } from '../../../stores/agy';
import { useCli } from '../../../stores/cli';
import { useCodex } from '../../../stores/codex';
import { orchestratorBusy, orchestratorLook, useOrchestrator, type OrchestratorLook } from '../../../stores/orchestrator';
import { PushToTalkRow } from '../../Settings/PushToTalkRow';
import { WakeWordRow } from '../../Settings/WakeWordRow';

const QUIET = 'text-[12.5px] leading-[1.45] text-ink-3';
const WARN = 'px-3.5 py-3 rounded-[10px] border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2';

/**
 * Voice is ready: the person talks to the orchestrator on the page and sees what it heard and what it answers (wiki
 * setup.md › Trying it). While it shows, the pills at the bottom leave these words out (`useVoiceOnPage`).
 */
export function VoiceTry({ o, web, other, onType }: { o: OrchestratorSettings; web: boolean; other: OtherCli | undefined; onType(): void }) {
  const refused = useVoiceIn((s) => s.failure === 'mic-blocked');
  const talk = useTalk();
  /** Try again was pressed, and its button is gone: the keyboard goes on from the circle. */
  const [again, setAgain] = useState(false);

  useLayoutEffect(() => {
    useVoiceOnPage.setState({ on: true });
    return () => useVoiceOnPage.setState({ on: false });
  }, []);

  if (refused)
    return (
      <Refused
        web={web}
        onAgain={() => {
          setAgain(true);
          voiceIn?.tap();
        }}
        onType={() => {
          useVoiceIn.setState({ error: null, failure: null });
          onType();
        }}
      />
    );
  return (
    <>
      <TryCard keys={comboLabel(o.pushToTalk, keymap.mac)} web={web} talk={talk} other={other} focusCircle={again} />
      <div className="mt-2">
        {o.voiceMode === 'local' && <WakeWordRow on={o.wakeWord} web={web} />}
        <PushToTalkRow value={o.pushToTalk} web={web} />
      </div>
    </>
  );
}

function Refused({ web, onAgain, onType }: { web: boolean; onAgain(): void; onType(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  // It takes the place of the circle, which may have had the focus.
  useEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) button.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div role="alert" className={cn('mt-5', WARN)}>
      <b className="font-semibold text-warn">oIDE may not use the microphone.</b>
      <p className="m-0 mt-1">Allow it {web ? 'for this site in your browser’s site settings' : 'in your system settings'}, then try again. Typing to the orchestrator works meanwhile.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {/* The key that held the circle may still be down: its repeats must not press this, or a refusal would ask in a loop. */}
        <Button ref={button} onKeyDown={(e) => e.repeat && e.preventDefault()} onClick={onAgain}>
          Try again
        </Button>
        <Button onClick={onType}>Type for now</Button>
      </div>
    </div>
  );
}

interface Talk {
  /** What it heard, sent to the orchestrator; '' when nothing was heard, null before the first try. */
  said: string | null;
  reply: string | null;
}

/** The last thing said on this page and its answer, kept here: the voice store drops the words after a moment. */
function useTalk(): Talk {
  const { lines, loading } = useOrchestratorThread();
  const newest = useRef<string | null | undefined>(undefined);
  // Not known while the thread is still being read.
  newest.current = loading ? undefined : (lines.at(-1)?.key ?? null);
  const [last, setLast] = useState<{ said: string; after: string | null | undefined } | null>(null);

  useEffect(() => {
    let after = newest.current;
    return useVoiceIn.subscribe((s, before) => {
      const hears = (v: VoiceInView) => v.opening || v.state === 'listening';
      if (hears(s) && !hears(before)) after = newest.current;
      if (s.last && s.last !== before.last) setLast({ said: s.last.sent ? s.last.text : '', after });
    });
  }, []);

  return { said: last?.said ?? null, reply: last?.said ? replyTo(last.said, last.after, lines) : null };
}

/**
 * What the orchestrator answered to `said`, from its thread: its replies up to the person's next line. `after`: the
 * thread's last line when they began to talk (null: it had none, undefined: not known, so only their own words count). A
 * cloud voice passes the request on in words of its own, so any new line of theirs counts then.
 */
export function replyTo(said: string, after: string | null | undefined, lines: readonly TranscriptLine[]): string | null {
  const fresh = after ? lines.slice(lines.findIndex((l) => l.key === after) + 1) : lines;
  let at = fresh.findLastIndex((l) => l.kind === 'person' && l.text.includes(said.trim()));
  if (at < 0 && after !== undefined) at = fresh.findIndex((l) => l.kind === 'person');
  if (at < 0) return null;
  const rest = fresh.slice(at + 1);
  const next = rest.findIndex((l) => l.kind === 'person');
  const replies = (next < 0 ? rest : rest.slice(0, next)).filter((l) => l.kind === 'reply');
  return replies.length ? replies.map((l) => l.text).join('\n\n') : null;
}

/** The two lines beside the circle. */
function stateLines(look: OrchestratorLook, voice: Pick<VoiceInView, 'opening' | 'pressed' | 'tapped' | 'pressSends'>, { keys, touch, web }: { keys: string; touch: boolean; web: boolean }): [string, string] {
  if (voice.opening) return ['Opening the microphone…', 'One moment.'];
  switch (look) {
    case 'listening':
      if (voice.pressSends) return ['Listening…', touch ? 'Tap the circle to send.' : `Press ${keys} to send.`];
      // A tap, or the wake word: nothing is held.
      if (voice.tapped || !voice.pressed) return ['Listening…', touch ? 'Tap the circle to send, or just stop talking.' : 'Stop talking to send.'];
      return ['Listening…', 'Let go to send.'];
    case 'thinking':
    case 'driving':
      return ['Working it out…', 'One moment.'];
    case 'speaking':
      return ['Speaking', touch ? 'Stop is at the bottom.' : 'Esc twice stops it.'];
    case 'confirm':
      return ['It needs your answer', 'Its question is in this window, or in its chat at the top right.'];
    case 'error':
      return ['It stopped', 'What to do is below.'];
    default:
      if (touch) return ['Tap the circle and talk', 'Tap it again to send.'];
      return [`Hold ${keys} and talk`, `Or hold the circle. Let go to send.${web ? ' The keys work while this page has the focus.' : ''}`];
  }
}

function TryCard({ keys, web, talk, other, focusCircle }: { keys: string; web: boolean; talk: Talk; other: OtherCli | undefined; focusCircle: boolean }) {
  const touch = useTouch();
  const voice = useVoiceIn();
  const status = useOrchestrator((s) => s.status);
  const level = useOrchestrator((s) => s.level);
  const blocked = useVoiceOut((s) => s.blocked);
  const shown = useOrchestrator(orchestratorLook);
  // Let go: the words are being worked out, which the top bar still draws as listening.
  const look = voice.state === 'transcribing' && shown === 'listening' ? 'thinking' : shown;
  const hearing = voice.opening || voice.state === 'listening' || voice.state === 'transcribing';
  const said = hearing ? voice.partial : talk.said;
  const reply = hearing ? null : talk.reply;
  const [title, hint] = stateLines(look, voice, { keys, touch, web });
  const provider = useOrchestratorCli(status);
  const signedIn = useSignedIn(provider);

  return (
    <>
      <section aria-label="Try it" className="mt-5 px-4 py-3.5 rounded-[10px] border border-line-2 bg-card">
        <Badge tone="ok" icon="check">
          Voice is ready
        </Badge>
        <div className="mt-3 flex items-center phone:flex-col gap-6 phone:gap-4">
          <TalkCircle look={look} level={level} touch={touch} listening={voice.pressed && voice.state === 'listening'} focus={focusCircle} />
          <div className="flex-1 min-w-0 min-h-[124px] phone:w-full flex flex-col gap-2">
            <div role="status" aria-live="polite" className="flex flex-col gap-2">
              <span className="text-[16px] font-semibold">{title}</span>
              <span className={QUIET}>{hint}</span>
            </div>
            {said ? (
              <p data-said="" className="m-0 self-start max-w-full px-3 py-2 rounded-[10px] rounded-bl-sm bg-selected text-[13px] text-ink whitespace-pre-wrap break-words">
                <span className="sr-only">You: </span>
                {said}
              </p>
            ) : (
              !hearing && <p className="m-0 mt-1 text-[13px] text-ink-2">{said === '' ? 'Nothing was heard. Try again.' : 'Try: “What can you do for me?”'}</p>
            )}
            {/* Read out once it is complete. */}
            <div aria-live="polite" aria-busy={orchestratorBusy(status)}>
              {reply && (
                <p data-reply="" className="m-0 text-[13px] leading-normal text-ink-2 whitespace-pre-wrap break-words">
                  <span className="sr-only">Orchestrator: </span>
                  {reply}
                </p>
              )}
            </div>
          </div>
        </div>
        {status?.state === 'error' && (
          <div className="mt-3">
            <OrchestratorStopNotice status={status} inSetup other={other} />
          </div>
        )}
      </section>
      {blocked && (
        <p role="note" className={cn('m-0 mt-3', WARN)}>
          Your browser blocked the orchestrator’s voice. {touch ? 'Tap this page' : 'Click or press a key on this page'} to turn sound on for its next reply.
        </p>
      )}
      {reply && signedIn && status?.state !== 'error' && (
        <p className={cn('m-0 mt-3 flex items-center gap-1.5', QUIET)}>
          <Icon name="check" size={14} className="shrink-0 text-ok" />
          {AGENT_PROVIDER_LABELS[provider]} is signed in: the orchestrator just ran on it.
        </p>
      )}
    </>
  );
}

/** Whether this CLI said that it is signed in. The orchestrator runs on Claude Code's own sign-in, never on an extra account. */
function useSignedIn(provider: AgentProvider): boolean {
  const claude = useCli((s) => s.info?.signedIn);
  const codex = useCodex((s) => s.info?.signedIn);
  const antigravity = useAgy((s) => s.info?.signedIn);
  return { claude, codex, antigravity }[provider] === 'yes';
}

/**
 * The circle to talk to. Held by pointer, Space or Enter it listens at once and sends when let go; by touch a tap starts
 * and a tap sends, as the microphone button does.
 */
function TalkCircle({ look, level, touch, listening, focus }: { look: OrchestratorLook; level: number; touch: boolean; listening: boolean; focus: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const holding = useRef(false);
  /** The click that ends a hold by pointer. */
  const swallowClick = useRef(false);

  const press = () => {
    holding.current = true;
    useOrchestrator.getState().setPushToTalk(true);
  };
  const release = () => {
    if (!holding.current) return;
    holding.current = false;
    useOrchestrator.getState().setPushToTalk(false);
  };
  const letGo = useRef(release);
  letGo.current = release;
  // Leaving the page with it held: nobody is left to let go.
  useEffect(() => () => letGo.current(), []);
  useEffect(() => {
    if (focus) button.current?.focus({ preventScroll: true });
  }, [focus]);

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    swallowClick.current = false;
    if (e.button !== 0 || touch || e.pointerType === 'touch') return;
    swallowClick.current = true;
    // The circle grows and the hand moves: letting go counts wherever the pointer is.
    e.currentTarget.setPointerCapture?.(e.pointerId);
    press();
  };
  const isHoldKey = (e: KeyboardEvent) => (e.key === ' ' || e.key === 'Enter') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;

  return (
    <button
      ref={button}
      type="button"
      data-orchestrator-ui=""
      aria-label={touch ? (listening ? 'Stop and send' : 'Tap to talk to the orchestrator') : 'Hold to talk to the orchestrator'}
      onPointerDown={onPointerDown}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={(e) => {
        if (!isHoldKey(e)) return;
        e.preventDefault();
        if (!e.repeat) press();
      }}
      onKeyUp={(e) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        release();
      }}
      onBlur={release}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        // A tap, or a screen reader's press, which has no down and up.
        if (!swallowClick.current) voiceIn?.tap();
        swallowClick.current = false;
      }}
      className="size-[132px] shrink-0 flex items-center justify-center rounded-full border border-line-2 bg-chrome hover:border-accent select-none touch-manipulation"
    >
      <OrchestratorOrb look={look} level={level} size={84} />
    </button>
  );
}
