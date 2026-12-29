import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type MouseEvent, type RefObject } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { waitsOnVault, type AgentSummary, type Scope } from '@oide/protocol';
import { Button, cn, type ButtonProps, type ButtonVariant } from '@oide/ui';
import { lineMarkOf, lineStepOf, sortStep } from '../../../lib/line';
import { mergeFromLine, useLineMerges } from '../../../lib/mergeAgent';
import { openAgent } from '../../../lib/openAgent';
import { trackLineAnswered, trackLineRestShown } from '../../../lib/telemetry';
import { useLandsItself, useOwnLandingLoader } from '../../../lib/useLandsItself';
import { useAgents } from '../../../stores/agents';
import { projectName, useProjects } from '../../../stores/projects';
import { navigate } from '../../../stores/router';
import { toast } from '../../../stores/ui';
import { openVaultDialog, useVault } from '../../../stores/vault';
import { requestOf, useVaultRequests, vaultWaiters } from '../../../stores/vaultRequests';
import { allowAll, denyAll, resumeAgent, useNow } from '../actions';
import { focusTile } from '../components/AgentTile';
import { inWallView, queryWords } from '../logic';
import { rowLight, useWall } from '../wallState';
import { answeredToast, askGroups, askText, canResume, isQuiet, MAX_CARDS, names, waitingAgents, waitText, type AskGroup, type MergeGroup, type VaultAsked } from './asks';
import { MergeReadyDialog } from './MergeReadyDialog';
import { useReadyWork, useTellRows } from './useReadyWork';

/** A pointer click this soon (ms) after the cards moved was meant for the card that was there before: a double click, for one. */
export const SETTLE_MS = 500;

/**
 * "What clears the most": what waits for an answer, one card per answer. It follows the scope and the search, as the
 * columns do, so it never answers an agent that is not on screen. What it does not show, it says: how many more cards
 * there are, and what the agents wait for that no card can answer.
 */
export function AnswerStrip({ scope, query }: { scope: Scope; query: string }) {
  const projects = useProjects((s) => s.list);
  const words = queryWords(query);
  const inView = (s: Pick<ReturnType<typeof useAgents.getState>, 'byId' | 'order'>) => s.order.map((id) => s.byId[id]).filter((a) => inWallView(a, { scope, words, projects }));
  // Agents at work change all the time; the cards need only the ones that wait.
  const waiting = useAgents(useShallow((s) => sortStep('working', inView(s)).filter((a) => WAITS.has(lineMarkOf(a)!.mark))));
  useOwnLandingLoader();
  const landsItself = useLandsItself();
  const others = useAgents(useShallow((s) => (s.loaded ? waitingAgents(inView(s), landsItself) : undefined)));
  const ready = useReadyWork(useAgents(useShallow((s) => sortStep('ready', inView(s)))));
  useTellRows(ready.review);
  // A plan limit resets without an event: the clock turns its card into one with Resume. It never resumes by itself.
  const now = useNow();
  const vault = useVaultAsked(inView);
  const groups = useMemo(() => askGroups(waiting, ready, now, vault), [waiting, ready, now, vault]);
  const empty = groups.every(isQuiet);
  // Also not on a card: finished work git is still asked about. It gets one in a moment.
  const carded = new Set(groups.flatMap((g) => g.agents.map((a) => a.id)));
  const rest = empty || !others ? [] : others.filter((a) => !carded.has(a.id) && !(ready.checking && lineStepOf(a) === 'ready'));
  const [all, setAll] = useState(false);
  const shown = all ? groups : groups.slice(0, MAX_CARDS);
  const listId = useId();
  const list = useRef<HTMLOListElement>(null);
  const order = shown.map((g) => g.key).join('\n\n');
  // Scroll snapping (a phone) keeps the snapped card in view when others come in before it. That is right for a card the
  // person went to; until then the row shows its first card. The scroll event of that snap comes after this effect.
  const away = useRef(false);
  useLayoutEffect(() => {
    if (list.current && !away.current) list.current.scrollLeft = 0;
  }, [order]);
  // The cards that were left out can still be past the edge of the row: from its start, as many of them show as fit.
  // After the effect above, which would undo it.
  useLayoutEffect(() => {
    if (all) list.current?.children[MAX_CARDS]?.scrollIntoView?.({ block: 'nearest', inline: 'start' });
  }, [all]);
  // As it was on the card when Merge was clicked: what becomes ready meanwhile does not join.
  const [confirm, setConfirm] = useState<MergeGroup | null>(null);

  const strip = useRef<HTMLElement>(null);
  useToastLift(strip);
  const moved = useRef({ order, at: -Infinity });
  useLayoutEffect(() => {
    if (moved.current.order !== order) moved.current = { order, at: performance.now() };
  }, [order]);
  const settled = useCallback(() => performance.now() - moved.current.at >= SETTLE_MS, []);

  // Two projects can ask the same, or both have branches to merge: then each card names its own.
  const titles = groups.map((g) => cardTitle(g));
  return (
    // The section takes the focus from code only. Chromium's Tab passes by a `reading-flow` item (LineView.tsx) like that with
    // all that is in it, so the item is this box.
    <div className="shrink-0">
      <section
        ref={strip}
        tabIndex={-1}
        aria-label="What clears the most"
        data-testid="answer-strip"
        className="grid grid-cols-[128px_minmax(0,1fr)_auto] bg-panel border-t border-line outline-none wall-narrow:block wall-narrow:border-b"
      >
        <h2 className="m-0 pt-[17px] pl-5 text-[11px] leading-[1.5] font-semibold tracking-[0.08em] uppercase text-ink-3 wall-narrow:pt-4 wall-narrow:pb-2.5 wall-narrow:pl-4">
          What clears
          <br className="wall-narrow:hidden" /> the most
        </h2>
        <ol ref={list} id={listId} onScroll={(e) => void (away.current = e.currentTarget.scrollLeft > 1)} className="list-none m-0 p-0 min-w-0 flex overflow-x-auto wall-narrow:gap-2 wall-narrow:px-4 wall-narrow:pb-4 max-[480px]:snap-x max-[480px]:scroll-px-4">
          {shown.map((group, i) => (
            <Card
              key={group.key}
              group={group}
              project={group.agents[0] && titles.filter((t) => t === titles[i]).length > 1 ? projectName(projects, group.agents[0].projectId) : undefined}
              settled={settled}
              onMerge={setConfirm}
            />
          ))}
          {empty && others !== undefined && (
            <li className="flex-1 flex flex-wrap items-center content-center gap-x-3 gap-y-2 min-h-[104px] px-3.5 border-l border-line text-[13px] text-ink-3 wall-narrow:min-h-0 wall-narrow:px-0 wall-narrow:border-l-0">
              {ready.checking ? 'Checking what can merge…' : emptyText(others, words.length > 0)}
              {!ready.checking && others.length > 0 && <ShowThem agents={others} />}
            </li>
          )}
        </ol>
        {/* Beside the row of cards, not in it: there it could be past the edge itself. */}
        {groups.length > MAX_CARDS && (
          <div className="flex items-center px-3.5 border-l border-line wall-narrow:px-4 wall-narrow:pb-4 wall-narrow:border-l-0">
            <StripButton
              aria-expanded={all}
              aria-controls={listId}
              onClick={(e) => {
                // The second click of a double click would hide them again.
                if (e.detail > 1) return;
                if (!all) trackLineRestShown('cards', groups.length - MAX_CARDS);
                setAll(!all);
              }}
            >
              {all ? 'Show fewer' : `and ${groups.length - MAX_CARDS} more`}
            </StripButton>
          </div>
        )}
        {/* Under the cards, so it takes no room from them and is never past the edge. */}
        {rest.length > 0 && (
          <div
            data-testid="answer-strip-rest"
            className="col-start-2 col-span-2 flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2 border-l border-t border-line text-[13px] text-ink-3 wall-narrow:px-4 wall-narrow:pt-0 wall-narrow:pb-4 wall-narrow:border-0"
          >
            No card can answer the rest: {waitText(rest)}.
            <ShowThem agents={rest} />
          </div>
        )}
        {confirm && (
          <MergeReadyDialog
            group={confirm}
            onClose={() => setConfirm(null)}
            onMerge={() => {
              setConfirm(null);
              trackLineAnswered('merge', confirm.agents.length);
              void mergeFromLine(confirm, confirm.agents);
            }}
          />
        )}
      </section>
    </div>
  );
}

/**
 * A locked Vault is one card with every agent that waits, on screen or not: the unlock is for all of them, and the status bar
 * says the same number. A request is about one agent, so it follows the scope and the search.
 */
function useVaultAsked(inView: (s: ReturnType<typeof useAgents.getState>) => ReadonlyArray<AgentSummary | undefined>): VaultAsked | undefined {
  const state = useVault((s) => s.status?.state);
  const agents = useAgents(
    useShallow((s) => {
      if (state === 'locked') return vaultWaiters(s.byId);
      if (state !== 'unlocked') return [];
      const seen = new Set(inView(s).flatMap((a) => (a && a.vaultWait?.requestId && waitsOnVault(a) && lineMarkOf(a) ? [a.id] : [])));
      return seen.size ? vaultWaiters(s.byId).filter((a) => seen.has(a.id)) : [];
    }),
  );
  const { data } = useVaultRequests(state === 'unlocked' && agents.length > 0);
  return useMemo(() => {
    if (state === 'locked') return { locked: true, agents };
    return state === 'unlocked' ? { locked: false, asking: agents.map((agent) => ({ agent, entry: requestOf(data, agent)?.request.entry })) } : undefined;
  }, [state, agents, data]);
}

const WAITS: ReadonlySet<string> = new Set(['permission', 'question', 'stopped', 'limit']);

const cardTitle = (group: AskGroup): string => {
  if (group.kind === 'merge') return 'merge';
  // Of any project, and told apart by their reset times.
  if (group.kind === 'limit' || group.kind === 'vault' || group.kind === 'vault-request') return group.key;
  const { title, target } = askText(group);
  return `${title.replace(/^\d+ wants?/, '')} ${target ?? ''}`;
};

function emptyText(waiting: readonly AgentSummary[], searching: boolean): string {
  if (waiting.length) return `No request or question to answer. ${waitText(waiting)}.`;
  return searching ? 'None of the agents you searched for waits for you.' : 'Nothing waits for you. The line runs on its own.';
}

/**
 * When what has the focus goes away (an answered card, with its button), the keyboard stays in the strip, but on no
 * button: a second Enter must not allow the next card.
 */
function useFocusStaysInStrip(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (el?.contains(document.activeElement)) el.closest('section')?.focus({ preventScroll: true });
    };
  }, [ref]);
}

/** A button of the strip itself, not of a card. */
function StripButton(props: Pick<ButtonProps, 'onClick' | 'children' | 'aria-expanded' | 'aria-controls'>) {
  const ref = useRef<HTMLButtonElement>(null);
  useFocusStaysInStrip(ref);
  return <Button ref={ref} variant="secondary" {...props} />;
}

/** Goes to the first of the rows of these agents, which no card can answer. */
function ShowThem({ agents }: { agents: readonly AgentSummary[] }) {
  return (
    <StripButton
      onClick={() => {
        trackLineRestShown('rows', agents.length);
        focusTile(agents[0]!.id);
      }}
    >
      Show them
    </StripButton>
  );
}

interface CardProps {
  group: AskGroup;
  /** Named when another card asks the same for another project. */
  project?: string;
  settled(): boolean;
  /** Asks before the branches of a merge card merge. */
  onMerge(group: MergeGroup): void;
}

const BUTTON: Record<AskGroup['kind'], ButtonVariant> = { permission: 'warn', question: 'warn', stopped: 'secondary', limit: 'secondary', merge: 'review', review: 'review-outline', vault: 'warn', 'vault-request': 'warn' };

/** One answer. Hovering or focusing the card lights up its agents. */
function Card({ group, project, settled, onMerge }: CardProps) {
  const { title, target, entry, error, next, button, deny, about } = askText(group);
  const last = next.at(-1) as string;
  const nextParts = project ? [...next.slice(0, -1), `${last.replace(/\.$/, '')} ${group.kind === 'merge' ? 'of' : 'in'} ${project}.`] : next;
  const titleId = useId();
  const [answering, setBusy] = useState(false);
  const merging = useLineMerges((s) => group.kind === 'merge' && !!s.running[group.projectId]);
  const busy = answering || merging;
  const [whole, setWhole] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const cutOff = useCutOff(titleRef, target);
  const light = useCardLight(group.agents);
  const lit = useWall((s) => group.agents.some((a) => rowLight(s, a.id, lineMarkOf(a)?.mark ?? 'vault') === 'lit'));

  useFocusStaysInStrip(ref);

  const ignored = (e: MouseEvent): boolean => busy || (e.detail > 0 && !settled());

  const onClick = async (e: MouseEvent) => {
    if (ignored(e)) return;
    if (group.kind === 'merge') return onMerge(group);
    if (group.kind === 'permission') return onAnswer(group, 'allow');
    trackLineAnswered(group.kind, group.agents.length);
    if (group.kind === 'vault') return openVaultDialog('unlock');
    if (group.kind === 'vault-request') return navigate('focus', { agentId: group.agents[0]!.id });
    if (group.kind === 'review') return navigate('review', { agentId: group.agents[0]!.id });
    if (group.kind === 'question' || (group.kind === 'limit' && !group.canResume)) return navigate('focus', { agentId: group.agents[0]!.id });
    setBusy(true);
    await resume(group.agents);
    setBusy(false);
  };

  const onAnswer = async (asked: PermissionGroup, choice: 'allow' | 'deny') => {
    trackLineAnswered('permission', asked.agents.length, choice);
    setBusy(true);
    await answer(asked, choice);
    setBusy(false);
  };

  // Several cards can have an Allow and a Deny: the name says of what. The whole of it is the description.
  const nameOf = (label: string): string | undefined => about && `${label}: ${about}${project ? ` in ${project}` : ''}`;

  return (
    <li
      ref={ref}
      data-card={group.kind}
      data-lit={lit || undefined}
      onPointerEnter={light.on}
      onPointerLeave={light.off}
      onFocus={(e) => {
        light.on();
        // Tab leaves a card that is partly in view where it is. Only for the keyboard: a card must not move under a click.
        if (e.target.matches(':focus-visible')) ref.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        // Y and D answer the selected agent, which is not what this card shows.
        useWall.getState().setFocused(null);
      }}
      onBlur={(e: FocusEvent<HTMLLIElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget)) light.off();
      }}
      className={cn(
        'basis-0 flex flex-col gap-[5px] px-3.5 pt-[15px] pb-3.5 border-l border-line motion-safe:transition-colors motion-safe:duration-[140ms]',
        // Narrow: cards side by side in a row that scrolls sideways.
        'wall-narrow:grow-0 wall-narrow:shrink-0 wall-narrow:basis-[210px] wall-narrow:border wall-narrow:border-line-2 wall-narrow:rounded-lg',
        // A phone: one card to read, and the edge of the next.
        'max-[480px]:basis-[84%]! max-[480px]:only:basis-full! max-[480px]:min-w-0! max-[480px]:snap-start',
        // More room for a command that needs it; one that is read in full pushes the other cards aside.
        whole ? 'min-w-[min(600px,100%)]' : 'min-w-[168px]',
        (target?.length ?? 0) > 60 ? 'grow-2' : 'grow',
        lit ? 'bg-selected' : 'wall-narrow:bg-card',
      )}
    >
      <h3 ref={titleRef} id={titleId} className={cn('m-0 overflow-y-auto text-[13px] leading-[17px] font-semibold', whole ? 'max-h-[30vh]' : 'max-h-[85px]')}>
        {title}
        {entry && <span className="text-warn [overflow-wrap:anywhere]"> {entry}</span>}
        {target && (
          <>
            {' '}
            <code className="font-mono text-[12px] font-medium text-warn whitespace-pre-wrap [overflow-wrap:anywhere]">{target}</code>
          </>
        )}
      </h3>
      {/* From a CLI or a tool: only ever text, and two lines of it. Focus has the rest. */}
      {error && (
        <p title={error} className="m-0 shrink-0 line-clamp-2 [overflow-wrap:anywhere] font-mono text-[11.5px] leading-4 text-bad">
          {error}
        </p>
      )}
      {/* Review: a line per reason. Many of them scroll, so the strip does not grow over the columns. */}
      <p className={cn('m-0 min-h-8 text-[12px] leading-4 text-ink-3 [overflow-wrap:anywhere]', group.kind === 'review' && 'max-h-24 overflow-y-auto whitespace-pre-line')}>
        {nextParts.map((part) =>
          typeof part === 'string' ? (
            part
          ) : (
            // One line each, so long titles take no room from the buttons. A click meant for a card that has moved opens nothing.
            <button
              key={part.id}
              type="button"
              title={`Open ${part.title} in Focus`}
              className="inline-block max-w-full truncate align-bottom p-0 touch:py-3.5 touch:-my-3.5 border-0 bg-transparent text-link cursor-pointer hover:text-link-hover hover:underline"
              onClick={(e) => {
                if (e.detail === 0 || settled()) openAgent(part.id);
              }}
            >
              {part.title}
            </button>
          ),
        )}
      </p>
      <div className="mt-auto flex flex-wrap gap-1.5">
        <Button variant={isQuiet(group) ? 'secondary' : BUTTON[group.kind]} icon={group.kind === 'vault' ? 'lock' : undefined} aria-label={nameOf(button)} aria-describedby={titleId} aria-disabled={busy || undefined} className={cn(busy && 'opacity-50')} onClick={(e) => void onClick(e)}>
          {merging ? 'Merging…' : button}
        </Button>
        {group.kind === 'permission' && deny && (
          <Button variant="warn-outline" aria-label={nameOf(deny)} aria-describedby={titleId} aria-disabled={busy || undefined} className={cn(busy && 'opacity-50')} onClick={(e) => void (ignored(e) || onAnswer(group, 'deny'))}>
            {deny}
          </Button>
        )}
        {/* What is allowed is never cut off silently: its end can be the part that matters. */}
        {(cutOff || whole) && (
          <Button variant="ghost" aria-expanded={whole} aria-describedby={titleId} onClick={() => setWhole(!whole)}>
            {whole ? 'Show less' : 'Show all'}
          </Button>
        )}
      </div>
    </li>
  );
}

type PermissionGroup = Extract<AskGroup, { kind: 'permission' }>;

async function answer(group: PermissionGroup, choice: 'allow' | 'deny'): Promise<void> {
  const result = await (choice === 'allow' ? allowAll : denyAll)(group.asked);
  if (result.answered.length) useWall.getState().flash(result.answered);
  const { message, level } = answeredToast(group.asked[0]!.request, choice, result);
  toast(message, level);
}

async function resume(agents: readonly AgentSummary[]): Promise<void> {
  const { byId } = useAgents.getState();
  // As they are now: one that hit its limit again waits for the new reset.
  const still = agents.filter((a) => byId[a.id] && canResume(byId[a.id]!, Date.now()));
  // `resumeAgent` says itself why one could not be resumed.
  const ok = await Promise.all(still.map((a) => resumeAgent(a.id)));
  const resumed = still.filter((_, i) => ok[i]);
  if (!resumed.length) return;
  useWall.getState().flash(resumed.map((a) => a.id));
  toast(resumed.length === 1 ? `${names(resumed)} resumed` : `${resumed.length} agents resumed`, 'success');
}

/** Lights up these agents' rows while the card is pointed at, also when the group changes meanwhile. */
function useCardLight(agents: readonly AgentSummary[]): { on(): void; off(): void } {
  const key = agents.map((a) => a.id).join('\n');
  const ids = useMemo(() => key.split('\n'), [key]);
  /** The list this card lit, while it is lit. */
  const lit = useRef<readonly string[] | null>(null);
  const on = useCallback(() => {
    lit.current = ids;
    useWall.getState().point(ids);
  }, [ids]);
  const off = useCallback(() => {
    if (lit.current) useWall.getState().unpoint(lit.current);
    lit.current = null;
  }, []);
  useEffect(() => {
    if (lit.current && lit.current === useWall.getState().pointed) on();
  }, [on]);
  // A card that goes away under the pointer gets no leave event.
  useEffect(() => off, [off]);
  return { on, off };
}

/** Runs `measure` now and whenever the element's size changes. */
function onSize(el: HTMLElement, measure: () => void): () => void {
  measure();
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined;
  ro?.observe(el);
  return () => ro?.disconnect();
}

/** Whether part of the element's text is out of view, right now. */
export const isCutOff = (el: HTMLElement): boolean => el.scrollHeight > el.clientHeight + 1;

/** Whether part of the element's text is out of view. */
export function useCutOff(ref: RefObject<HTMLElement | null>, text: string | undefined): boolean {
  const [cutOff, setCutOff] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    return el ? onSize(el, () => setCutOff(isCutOff(el))) : undefined;
  }, [ref, text]);
  return cutOff;
}

/**
 * Toasts sit at the lower left (components/frame/Toasts.tsx): above the strip, so they do not cover its buttons. When the
 * strip is above the columns (narrow) there is nothing to stay clear of.
 */
function useToastLift(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement.style;
    const columns = el.parentElement!.previousElementSibling as HTMLElement | null;
    const atBottom = () => !columns || columns.offsetTop <= el.offsetTop;
    const stop = onSize(el, () => root.setProperty('--toast-lift', atBottom() ? `${el.offsetHeight}px` : '0px'));
    return () => {
      stop();
      root.removeProperty('--toast-lift');
    };
  }, [ref]);
}
