/**
 * The open view's Agent panel (left of the preview): the artifact's own agent, which edits, adds and
 * deletes this artifact's files (and only this artifact's) through oIDE's MCP artifact tools. Each
 * change it makes is a new version the Viewer picks up like any agent write.
 *
 * - No agent yet: a short intro, mode / model / effort pickers and a composer; the first message
 *   starts it (`artifacts.startAgent`; `needs_project` asks which project it runs under). On a board
 *   (with `onPlan`) the intro points whole features to Plan with an agent… (and, with `onResearch`, open
 *   questions to Research with an agent…) and keeps the chat for small changes to the board itself
 *   (kanban-boards.md › Plan with an agent or the Agent panel).
 * - Several conversations at once (up to `MAX_LIVE_ARTIFACT_CONVERSATIONS`, ADR 0017 amendment
 *   2026-12-07): the switcher under the header is an ARIA tablist of the live ones (title, status dot,
 *   a needs-you mark on one that waits while not selected; Ctrl/Cmd+Alt+← / → switch). A tab's × or a
 *   middle click ends that conversation (to History, with Undo; Stop first while it works), and New
 *   conversation starts another alongside. The selection is kept per artifact (feedbackStore `conversation`) and falls back
 *   to the newest.
 * - The selected conversation: status, the context ring with Compact, model / effort
 *   (`agents.setModel`, from the next message), mode, Stop, Open in Focus, Commit for a repo artifact
 *   with uncommitted files (only its folder, in the project folder), then Focus's own transcript,
 *   permission prompt and composer.
 * - History (AgentHistory.tsx, every view): the artifact's conversations, live ones first. A live one
 *   selects its tab; an ended one opens read-only with Continue this conversation (it comes back as a tab).
 * - Feedback: the preview comments (point and comment), sent to the selected conversation with
 *   "Send N to agent". Sent ones stay (Sent · v5) until that agent's next version asks Addressed in v6?
 *   (Resolve, or Reopen to send again); resolved ones hide behind Show N resolved.
 * - On a phone the panel is one of the screen's two parts (phone.tsx): it scrolls as one column under the message box,
 *   which stays above the keyboard, and what it asks is right above that box (usePhoneDock, as in Focus).
 * - Go to the question (feedbackStore `question`, a research record's Answer): the panel leaves a past
 *   conversation and History, shows the asking conversation at its latest message, and puts the focus where
 *   the answer goes (the question form, the permission prompt itself, or the composer), marked a moment.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AGENT_PROVIDER_LABELS,
  AGY_DEFAULT_MODEL as AGY_DEFAULT,
  artifactConversationCapMessage,
  askedQuestions,
  boardPlanColumn,
  ARTIFACT_PIN_LIMITS,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  MESSAGE_ARTIFACT_LIMIT,
  CODEX_DEFAULT_MODEL,
  type AgentProvider,
  type AgentSummary,
  type ArtifactMeta,
  type ArtifactKind,
  type ArtifactVersion,
  type KanbanBoard,
  type CliInfo,
  type FocusPreset,
  type ModelSlot,
  type ModelStrategy,
  type PermissionMode,
  type Settings,
  type SubagentInfo,
  type UserMessage,
} from '@oide/protocol';
import {
  Button,
  Checkbox,
  Chip,
  ContextRingButton,
  IconButton,
  Icon,
  Select,
  StatusDot,
  StatusLabel,
  agentStatusMeta,
  contextFraction,
  contextTooltip,
  isTouch,
  modelFamily,
  cn,
} from '@oide/ui';
import { CommitArtifactButton, repoStateText, useArtifactRepoState } from '../../components/ArtifactCommit';
import { MODEL_HINT, ModelPickers, SELECT } from '../../components/ModelPickers';
import { AttachFileButton, AttachmentTray, SketchButton, useAttachments } from '../../components/Attachments';
import { ArtifactPicker } from '../../components/ArtifactPicker';
import { ResizableAside } from '../../components/ResizableAside';
import { invokeOr, ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { plural } from '../../lib/format';
import { PANELS } from '../../lib/panels';
import { trackArtifactAgentMessage, trackArtifactPinReview, trackArtifactVariants } from '../../lib/telemetry';
import { useKeymapScope, useShortcutLabel } from '../../lib/useKeymap';
import { artifactAgentWaits, useAgents } from '../../stores/agents';
import { continueConversation, endArtifactConversation, useArchive } from '../../stores/archive';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useCli } from '../../stores/cli';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { vaultCallWaits, waitsForVault } from '../../stores/vaultRequests';
import { toast } from '../../stores/ui';
import { CompactDialog } from '../Focus/components/CompactDialog';
import { COMPACT_COMPOSER, Composer } from '../Focus/components/Composer';
import { PermissionPrompt } from '../Focus/components/PermissionPrompt';
import { VaultCard } from '../Focus/components/VaultCard';
import { AutoBlockedBanner } from '../Focus/components/AutoBlockedBanner';
import type { RowContext } from '../Focus/components/rows';
import { Streaming } from '../Focus/components/Streaming';
import { Transcript } from '../Focus/components/Transcript';
import { clearDraft, getDraft, getFirstMessageDraft, setDraft, setFirstMessageDraft } from '../Focus/composerDrafts';
import { usePhoneDock } from '../Focus/components/phoneDock';
import { DEFAULT_SLASH_COMMANDS, MODE_LABEL, modeChoices, nextMode, type ModeChoice, type ModeOptions } from '../Focus/model/focus';
import { enterSends } from '../../lib/enterKey';
import { isImeComposing } from '../../lib/ime';
import { loadOlder, useFocusHistory, useTranscriptHistory } from '../Focus/model/history';
import { buildRows, eventsFor, groupByParent, reportedSlashCommands } from '../Focus/model/transcript';
import { FALLBACK_PRESETS, applyVersions, availableEfforts, availableStrategies, defaultModelFor, familyOf, presetsOf, slotsFromStrategy, strategySummary, toStrategy } from '../Spawn/spawnModel';
import { useArtifactFeedback, useLostPins, usePins, type QuestionRequest } from './feedbackStore';
import { DesignRulesBar } from './DesignRules';
import { HistoryButton, HistoryList, StopFirstDialog, useNow, type HistoryControl } from './AgentHistory';
import {
  adjacentConversation,
  artifactAgentOf,
  buildFeedbackMessage,
  conversationTabs,
  conversationToEnd,
  isAgentWorking,
  isResearch,
  NEW_CONVERSATION,
  pinState,
  pinWhere,
  relativeTime,
  unsentPins,
  VARIATIONS_ASKED,
  variationsPrompt,
  type ArtifactAgents,
  type FeedbackPin,
} from './model';

const EMPTY_SUBS: Record<string, SubagentInfo> = {};

export const AGENT_INTRO = "Tell an agent what to change. It can edit, add and delete this artifact's files; each change is a new version you can compare or restore.";
/** The empty state on a research record (ADR 0056): follow-ups, and the hand-over when it is ready. */
export const RESEARCH_AGENT_INTRO = 'Ask a follow-up or a new question about this research. When it is ready, ask what cards to create, or for a design or a doc.';
/** The composer's placeholder on a research record. */
export const RESEARCH_PLACEHOLDER = 'A follow-up, or ask for cards, a design or a doc…';

/**
 * The artifact's live conversations (newest first) and the one its Agent panel shows: the selection kept
 * per artifact in the UI store (feedbackStore `conversation`), else the newest.
 */
export function useArtifactAgent(artifactId: string): ArtifactAgents {
  const byId = useAgents((s) => s.byId);
  const selectedId = useArtifactFeedback((s) => s.conversation[artifactId]);
  return useMemo(
    () => artifactAgentOf(Object.values(byId), artifactId, selectedId),
    [byId, artifactId, selectedId],
  );
}

/** Select a conversation in an artifact's Agent panel (an agent id, or `NEW_CONVERSATION`). */
export function selectConversation(artifactId: string, agentId: string): void {
  useArtifactFeedback.getState().selectConversation(artifactId, agentId);
}

/** Bypass is allowed where main accepts it: an artifact agent works in its own folder, never a repo. */
/**
 * The modes the agent can use (Focus's `modeChoices`) and the options Shift+Tab cycles with, for its CLI (ADR 0030).
 * `noBypass`: a research record's conversations never offer Bypass, not even off (main refuses it, ADR 0056).
 */
function useModeChoices(agent: AgentSummary | undefined, provider: AgentProvider = agent?.provider ?? 'claude', noBypass = false): { modes: readonly ModeChoice[]; opts: ModeOptions } {
  const other = provider !== 'claude';
  const allowBypass = useSettings((s) => (provider === 'claude' ? s.settings?.claude.allowBypass : s.settings?.[provider].allowBypass) ?? false);
  const claudeAuto = useCli((s) => s.info?.features['mode:auto']);
  const hasAuto = other ? true : claudeAuto !== false;
  return useMemo(() => {
    const opts = { allowBypass: allowBypass && !noBypass, hasAuto, cliLabel: AGENT_PROVIDER_LABELS[provider] };
    const modes = modeChoices(opts);
    return { modes: noBypass ? modes.filter((c) => c.mode !== 'bypassPermissions') : modes, opts };
  }, [allowBypass, hasAuto, provider, noBypass]);
}

const fail = (err: unknown) => toast(ipcErrorMessage(err), 'error');

/** The lead model and effort a new agent starts with: the project's (or the default) focus preset, as Spawn picks it. */
export function defaultLeadSlot(settings: Settings | null, presetId?: string): ModelSlot {
  const presets = presetsOf(settings);
  const wanted = presetId ?? settings?.models.defaultPresetId ?? 'balanced';
  const lead = (presets.find((p) => p.id === wanted) ?? presets[0] ?? FALLBACK_PRESETS[1]!).strategy.lead;
  const fam = familyOf(lead.model);
  // A custom model ("Your models") needs Spawn's own setup: the artifact agent starts on the family default.
  if (!fam) return { model: defaultModelFor('opus', settings?.models.versions), effort: lead.effort };
  return { model: lead.model.toLowerCase() === fam ? defaultModelFor(fam, settings?.models.versions) : lead.model, effort: lead.effort };
}

/**
 * The focus preset a new Claude Code conversation starts on (the start composer's Model preset): the one
 * picked, else the project's (`projectDefaults.presetId`), else Settings › Models' default, as Spawn picks
 * it; only presets the CLI can run (`availableStrategies`: no Routed without `--agents`), else the first it can.
 */
export function startPreset(settings: Settings | null, cli: CliInfo | null | undefined, presetId?: string): FocusPreset | undefined {
  const strategies = availableStrategies(cli);
  const offered = presetsOf(settings).filter((p) => strategies.includes(p.strategy.kind));
  const wanted = presetId ?? settings?.models.defaultPresetId ?? 'balanced';
  return offered.find((p) => p.id === wanted) ?? offered[0];
}

/** The strategy a new Claude Code conversation starts on: the preset's subagents (at the pinned versions), with `lead` as its lead. */
export function startStrategy(preset: FocusPreset, lead: ModelSlot, settings: Settings | null): ModelStrategy {
  return toStrategy(preset.strategy.kind, { ...applyVersions(slotsFromStrategy(preset.strategy), settings?.models.versions), lead });
}

/* ------------------------------------------------------------------ pickers */

function PresetPicker({ presetId, presets, onChange, disabled, describedBy }: { presetId: string; presets: readonly FocusPreset[]; onChange: (id: string) => void; disabled?: boolean; describedBy: string }) {
  return (
    <select aria-label="Model preset" aria-describedby={describedBy} title="How subagents are used: Settings › Models › Presets" value={presetId} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={SELECT}>
      {presets.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}

function ModePicker({ mode, modes, onChange, disabled }: { mode: PermissionMode; modes: readonly ModeChoice[]; onChange: (mode: PermissionMode) => void; disabled?: boolean }) {
  return (
    <select aria-label="Permission mode" value={mode} disabled={disabled} onChange={(e) => onChange(e.target.value as PermissionMode)} className={SELECT}>
      {modes.map((c) => (
        <option key={c.mode} value={c.mode} disabled={!!c.disabled} title={c.disabled?.reason}>
          {MODE_LABEL[c.mode]}
          {c.disabled ? ` (${c.disabled.hint})` : ''}
        </option>
      ))}
    </select>
  );
}

/* ------------------------------------------------------------------ feedback tray */

/** Whether a tray row can show its pin in the preview (a design element, or a doc block). */
const locatable = (pin: FeedbackPin) => Boolean(pin.selector) || pin.blockIndex !== undefined;

/**
 * A pin's marker, where it points, the quoted text and the comment (every row of the tray). Where it
 * points is a button that shows the pin in the preview (outlined and scrolled to); a pin whose element
 * the preview could not find on this version says so, with Re-pin and Remove.
 */
function PinSummary({ pin, muted, children, onShow, lost }: { pin: FeedbackPin; muted?: boolean; children?: ReactNode; onShow?: () => void; lost?: ReactNode }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'mt-px w-[18px] h-[18px] shrink-0 rounded-full text-[10.5px] font-semibold flex items-center justify-center',
          muted ? 'bg-raised text-ink-3 border border-line-3' : 'bg-accent text-on-accent',
        )}
      >
        {pin.n}
      </span>
      <div className="flex-1 min-w-0 flex flex-col gap-0.5 text-[12px]">
        {onShow ? (
          <button
            type="button"
            onClick={onShow}
            title="Show it in the preview"
            className="-mx-1 px-1 rounded-sm border-0 bg-transparent text-left font-mono text-[11px] text-ink-3 truncate hover:bg-raised hover:text-link focus-visible:text-link"
          >
            <span className="sr-only">Show comment {pin.n} in the preview: </span>
            {pinWhere(pin)}
          </button>
        ) : (
          <span className="font-mono text-[11px] text-ink-3 truncate" title={pinWhere(pin)}>
            <span className="sr-only">Comment {pin.n} on </span>
            {pinWhere(pin)}
          </span>
        )}
        {lost}
        {pin.text && (
          <span className="text-ink-3 truncate" title={pin.text}>
            &ldquo;{pin.text}&rdquo;
          </span>
        )}
        {children ?? <span className={cn('whitespace-pre-wrap break-words', muted ? 'text-ink-2' : 'text-ink')}>{pin.comment}</span>}
      </div>
    </>
  );
}

/** How long a row opened from its marker (or the place Answer went to) stays marked. */
const PIN_FLASH_MS = 2000;

const TRAY_LINK = 'h-6 touch:min-h-11 px-1.5 rounded-sm border-0 bg-transparent text-link text-[11.5px] hover:bg-raised';
const TRAY_GROUP = 'flex items-center gap-1.5 w-full touch:min-h-11 px-3 py-1.5 border-0 border-b border-line-2 bg-transparent text-left text-[11.5px] text-ink-3 hover:bg-raised';

/**
 * The Feedback tray (Point and comment). Pins not sent yet, ticked to go with Send N to agent; sent
 * ones stay, collapsed per version (Sent · v5); once the agent they went to saves a newer version they
 * ask Addressed in v6? with Resolve and Reopen (back to not sent); resolved ones hide behind Show N resolved.
 */
export function FeedbackTray({
  artifactId,
  kind,
  pins,
  versions = NO_VERSIONS,
  onSend,
  sending,
  disabledReason,
  onCompare,
}: {
  artifactId: string;
  kind: ArtifactKind;
  pins: readonly FeedbackPin[];
  /** The artifact's versions: a newer one by the agent the pins went to offers Resolve. */
  versions?: readonly ArtifactVersion[];
  onSend: () => void;
  sending: boolean;
  disabledReason?: string;
  /** Open the view's Compare on two versions (an addressed pin's sent version against the new one). */
  onCompare?: (from: number, to: number) => void;
}) {
  const titleId = useId();
  const reasonId = useId();
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [openSent, setOpenSent] = useState<ReadonlySet<number>>(() => new Set());
  const [showResolved, setShowResolved] = useState(false);
  const store = useArtifactFeedback.getState;
  const lost = useLostPins(artifactId);
  // A marker clicked in the preview: open its row (its Sent group too), scroll to it and mark it a moment.
  const focus = useArtifactFeedback((s) => (s.focus?.artifactId === artifactId && s.focus.from === 'marker' ? s.focus : null));
  const [flashed, setFlashed] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  useEffect(() => {
    if (!focus || focus.seq === shown.current) return;
    const pin = pins.find((p) => p.id === focus.id);
    if (!pin) return;
    shown.current = focus.seq;
    useArtifactFeedback.getState().clearFocus(focus.seq);
    const st = pinState(pin, versions);
    if (st.kind === 'sent') setOpenSent((prev) => (prev.has(st.version) ? prev : new Set([...prev, st.version])));
    if (st.kind === 'resolved') setShowResolved(true);
    setFlashed(pin.id);
  }, [focus, pins, versions]);
  useEffect(() => {
    if (!flashed) return;
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-pin-id]') ?? []).find((el) => el.dataset.pinId === flashed);
    row?.scrollIntoView?.({ block: 'nearest' });
    row?.focus({ preventScroll: true });
    const timer = setTimeout(() => setFlashed(null), PIN_FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashed, openSent, showResolved]);
  if (!pins.length) return null;
  const isLost = (p: FeedbackPin) => Boolean(p.selector) && (p.page ?? '') === lost.page && lost.ids.includes(p.id);
  const show = (p: FeedbackPin) => (locatable(p) ? () => store().focusPin(artifactId, p.id, 'tray') : undefined);
  const lostNote = (p: FeedbackPin) =>
    isLost(p) ? (
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-warn">
        <span>Element not found on this version.</span>
        <button
          type="button"
          aria-label={`Re-pin comment ${p.n}`}
          title="Turn Comment on and click the element this comment is about now"
          onClick={() => {
            store().setRepin({ artifactId, id: p.id });
          }}
          className={TRAY_LINK}
        >
          Re-pin
        </button>
        <button type="button" aria-label={`Remove comment ${p.n} (element not found)`} onClick={() => store().remove(artifactId, [p.id])} className={TRAY_LINK}>
          Remove
        </button>
      </span>
    ) : undefined;
  const rowClass = (p: FeedbackPin) => cn('flex items-start gap-2 px-3 py-2 border-b border-line-2 outline-none transition-colors', flashed === p.id && 'bg-selected');
  const rowProps = (p: FeedbackPin) => ({ 'data-pin-id': p.id, tabIndex: -1, className: rowClass(p) });
  const unsent: FeedbackPin[] = [];
  const addressed: Array<{ pin: FeedbackPin; sent: number; version: number }> = [];
  const sentBy = new Map<number, FeedbackPin[]>();
  const resolved: FeedbackPin[] = [];
  for (const p of pins) {
    const st = pinState(p, versions);
    if (st.kind === 'open') unsent.push(p);
    else if (st.kind === 'addressed') addressed.push({ pin: p, sent: st.sent, version: st.version });
    else if (st.kind === 'sent') sentBy.set(st.version, [...(sentBy.get(st.version) ?? []), p]);
    else resolved.push(p);
  }
  const sentGroups = [...sentBy].sort((a, b) => b[0] - a[0]);
  const count = unsent.filter((p) => p.checked && p.comment.trim()).length;
  const blocked = disabledReason ?? (count === 0 ? 'Tick at least one comment to send.' : undefined);
  const active = pins.length - resolved.length;
  const remove = (p: FeedbackPin) => <IconButton icon="close" size={28} iconSize={13} aria-label={`Remove comment ${p.n}`} onClick={() => store().remove(artifactId, [p.id])} />;
  const reopen = (p: FeedbackPin) => (
    <button type="button" aria-label={`Reopen comment ${p.n}`} title="Back to not sent, to send it again" onClick={() => {
        store().reopen(artifactId, [p.id]);
        trackArtifactPinReview(kind, 'reopen');
      }} className={TRAY_LINK}>
      Reopen
    </button>
  );
  return (
    <section aria-labelledby={titleId} className="flex flex-col rounded-lg border border-line-2 bg-card min-h-0">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-line-2">
        <h4 id={titleId} className="m-0 text-[12.5px] font-semibold text-ink">
          Feedback
        </h4>
        <span className="text-[11.5px] text-ink-3">{active ? plural(active, 'comment') : `${resolved.length} resolved`}</span>
        <span className="flex-1" />
        {unsent.length > 0 && (
          <>
            <Button size={28} variant="primary" onClick={onSend} disabled={!!blocked || sending} aria-describedby={blocked ? reasonId : undefined} title={blocked}>
              {sending ? 'Sending…' : `Send ${count} to agent`}
            </Button>
            {blocked && (
              <span id={reasonId} className="sr-only">
                {blocked}
              </span>
            )}
          </>
        )}
      </div>
      <div ref={list} className="max-h-[260px] overflow-auto">
        {unsent.length > 0 && (
          <ul aria-label="Not sent" className="m-0 p-0 list-none">
            {unsent.map((p) => (
              <li key={p.id} {...rowProps(p)}>
                <Checkbox checked={p.checked} onChange={(v) => store().update(artifactId, p.id, { checked: v })} label={<span className="sr-only">Send comment {p.n}</span>} className="mt-0.5" />
                <PinSummary pin={p} onShow={show(p)} lost={lostNote(p)}>
                  {editing?.id === p.id ? (
                    <div className="flex flex-col gap-1.5 mt-1">
                      <label className="sr-only" htmlFor={`${titleId}-${p.id}`}>
                        Edit comment {p.n}
                      </label>
                      <textarea
                        id={`${titleId}-${p.id}`}
                        rows={2}
                        maxLength={ARTIFACT_PIN_LIMITS.comment}
                        autoFocus
                        value={editing.text}
                        onChange={(e) => setEditing({ id: p.id, text: e.target.value })}
                        onKeyDown={(e) => {
                          if (isImeComposing(e)) return;
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditing(null);
                          } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                            // Ctrl/Cmd+Enter saves, as it adds a new comment.
                            e.preventDefault();
                            if (!editing.text.trim()) return;
                            store().update(artifactId, p.id, { comment: editing.text.trim() });
                            setEditing(null);
                          }
                        }}
                        className="resize-none rounded-md border border-line-3 bg-chrome text-ink text-[12px] px-2 py-1 outline-none focus:border-accent"
                      />
                      <div className="flex gap-1.5">
                        <Button
                          size={28}
                          variant="primary"
                          disabled={!editing.text.trim()}
                          onClick={() => {
                            store().update(artifactId, p.id, { comment: editing.text.trim() });
                            setEditing(null);
                          }}
                        >
                          Save
                        </Button>
                        <Button size={28} variant="ghost" onClick={() => setEditing(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : undefined}
                </PinSummary>
                {editing?.id !== p.id && (
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button type="button" aria-label={`Edit comment ${p.n}`} onClick={() => setEditing({ id: p.id, text: p.comment })} className={TRAY_LINK}>
                      Edit
                    </button>
                    {remove(p)}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {addressed.length > 1 && (
          <div className="flex items-center gap-1.5 px-3 py-1 border-b border-line-2 text-[11.5px] text-ink-3">
            <span className="flex-1">{addressed.length} comments may be addressed</span>
            <button
              type="button"
              title="Mark every one of them addressed"
              onClick={() => {
                store().resolve(artifactId, addressed.map((a) => a.pin.id));
                trackArtifactPinReview(kind, 'resolve_all');
              }}
              className={TRAY_LINK}
            >
              Resolve all
            </button>
          </div>
        )}
        {addressed.length > 0 && (
          <ul aria-label="Sent, a newer version landed" className="m-0 p-0 list-none">
            {addressed.map(({ pin: p, sent, version: v }) => (
              <li key={p.id} {...rowProps(p)}>
                <PinSummary pin={p} muted onShow={show(p)} lost={lostNote(p)} />
                <div className="flex flex-col items-end gap-0.5 shrink-0">
                  <span className="text-[11px] text-review whitespace-nowrap">Addressed in v{v}?</span>
                  <div className="flex items-center gap-0.5">
                    {onCompare && (
                      <button
                        type="button"
                        aria-label={`See what changed for comment ${p.n}: v${sent} to v${v}`}
                        title={`Compare v${sent}, when you sent it, with v${v}`}
                        onClick={() => {
                          onCompare(sent, v);
                          trackArtifactPinReview(kind, 'compare');
                        }}
                        className={TRAY_LINK}
                      >
                        Compare
                      </button>
                    )}
                    <button type="button" aria-label={`Resolve comment ${p.n}`} title={`v${v} addressed it`} onClick={() => {
                        store().resolve(artifactId, [p.id]);
                        trackArtifactPinReview(kind, 'resolve');
                      }} className={TRAY_LINK}>
                      Resolve
                    </button>
                    {reopen(p)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {sentGroups.map(([v, group]) => {
          const expanded = openSent.has(v);
          return (
            <div key={v}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setOpenSent((prev) => {
                  const next = new Set(prev);
                  if (expanded) next.delete(v);
                  else next.add(v);
                  return next;
                })}
                className={TRAY_GROUP}
              >
                <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} />
                <span>
                  Sent · v{v}
                </span>
                <span>({group.length})</span>
              </button>
              {expanded && (
                <ul aria-label={`Sent on v${v}`} className="m-0 p-0 list-none">
                  {group.map((p) => (
                    <li key={p.id} {...rowProps(p)}>
                      <PinSummary pin={p} muted onShow={show(p)} lost={lostNote(p)} />
                      <div className="flex items-center gap-0.5 shrink-0">{remove(p)}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
        {resolved.length > 0 && (
          <div>
            <button type="button" aria-expanded={showResolved} onClick={() => setShowResolved((x) => !x)} className={TRAY_GROUP}>
              <Icon name={showResolved ? 'chevron-down' : 'chevron-right'} size={12} />
              <span>{showResolved ? `Hide ${resolved.length} resolved` : `Show ${resolved.length} resolved`}</span>
            </button>
            {showResolved && (
              <ul aria-label="Resolved" className="m-0 p-0 list-none">
                {resolved.map((p) => (
                  <li key={p.id} {...rowProps(p)}>
                    <PinSummary pin={p} muted />
                    <div className="flex items-center gap-0.5 shrink-0">
                      {reopen(p)}
                      {remove(p)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ panel */

export interface AgentPanelProps {
  meta: ArtifactMeta;
  /** The version shown (the feedback message names it). */
  version: number;
  onCollapse: () => void;
  /** On a phone: the agent is what the screen shows, not the artifact. */
  shown?: boolean;
  /**
   * A board's Plan with an agent… (opens the board's PlanDialog). Given, the empty state of a board's
   * panel points whole features there, with its own button; other viewers leave it out.
   */
  onPlan?: () => void;
  /** A board's Research with an agent… (research.md): the intro's third paragraph, with the board as `from`. */
  onResearch?: () => void;
  /** The board shown (a board's panel only): names the column Plan adds cards to. */
  board?: KanbanBoard | null;
  /** The artifact's versions, newest first: History shows the ones each conversation wrote. */
  versions?: readonly ArtifactVersion[];
  /** Open the view's Compare on two versions (History's Compare); left out where there is none (boards). */
  onCompare?: (from: number, to: number) => void;
}

const NO_VERSIONS: readonly ArtifactVersion[] = [];

export function AgentPanel({
  meta,
  version,
  onCollapse,
  shown = true,
  onPlan,
  onResearch,
  board,
  versions = NO_VERSIONS,
  onCompare,
}: AgentPanelProps) {
  const { live, selected: agent, composing } = useArtifactAgent(meta.id);
  // An ended conversation opened from History (read-only until continued).
  const [viewing, setViewing] = useState<string | null>(null);
  const earlier = useArchive((s) => (viewing ? s.byId[viewing] : undefined));
  const past = earlier?.archived && earlier.artifactId === meta.id ? earlier : undefined;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [ending, setEnding] = useState<AgentSummary | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  // Continued (live again) or deleted: back to the live conversations, and never shown again on its own.
  useEffect(() => {
    if (viewing && !past) setViewing(null);
  }, [viewing, past]);
  // Go to the question (Answer): the asking conversation is selected already (feedbackStore `goToQuestion`);
  // leave what covers it. AgentSession handles the ask once it is on screen; one that ended meanwhile drops it.
  const question = useArtifactFeedback((s) => (s.question?.artifactId === meta.id ? s.question : null));
  useEffect(() => {
    if (!question) return;
    setViewing(null);
    setHistoryOpen(false);
    if (!live.some((a) => a.id === question.agentId)) useArtifactFeedback.getState().clearQuestion(question.seq);
  }, [question, live]);
  const closeHistory = useCallback(() => {
    setHistoryOpen(false);
    requestAnimationFrame(() => buttonRef.current?.focus());
  }, []);
  const history: HistoryControl = {
    open: historyOpen,
    toggle: () => (historyOpen ? closeHistory() : setHistoryOpen(true)),
    buttonRef,
    listId,
  };
  const tabs = useMemo(() => conversationTabs(live), [live]);
  // Arrow keys on a tab switch conversations: the selected one's view (and the switcher in it) mounts
  // anew, so the new tab takes the focus once it is there.
  const focusTab = useRef(false);
  const select = (id: string) => {
    selectConversation(meta.id, id);
    setViewing(null);
  };
  const switchBy = (step: 1 | -1) => {
    const next = adjacentConversation(tabs, past || composing ? undefined : agent?.id, step);
    if (!next) return false;
    select(next.id);
    return undefined;
  };
  useKeymapScope('artifact-agent-panel', {
    'artifacts.agentHistory': () => history.toggle(),
    'artifacts.agentPrevConversation': () => switchBy(-1),
    'artifacts.agentNextConversation': () => switchBy(1),
  });
  const open = (a: AgentSummary) => {
    if (a.archived) setViewing(a.id);
    else select(a.id);
    setHistoryOpen(false);
  };
  const end = (a: AgentSummary) =>
    isAgentWorking(a.status) ? setEnding(a) : void endArtifactConversation(a);
  const full = live.length >= MAX_LIVE_ARTIFACT_CONVERSATIONS;
  const switcher = tabs.length ? (
    <ConversationSwitcher
      tabs={tabs}
      selectedId={past ? undefined : composing ? NEW_CONVERSATION : agent?.id}
      onSelect={select}
      onNew={() => select(NEW_CONVERSATION)}
      onEnd={end}
      focusTab={focusTab}
      {...(full ? { full: artifactConversationCapMessage(conversationToEnd(live)?.title) } : {})}
    />
  ) : null;
  return (
    <PanelHeaderExtra.Provider value={meta.kind === 'design' ? <DesignRulesBar meta={meta} /> : null}>
    <ResizableAside part={{ shown }} panel={PANELS.artifactsAgent} aria-label="Agent" className="@container relative phone:absolute min-h-0 flex flex-col bg-panel border-r border-line box-border">
      {past ? (
        <PastConversation
          key={past.id}
          agent={past}
          live={live}
          onBack={() => setViewing(null)}
          onCollapse={onCollapse}
          history={history}
          switcher={switcher}
        />
      ) : agent ? (
        <AgentSession
          key={agent.id}
          agent={agent}
          meta={meta}
          version={version}
          versions={versions}
          onCollapse={onCollapse}
          history={history}
          switcher={switcher}
          question={question?.agentId === agent.id && !historyOpen ? question : null}
          {...(onCompare ? { onCompare } : {})}
        />
      ) : (
        <StartAgent
          key={meta.id}
          meta={meta}
          version={version}
          versions={versions}
          onCollapse={onCollapse}
          history={history}
          switcher={switcher}
          onStarted={(a) => select(a.id)}
          {...(onCompare ? { onCompare } : {})}
          {...(onPlan ? { plan: { onPlan, board: board ?? null, ...(onResearch ? { onResearch } : {}) } } : {})}
        />
      )}
      {historyOpen && (
        <HistoryList meta={meta} id={listId} versions={versions} current={past?.id ?? agent?.id} onOpen={open} onClose={closeHistory} {...(onCompare ? { onCompare } : {})} />
      )}
      <StopFirstDialog
        open={ending !== null}
        title={ending?.title ?? ''}
        action="end the conversation"
        onCancel={() => setEnding(null)}
        onConfirm={() => {
          const a = ending;
          setEnding(null);
          if (a) void endArtifactConversation(a);
        }}
      />
    </ResizableAside>
    </PanelHeaderExtra.Provider>
  );
}

/**
 * The switcher under the panel header (one row): the live conversations as an ARIA tablist (oldest at
 * the left; ← / → / Home / End move between tabs, as do Ctrl/Cmd+Alt+← / → from anywhere in the view),
 * a "New conversation" tab while one is being written (no ×) and New conversation (disabled at the
 * cap, saying which one to end). A tab shows the conversation's title and status dot; one that waits
 * for a permission or an answer while another is selected carries the needs-you mark. Each live tab
 * ends like a Files tab closes: its × (always shown on the selected tab and by touch, on hover or focus on the
 * others; not in the arrow-key ring) or a middle click, both through `onEnd` (Stop first while it
 * works, else at once with Undo).
 */
function ConversationSwitcher({
  tabs,
  selectedId,
  onSelect,
  onNew,
  onEnd,
  focusTab,
  full,
}: {
  tabs: readonly AgentSummary[];
  /** Set when a tab's arrow key switched: the selected tab takes the focus on mount. */
  focusTab: { current: boolean };
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  onNew: () => void;
  onEnd: (agent: AgentSummary) => void;
  /** At the cap: why New conversation is off. */
  full?: string;
}) {
  const prevKeys = useShortcutLabel('artifacts.agentPrevConversation');
  const nextKeys = useShortcutLabel('artifacts.agentNextConversation');
  const switchHint = prevKeys && nextKeys ? ` (${prevKeys} / ${nextKeys} to switch)` : '';
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const composing = selectedId === NEW_CONVERSATION;
  const ids = [...tabs.map((a) => a.id), ...(composing ? [NEW_CONVERSATION] : [])];
  useEffect(() => {
    if (!focusTab.current) return;
    focusTab.current = false;
    refs.current[Math.max(0, ids.indexOf(selectedId ?? ''))]?.focus();
    // On mount only: the switcher of the newly selected conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // By touch the tabs keep their width and scroll: the selected one is in view. Only their own box scrolls.
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tab = refs.current[ids.indexOf(selectedId ?? '')];
    if (!list.current || !tab || !isTouch()) return;
    const [b, t] = [list.current.getBoundingClientRect(), tab.getBoundingClientRect()];
    if (t.right > b.right) list.current.scrollLeft += t.right - b.right;
    else if (t.left < b.left) list.current.scrollLeft -= b.left - t.left;
    // A new choice scrolls, not each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = refs.current.findIndex((b) => b !== null && b === e.target);
    if (at < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (at + 1) % ids.length;
    else if (e.key === 'ArrowLeft') next = (at - 1 + ids.length) % ids.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = ids.length - 1;
    if (next < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    refs.current[next]?.focus();
    if (ids[next] === selectedId) return;
    focusTab.current = true;
    onSelect(ids[next]!);
  };
  return (
    <div className="flex items-center gap-1 h-9 touch:h-12 px-2 border-b border-line shrink-0 min-w-0">
      <div
        ref={list}
        role="tablist"
        aria-label="Conversations"
        onKeyDown={onKeyDown}
        className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto"
      >
        {tabs.map((a, i) => {
          const isSelected = a.id === selectedId;
          const waits = artifactAgentWaits(a);
          const status = agentStatusMeta(a.status).label;
          return (
            <div
              key={a.id}
              className={cn(
                'group flex items-center min-w-0 max-w-[200px] h-7 touch:h-11 rounded-md shrink touch:shrink-0',
                isSelected ? 'bg-selected' : 'hover:bg-raised',
              )}
              // Middle click ends the conversation, as it closes a Files tab (mousedown is cancelled
              // so it does not start autoscroll).
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                onEnd(a);
              }}
            >
              <button
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected || (!selectedId && i === tabs.length - 1) ? 0 : -1}
                title={`${a.title}: ${status}${waits && !isSelected ? ', needs you' : ''}${switchHint}`}
                onClick={() => onSelect(a.id)}
                className={cn(
                  'flex items-center gap-1.5 min-w-0 h-7 touch:h-11 pl-2 pr-1 rounded-md border-0 bg-transparent text-[12px] shrink',
                  isSelected ? 'text-ink' : 'text-ink-3 group-hover:text-ink-2',
                  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                )}
              >
                <StatusDot status={a.status} size={7} />
                <span className="truncate">{a.title}</span>
                <span className="sr-only">
                  , {status}
                  {waits && !isSelected ? ', needs you' : ''}
                </span>
                {waits && !isSelected && (
                  <span
                    aria-hidden="true"
                    data-testid="conversation-needs-you"
                    className="shrink-0 h-4 px-1 rounded-full bg-warn text-ground text-[10px] leading-4 font-semibold"
                  >
                    !
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={`End ${a.title}`}
                title={
                  isAgentWorking(a.status)
                    ? 'End conversation: stops its turn first. It goes to History; you can continue it later.'
                    : 'End conversation: it goes to History; you can continue it later.'
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onEnd(a);
                }}
                className={cn(
                  'shrink-0 w-5 h-5 mr-1 touch:w-11 touch:h-11 touch:mr-0 touch:text-[18px] rounded-xs border-0 bg-transparent text-ink-3 text-[13px] leading-none cursor-pointer hover:bg-raised hover:text-ink',
                  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                  isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100 touch:opacity-100',
                )}
              >
                ×
              </button>
            </div>
          );
        })}
        {composing && (
          <button
            ref={(el) => {
              refs.current[tabs.length] = el;
            }}
            type="button"
            role="tab"
            aria-selected
            tabIndex={0}
            title={`A new conversation: your first message starts it${switchHint}`}
            className="flex items-center gap-1.5 shrink-0 h-7 touch:h-11 px-2 rounded-md border-0 bg-selected text-ink text-[12px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Icon name="plus" size={12} />
            New conversation
          </button>
        )}
      </div>
      <IconButton
        icon="plus"
        aria-label="New conversation"
        title={full ?? 'New conversation: starts another one alongside; the others keep going.'}
        disabled={full !== undefined || composing}
        onClick={onNew}
      />
    </div>
  );
}

/**
 * Work an earlier agent left uncommitted in a repo artifact (it was archived, or New conversation):
 * Commit stays offered without a live agent.
 */
function UncommittedWork({ meta }: { meta: ArtifactMeta }) {
  const { state } = useArtifactRepoState(meta.id, meta.projectId);
  const text = repoStateText(state);
  if (!state?.changes || !text) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
      <span>{text}</span>
      <CommitArtifactButton size={28} artifactId={meta.id} title={meta.title} state={state} />
    </div>
  );
}

/** The collapsed panel: a strip with the show button and the agent's status dot. */
export function AgentPanelStrip({ meta, onExpand }: { meta: ArtifactMeta; onExpand: () => void }) {
  const { live, selected } = useArtifactAgent(meta.id);
  // One that waits for you shows first: the strip is all there is of the panel.
  const agent = live.find(artifactAgentWaits) ?? selected;
  const pins = unsentPins(usePins(meta.id));
  return (
    <div className="w-10 shrink-0 flex flex-col items-center gap-2 py-2 bg-panel border-r border-line">
      <IconButton icon="chevron-right" aria-label="Show the agent panel" title="Show the agent panel" onClick={onExpand} />
      {agent && (
        <span className="flex items-center justify-center" title={`Agent: ${agentStatusMeta(agent.status).label}`}>
          <StatusDot status={agent.status} size={8} />
          <span className="sr-only">Agent: {agentStatusMeta(agent.status).label}</span>
        </span>
      )}
      {pins.length > 0 && (
        <span className="text-[10.5px] text-ink-3" title={`${plural(pins.length, 'comment')} not sent`}>
          {pins.length}
        </span>
      )}
    </div>
  );
}

/** A row under every view's header (a design's Design rules), set by AgentPanel. */
const PanelHeaderExtra = createContext<ReactNode>(null);

function PanelHeader({
  children,
  onCollapse,
  history,
  switcher,
}: {
  children?: ReactNode;
  onCollapse: () => void;
  history: HistoryControl;
  switcher?: ReactNode;
}) {
  const extra = useContext(PanelHeaderExtra);
  return (
    <>
      <div className="flex items-center gap-2 h-11 px-3 border-b border-line shrink-0 min-w-0">
        <h3 className="m-0 text-[13px] font-semibold text-ink shrink-0">Agent</h3>
        {children}
        <span className="flex-1" />
        <HistoryButton control={history} />
        <IconButton
          icon="chevron-left"
          aria-label="Hide the agent panel"
          title="Hide the agent panel"
          className="phone:hidden"
          onClick={onCollapse}
        />
      </div>
      {extra}
      {switcher}
    </>
  );
}

/** The transcript rows of one conversation (Focus's own model), live or ended. */
function useConversationRows(agent: AgentSummary) {
  useTranscriptHistory(agent.id);
  const events = useFocusHistory((s) => s.events);
  const hasMore = useFocusHistory((s) => s.hasMore);
  const loading = useFocusHistory((s) => s.loading);
  const now = useNow();
  const subs = useMemo(() => Object.fromEntries(agent.subagents.map((s) => [s.id, s])) as Record<string, SubagentInfo>, [agent.subagents]);
  const subEvents = useMemo(() => groupByParent(events), [events]);
  const leadEvents = useMemo(() => eventsFor(events), [events]);
  const rows = useMemo(() => buildRows(leadEvents), [leadEvents]);
  const pendingToolUseId = agent.archived ? undefined : agent.pendingPermission?.toolUseId;
  const vaultWaits = !agent.archived && vaultCallWaits(agent);
  const autoBlockedToolUseId = agent.autoBlocked?.last.toolUseId;
  const ctx = useMemo<RowContext>(
    () => ({
      agentId: agent.id,
      subagents: agent.subagents.length ? subs : EMPTY_SUBS,
      subEvents,
      pendingToolUseId,
      waitsForVault: vaultWaits,
      autoBlockedToolUseId,
      now,
      onOpenSubagent: (id) => navigate('focus', { agentId: agent.id, subagentId: id }),
      onOpenReview: () => navigate('review', { agentId: agent.id }),
    }),
    [agent.id, agent.subagents.length, subs, subEvents, pendingToolUseId, vaultWaits, autoBlockedToolUseId, now],
  );
  return { rows, ctx, hasMore, loading, leadEvents };
}

/** Send the checked pins (and the composer's text) as one message; shared by both panel states. */
function useFeedbackSend(meta: ArtifactMeta, version: number) {
  const pins = usePins(meta.id);
  const message = (text: string) => {
    const checked = unsentPins(pins).filter((p) => p.checked && p.comment.trim());
    return { checked, text: buildFeedbackMessage({ title: meta.title, version, pins: checked, text }) };
  };
  return { pins, message };
}

/** The accent outline round the place Answer went to, for a moment (the composer shows no focus of its own). */
const ANSWER_MARK = 'outline-2 outline-solid outline-accent';

/**
 * Handle a "go to the question" ask once this conversation is on screen: jump the transcript to its latest
 * message (`jump`, part of the Transcript's `resetKey`) and focus where the answer goes, marked for a moment.
 * - A question form: its first control (focusing a radio does not pick it).
 * - Any other permission or a plan: the prompt itself, never one of its buttons, so a stray Enter approves nothing.
 * - Nothing pending (the turn ended with a question in plain text): the composer, its draft kept.
 */
function useGoToQuestion(question: QuestionRequest | null, pending: AgentSummary['pendingPermission']) {
  const promptBox = useRef<HTMLDivElement>(null);
  const composerBox = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState(0);
  const [mark, setMark] = useState<{ seq: number; at: 'prompt' | 'composer' } | null>(null);
  useEffect(() => {
    if (!question) return;
    useArtifactFeedback.getState().clearQuestion(question.seq);
    let target: HTMLElement | null | undefined;
    if (!pending) target = composerBox.current?.querySelector('textarea');
    else if (askedQuestions(pending)) target = promptBox.current?.querySelector<HTMLElement>('fieldset input');
    else {
      target = promptBox.current?.querySelector<HTMLElement>('[role="group"]');
      // Focusable from here only: in Focus the prompt stays as it is.
      if (target) target.tabIndex = -1;
    }
    target?.focus();
    setJump(question.seq);
    setMark({ seq: question.seq, at: pending ? 'prompt' : 'composer' });
  }, [question, pending]);
  useEffect(() => {
    if (!mark) return;
    const timer = setTimeout(() => setMark(null), PIN_FLASH_MS);
    return () => clearTimeout(timer);
  }, [mark]);
  return { promptBox, composerBox, jump, marked: mark?.at };
}

/**
 * A conversation on a phone: one column that scrolls, what the agent asks above the message box, and that box in view at
 * the lower edge. Elsewhere the first two boxes draw nothing (`contents`), so the panel is what it was.
 */
const PHONE_COLUMN = 'contents phone:flex phone:flex-1 phone:min-h-0 phone:flex-col phone:overflow-x-hidden phone:overflow-y-auto phone:scroll-pb-28';
const PHONE_ASKS = 'contents phone:flex phone:shrink-0 phone:flex-col phone:gap-2 phone:px-2 phone:pt-1 phone:pb-1';
const PHONE_DOCK = 'phone:sticky phone:bottom-0 phone:z-20 phone:shrink-0 phone:rounded-none phone:bg-panel phone:px-2 phone:pt-1 phone:pb-2';

function AgentSession({
  agent,
  meta,
  version,
  versions,
  onCollapse,
  history,
  switcher,
  question,
  onCompare,
}: {
  agent: AgentSummary;
  meta: ArtifactMeta;
  version: number;
  versions: readonly ArtifactVersion[];
  onCollapse: () => void;
  history: HistoryControl;
  switcher: ReactNode;
  /** Go to this conversation's question (Answer), once. */
  question: QuestionRequest | null;
  onCompare?: (from: number, to: number) => void;
}) {
  const { rows, ctx, hasMore, loading, leadEvents } = useConversationRows(agent);
  const warnAt = useSettings((s) => s.settings?.agents.contextWarnAt);
  const dangerAt = useSettings((s) => s.settings?.agents.contextSuggestCompactAt);
  const projects = useProjects((s) => s.list);
  const projectName = projects.find((p) => p.id === agent.projectId)?.name ?? agent.projectId;
  const research = isResearch(meta);
  const { modes, opts: modeOpts } = useModeChoices(agent, agent.provider ?? 'claude', research);
  const [compactOpen, setCompactOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const hintId = useId();
  const { pins, message } = useFeedbackSend(meta, version);

  const commands = useMemo(() => reportedSlashCommands(leadEvents) ?? [...DEFAULT_SLASH_COMMANDS], [leadEvents]);
  const pending = agent.pendingPermission;
  const { promptBox, composerBox, jump, marked } = useGoToQuestion(question, pending);

  const setMode = useCallback((mode: PermissionMode) => void oide.invoke('agents.setMode', { agentId: agent.id, mode }).catch(fail), [agent.id]);
  const setModel = (slot: ModelSlot) =>
    void oide.invoke('agents.setModel', { agentId: agent.id, model: slot.model, ...(slot.effort ? { effort: slot.effort } : {}) }).then(
      () => toast(`${agent.provider === 'antigravity' || agent.provider === 'codex' ? slot.model : modelFamily(slot.model)}${slot.effort ? ` (${slot.effort})` : ''} from the next message.`, 'info'),
      fail,
    );
  const doCompact = () => {
    setCompactOpen(false);
    oide.invoke('agents.compact', { agentId: agent.id }).then(() => toast(`Sent /compact to ${agent.title}. Compacting…`, 'info'), fail);
  };
  const working = isAgentWorking(agent.status);
  // A repo artifact's changes are uncommitted files in the project folder until the user commits them.
  const repo = useArtifactRepoState(meta.id, agent.projectId, meta.location === 'repo');
  const used = contextFraction(agent.contextUsed, agent.contextWindow);

  const sendFeedback = async () => {
    const typed = getDraft(agent.id).trim();
    const { checked, text } = message(typed);
    if (!checked.length || sending) return;
    setSending(true);
    try {
      await oide.invoke('agents.send', { agentId: agent.id, message: { kind: 'text', text } });
      useArtifactFeedback.getState().markSent(meta.id, checked.map((p) => p.id), { version, agentId: agent.id });
      if (typed) clearDraft(agent.id, true);
      trackArtifactAgentMessage(meta.kind, checked.length, typed !== '');
    } catch (err) {
      fail(err);
    } finally {
      setSending(false);
    }
  };
  const exploreVariations = () => {
    const { text, select } = variationsPrompt(meta.entry, getDraft(agent.id));
    setDraft(agent.id, text, true);
    selectInComposer(composerBox.current?.querySelector('textarea'), select);
    trackArtifactVariants('requested', VARIATIONS_ASKED);
  };
  const onSent = (m: UserMessage) => trackArtifactAgentMessage(meta.kind, 0, m.kind === 'text' || m.kind === 'command' || (m.kind === 'artifact' && !!m.note));

  const sessionBox = useRef<HTMLDivElement>(null);
  const asksBox = useRef<HTMLDivElement>(null);
  usePhoneDock({ session: sessionBox, asks: asksBox, dock: composerBox, askId: pending?.requestId ?? (waitsForVault(agent) ? 'vault' : undefined) });

  return (
    <div ref={sessionBox} className={PHONE_COLUMN}>
      <PanelHeader onCollapse={onCollapse} history={history} switcher={switcher}>
        <StatusLabel status={agent.status} className="text-[11.5px] min-w-0 truncate" />
        <span className="flex-1" />
        <IconButton
          icon="external-link"
          aria-label="Open in Focus"
          title="Open in Focus"
          onClick={() => navigate('focus', { agentId: agent.id })}
        />
      </PanelHeader>
      <div role="group" aria-label="Agent settings" className="flex flex-wrap phone:flex-nowrap phone:overflow-x-auto phone:*:shrink-0 items-center gap-1.5 px-3 py-2 phone:py-0.5 border-b border-line shrink-0">
        <ContextRingButton
          variant="header"
          used={used}
          warnAt={warnAt}
          dangerAt={dangerAt}
          tooltip={contextTooltip({ used: agent.contextUsed, window: agent.contextWindow, baseline: agent.contextBaseline, suffix: 'click to /compact this session' })}
          onClick={() => setCompactOpen(true)}
          className="!h-7 shrink-0"
        />
        <ModelPickers provider={agent.provider ?? 'claude'} started={Boolean(agent.sessionId)} slot={{ model: agent.model, ...(agent.effort ? { effort: agent.effort } : {}) }} onChange={setModel} hintId={hintId} />
        <ModePicker mode={agent.mode} modes={modes} onChange={(m) => m !== agent.mode && setMode(m)} />
        {working && (
          <Button size={28} variant="danger" className="!h-7" onClick={() => void oide.invoke('agents.stop', { agentId: agent.id }).catch(fail)}>
            Stop
          </Button>
        )}
        <CommitArtifactButton size={28} artifactId={meta.id} agentId={agent.id} title={meta.title} state={repo.state} disabled={working} />
        <span id={hintId} className="sr-only">
          {MODEL_HINT}
        </span>
      </div>
      <Transcript
        rows={rows}
        ctx={ctx}
        resetKey={`${agent.id}:${jump}`}
        hasMore={hasMore}
        loading={loading}
        onLoadOlder={() => void loadOlder()}
        footer={<Streaming agentId={agent.id} />}
        label="Agent transcript"
      />
      <div className="flex flex-col gap-2 px-3 pb-3 pt-1 shrink-0 phone:contents">
        <div ref={asksBox} className={PHONE_ASKS}>
        {pending && (
          <div ref={promptBox} data-marked={marked === 'prompt' || undefined} className={cn('rounded-xl', marked === 'prompt' && ANSWER_MARK)}>
            <PermissionPrompt agentId={agent.id} request={pending} projectName={projectName} />
          </div>
        )}
        {!pending && waitsForVault(agent) && <VaultCard agent={agent} onAnswered={() => composerBox.current?.querySelector('textarea')?.focus()} />}
        {!pending && <AutoBlockedBanner agent={agent} surface="artifact_panel" />}
        <FeedbackTray artifactId={meta.id} kind={meta.kind} pins={pins} versions={versions} onSend={() => void sendFeedback()} sending={sending} {...(onCompare ? { onCompare } : {})} />
        {meta.kind === 'design' && <ExploreVariationsButton onClick={exploreVariations} />}
        </div>
        <div ref={composerBox} data-marked={marked === 'composer' || undefined} className={cn('rounded-xl', PHONE_DOCK, marked === 'composer' && ANSWER_MARK)}>
        <Composer
          compact
          agentId={agent.id}
          projectId={agent.projectId}
          placeholder={research ? RESEARCH_PLACEHOLDER : 'Tell the agent what to change, or type / for commands'}
          commands={commands}
          onCompact={() => setCompactOpen(true)}
          onCycleMode={() => setMode(nextMode(agent.mode, modeOpts))}
          onSent={onSent}
        />
        </div>
      </div>
      <CompactDialog
        open={compactOpen}
        agentName={agent.title}
        used={used}
        warnAt={warnAt}
        dangerAt={dangerAt}
        onCancel={() => setCompactOpen(false)}
        onConfirm={doCompact}
      />
    </div>
  );
}

/**
 * An ended conversation opened from History: its transcript, read-only, and Continue this conversation
 * (`agents.unarchive`; the CLI resumes its session in the same scratch folder). It comes back as a tab
 * alongside the live ones; at the cap, one of them must end first.
 */
function PastConversation({
  agent,
  live,
  onBack,
  onCollapse,
  history,
  switcher,
}: {
  agent: AgentSummary;
  live: readonly AgentSummary[];
  onBack: () => void;
  onCollapse: () => void;
  history: HistoryControl;
  switcher: ReactNode;
}) {
  const { rows, ctx, hasMore, loading } = useConversationRows(agent);
  const [busy, setBusy] = useState(false);
  const now = useNow();
  const doContinue = async () => {
    setBusy(true);
    const back = await continueConversation(agent.id);
    setBusy(false);
    if (back) onBack();
  };
  const ended = agent.archived?.at ?? agent.updatedAt;
  const full =
    live.length >= MAX_LIVE_ARTIFACT_CONVERSATIONS
      ? artifactConversationCapMessage(conversationToEnd(live)?.title)
      : undefined;
  return (
    <>
      <PanelHeader onCollapse={onCollapse} history={history} switcher={switcher}>
        <span className="text-[11.5px] text-ink-3 truncate">Ended {relativeTime(ended, now)}</span>
        <span className="flex-1" />
        <Button
          size={28}
          variant="ghost"
          icon="chevron-left"
          onClick={onBack}
          title={live.length ? 'Back to the live conversations' : 'Back to a new conversation'}
        >
          Back
        </Button>
      </PanelHeader>
      <div className="px-3 py-2 border-b border-line shrink-0 min-w-0">
        <h4 className="m-0 text-[12.5px] font-semibold text-ink truncate" title={agent.title}>
          {agent.title}
        </h4>
        <p className="m-0 text-[11.5px] text-ink-3">An earlier conversation, read-only.</p>
      </div>
      <Transcript rows={rows} ctx={ctx} resetKey={agent.id} hasMore={hasMore} loading={loading} onLoadOlder={() => void loadOlder()} label="Earlier conversation transcript" />
      <div className="flex flex-col gap-2 px-3 pb-3 pt-2 shrink-0 border-t border-line">
        <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">
          {full ??
            (live.length
              ? 'Continue it to send it messages. It comes back as a tab next to the live conversations, which keep going.'
              : 'Continue it to send it messages; it picks up where it left off.')}
        </p>
        <Button
          size={32}
          variant="primary"
          disabled={busy || full !== undefined}
          onClick={() => void doContinue()}
        >
          {busy ? 'Continuing…' : 'Continue this conversation'}
        </Button>
      </div>
    </>
  );
}

/**
 * Why a board's Plan with an agent… can't run (the checks PlanDialog makes), or undefined when it can.
 */
function boardPlanBlocked(meta: ArtifactMeta, board: KanbanBoard | null): string | undefined {
  if (!meta.projectId) return 'This board belongs to no project, so there is no code to read. Create the board in a project to plan with an agent.';
  if (!board) return 'The board is still loading.';
  if (!boardPlanColumn(board)) return 'Every column is the queue or done. Add a column for proposed cards first (Columns and properties).';
  return undefined;
}

/**
 * A board's empty state: whole features go to Plan with an agent… (it reads the project and adds
 * cards to the plan column only), open questions to Research with an agent… (a record, not cards);
 * the chat is for small changes to the board itself.
 */
function BoardIntro({ meta, board, onPlan, onResearch }: { meta: ArtifactMeta; board: KanbanBoard | null; onPlan: () => void; onResearch?: () => void }) {
  const column = board ? boardPlanColumn(board) : undefined;
  const blocked = boardPlanBlocked(meta, board);
  return (
    <>
      <div className="flex flex-col items-start gap-2">
        <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">
          Planning a new feature, fix or improvement? Use <strong className="text-ink-2 font-semibold">Plan with an agent…</strong>: it reads the project and adds cards to{' '}
          {column ? <strong className="text-ink-2 font-semibold">{column.name}</strong> : 'the first column'} with acceptance criteria, priority, effort and blockers.
        </p>
        <Button size={28} icon="agents" onClick={onPlan} disabled={blocked !== undefined} title={blocked}>
          Plan with an agent…
        </Button>
      </div>
      {onResearch && (
        <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">
          Not sure yet what to build?{' '}
          <button type="button" onClick={onResearch} className="p-0 border-0 bg-transparent text-link font-semibold text-[12px] cursor-pointer hover:underline focus-visible:underline">
            Research with an agent…
          </button>{' '}
          studies the question first and keeps what it finds in a record, not in cards.
        </p>
      )}
      <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">For small changes to this board (add, edit, sort or close cards, or change the columns and properties), type below.</p>
    </>
  );
}

/** No agent yet: intro, mode / model / effort and the first message (`artifacts.startAgent`). */
function StartAgent({
  meta,
  version,
  versions,
  onCollapse,
  plan,
  history,
  switcher,
  onStarted,
  onCompare,
}: {
  meta: ArtifactMeta;
  version: number;
  versions: readonly ArtifactVersion[];
  onCollapse: () => void;
  history: HistoryControl;
  plan?: { onPlan: () => void; board: KanbanBoard | null; onResearch?: () => void };
  /** The live conversations' switcher: New conversation was chosen next to them. */
  switcher: ReactNode;
  /** The new conversation started: the panel selects it. */
  onStarted: (agent: AgentSummary) => void;
  onCompare?: (from: number, to: number) => void;
}) {
  const settings = useSettings((s) => s.settings);
  const projects = useProjects((s) => s.list);
  const agyFound = useAgy((s) => Boolean(s.info?.found));
  const codexFound = useCodex((s) => Boolean(s.info?.found) && s.info?.signedIn !== 'no');
  const [providerPick, setProviderPick] = useState<AgentProvider | null>(null);
  // Settings › Agents › Agent CLI for new agents, when that CLI was found (ADR 0030, ADR 0040).
  // A research record's conversations are research agents: Claude Code only, never Bypass (main refuses both, ADR 0056).
  const research = isResearch(meta);
  const preferred = settings?.spawn.defaultProvider;
  const provider: AgentProvider = research ? 'claude' : (providerPick ?? (preferred === 'antigravity' && agyFound ? 'antigravity' : preferred === 'codex' && codexFound ? 'codex' : 'claude'));
  const agyStart = provider === 'antigravity';
  const codexStart = provider === 'codex';
  const { modes } = useModeChoices(undefined, provider, research);
  const [projectDefaults, setProjectDefaults] = useState<{ defaultMode: PermissionMode; presetId: string; projectMode?: PermissionMode } | null>(null);
  const [mode, setModeState] = useState<PermissionMode | null>(null);
  const [slot, setSlot] = useState<ModelSlot | null>(null);
  // Claude Code: the focus preset (lead and subagents) picked, else the project's.
  const cli = useCli((s) => s.info);
  const [presetPick, setPresetPick] = useState<string | null>(null);
  // The first message typed so far (text and attachments) comes back after leaving the artifact or the screen.
  const [kept] = useState(() => getFirstMessageDraft(meta.id));
  const [text, setText] = useState(kept?.text ?? '');
  const [busy, setBusy] = useState<'text' | 'feedback' | null>(null);
  const [askProject, setAskProject] = useState<{ text: string; pins: string[]; hasText: boolean } | null>(null);
  const [projectId, setProjectId] = useState('');
  const atts = useAttachments({ disabled: busy !== null, ...(kept ? { initial: kept } : {}) });
  // Attach artifact: other artifacts of the project, handed to the agent with the first message (`context`).
  const [artifacts, setArtifacts] = useState<readonly ArtifactMeta[]>(() => kept?.artifacts ?? []);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerId = useId();
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const excludeIds = useMemo(() => [meta.id, ...artifacts.map((a) => a.id)], [meta.id, artifacts]);
  useEffect(
    () => setFirstMessageDraft(meta.id, { text, items: atts.items, sketches: atts.sketches, artifacts }),
    [meta.id, text, atts.items, atts.sketches, artifacts],
  );
  const inputId = useId();
  const hintId = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const { pins, message } = useFeedbackSend(meta, version);

  // The project's own defaults (its .oide/config.json under trust), as Spawn uses them.
  useEffect(() => {
    if (!meta.projectId) return;
    let on = true;
    void invokeOr('settings.forProject', { projectId: meta.projectId }, null).then(
      (d) => on && d && setProjectDefaults({ defaultMode: d.defaultMode, presetId: d.presetId, ...(d.projectMode ? { projectMode: d.projectMode } : {}) }),
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [meta.projectId]);

  const allowed = (m: PermissionMode) => modes.some((c) => c.mode === m && !c.disabled);
  // Claude Code: the project's effective default; Antigravity: the project's own mode, else Settings › Antigravity's.
  const wantedMode =
    (agyStart
      ? (projectDefaults?.projectMode ?? settings?.antigravity.defaultMode)
      : codexStart
        ? (projectDefaults?.projectMode ?? settings?.codex.defaultMode)
        : (projectDefaults?.defaultMode ?? settings?.claude.defaultMode)) ?? (codexStart ? 'acceptEdits' : 'auto');
  // Codex falls back to Edit automatically, never Auto (ADR 0040).
  const fallbackMode: PermissionMode = codexStart ? 'acceptEdits' : 'auto';
  const effectiveMode: PermissionMode = mode ?? (allowed(wantedMode) ? wantedMode : allowed(fallbackMode) ? fallbackMode : 'default');
  const preset = provider === 'claude' ? startPreset(settings, cli, presetPick ?? projectDefaults?.presetId) : undefined;
  const effectiveSlot =
    slot ?? (agyStart ? { model: settings?.antigravity.defaultModel ?? AGY_DEFAULT } : codexStart ? { model: settings?.codex.defaultModel ?? CODEX_DEFAULT_MODEL } : defaultLeadSlot(settings, preset?.id ?? projectDefaults?.presetId));
  // The lead picked in Model replaces only the preset's lead: its subagents stay.
  const strategy = preset ? startStrategy(preset, effectiveSlot, settings) : undefined;
  const presetSummary = strategy ? strategySummary(strategy.kind, slotsFromStrategy(strategy), settings?.models.custom ?? [], availableEfforts(cli).length > 0) : '';
  const presetSummaryId = useId();

  // Preselect the first project, never over a pick: this effect can run after the user's change
  // event (it reads `projectId` from the render that showed the picker), so it updates from the
  // latest state instead of overwriting it.
  useEffect(() => {
    const first = projects[0]?.id;
    if (askProject && !projectId && first) setProjectId((cur) => cur || first);
  }, [askProject, projectId, projects]);

  const start = async (body: string, pinIds: string[], hasText: boolean, runUnder?: string) => {
    if (busy || !body.trim()) return;
    setBusy(pinIds.length ? 'feedback' : 'text');
    try {
      const attachments = pinIds.length === 0 && atts.attachments.length ? { attachments: [...atts.attachments] } : {};
      const context = pinIds.length === 0 && artifacts.length ? artifacts.map((a) => ({ kind: 'artifact' as const, id: a.id, title: a.title })) : [];
      const summary = await oide.invoke('artifacts.startAgent', {
        id: meta.id,
        text: body,
        mode: effectiveMode,
        model: effectiveSlot,
        ...(strategy ? { strategy } : {}),
        ...(provider !== 'claude' ? { provider } : {}),
        ...(runUnder ? { projectId: runUnder } : {}),
        ...attachments,
        ...(context.length ? { context } : {}),
      });
      // Show it at once (selected); the agents.summary event brings the same summary.
      useAgents.getState().applySummary(summary);
      onStarted(summary);
      if (pinIds.length) useArtifactFeedback.getState().markSent(meta.id, pinIds, { version, agentId: summary.id });
      if (hasText) setText('');
      if (attachments.attachments) atts.clear();
      if (context.length) setArtifacts([]);
      // The panel switches to the new conversation at once (this view unmounts before its effects run):
      // keep only what was not sent.
      setFirstMessageDraft(meta.id, {
        text: hasText ? '' : text,
        items: attachments.attachments ? [] : atts.items,
        sketches: attachments.attachments ? {} : atts.sketches,
        artifacts: context.length ? [] : artifacts,
      });
      setAskProject(null);
      trackArtifactAgentMessage(meta.kind, pinIds.length, hasText);
    } catch (err) {
      const code = ipcErrorCode(err);
      if (code === 'needs_project') setAskProject({ text: body, pins: pinIds, hasText });
      else if (code === 'busy') {
        // It has the most live conversations at once (one started elsewhere a moment ago), or a
        // retrieval agent is still writing it. Main's message says which.
        void useAgents.getState().load();
        toast(`${ipcErrorMessage(err)} Your message is still here.`, 'info');
      } else toast(ipcErrorMessage(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  const sendText = () => {
    const files = atts.attachments.length > 0;
    const others = artifacts.length > 0;
    const empty = files && others ? 'See the attached files and artifacts.' : files ? 'See the attached files.' : others ? 'See the attached artifacts.' : '';
    void start(text.trim() || empty, [], text.trim() !== '');
  };
  const sendFeedback = () => {
    const typed = text.trim();
    const { checked, text: body } = message(typed);
    if (!checked.length) return;
    void start(body, checked.map((p) => p.id), typed !== '');
  };
  const canSend = busy === null && !atts.busy && (text.trim() !== '' || atts.items.length > 0 || artifacts.length > 0);
  // A loose artifact has no project to list artifacts from until the agent's project is picked.
  const pickFrom = meta.projectId;
  const closePicker = (restoreFocus: boolean) => {
    setPickerOpen(false);
    if (restoreFocus) pickerTrigger.current?.focus();
  };
  const exploreVariations = () => {
    const { text: next, select } = variationsPrompt(meta.entry, text);
    setText(next);
    selectInComposer(ref.current, select);
    trackArtifactVariants('requested', VARIATIONS_ASKED);
  };

  const columnBox = useRef<HTMLDivElement>(null);
  const asksBox = useRef<HTMLDivElement>(null);
  const dockBox = useRef<HTMLDivElement>(null);
  usePhoneDock({ session: columnBox, asks: asksBox, dock: dockBox, askId: undefined });

  return (
    <div ref={columnBox} className={PHONE_COLUMN}>
      <PanelHeader onCollapse={onCollapse} history={history} switcher={switcher} />
      <div className="flex-1 min-h-0 overflow-auto px-4 py-4 flex flex-col gap-3 phone:flex-auto phone:shrink-0 phone:overflow-visible">
        <p className="m-0 text-[12.5px] text-ink-2 leading-[1.55]">{research ? RESEARCH_AGENT_INTRO : AGENT_INTRO}</p>
        {research ? null : meta.kind === 'board' && plan ? (
          <BoardIntro meta={meta} board={plan.board} onPlan={plan.onPlan} {...(plan.onResearch ? { onResearch: plan.onResearch } : {})} />
        ) : (
          <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">
            {meta.kind === 'board'
              ? 'Ask it to add, edit, sort or close tickets, or to change the columns and properties.'
              : meta.kind === 'whiteboard'
                ? 'Describe the change in words.'
                : 'Turn on Comment above the preview to point at what should change.'}
          </p>
        )}
        {meta.location === 'repo' && <UncommittedWork meta={meta} />}
      </div>
      <div className="flex flex-col gap-2 px-3 pb-3 pt-1 shrink-0 phone:contents">
        <div ref={asksBox} className={PHONE_ASKS}>
        <div role="group" aria-label="New agent settings" className="flex flex-wrap items-center gap-1.5">
          {!research && (agyFound || codexFound || provider !== 'claude') && (
            <select
              aria-label="Agent CLI"
              value={provider}
              disabled={busy !== null}
              onChange={(e) => {
                // Model and mode are per CLI: start again from the new CLI's defaults.
                setProviderPick(e.target.value as AgentProvider);
                setSlot(null);
                setPresetPick(null);
                setModeState(null);
              }}
              className={SELECT}
            >
              <option value="claude">{AGENT_PROVIDER_LABELS.claude}</option>
              <option value="antigravity" disabled={!agyFound}>
                {AGENT_PROVIDER_LABELS.antigravity}
              </option>
              <option value="codex" disabled={!codexFound}>
                {AGENT_PROVIDER_LABELS.codex}
              </option>
            </select>
          )}
          <ModePicker mode={effectiveMode} modes={modes} onChange={setModeState} disabled={busy !== null} />
          {preset && (
            <PresetPicker
              presetId={preset.id}
              presets={presetsOf(settings).filter((p) => availableStrategies(cli).includes(p.strategy.kind))}
              describedBy={presetSummaryId}
              disabled={busy !== null}
              onChange={(id) => {
                // A preset brings its own lead: the model picked before it goes.
                setPresetPick(id);
                setSlot(null);
              }}
            />
          )}
          <ModelPickers provider={provider} slot={effectiveSlot} onChange={setSlot} disabled={busy !== null} hintId={hintId} />
          <span id={hintId} className="sr-only">
            {MODEL_HINT}
          </span>
        </div>
        {strategy && (
          <p id={presetSummaryId} className="m-0 -mt-1 text-[11.5px] text-ink-3 leading-[1.45] truncate" title={presetSummary}>
            {presetSummary}
          </p>
        )}
        {askProject && (
          <form
            className="flex items-end gap-2 flex-wrap rounded-lg border border-line-2 bg-card p-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (projectId) void start(askProject.text, askProject.pins, askProject.hasText, projectId);
            }}
          >
            {projects.length ? (
              <>
                <Select
                  label="Run the agent under"
                  size={28}
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  containerClassName="flex-1 min-w-[160px] gap-1.5"
                  autoFocus
                />
                <Button type="submit" size={28} variant="primary" disabled={!projectId || busy !== null}>
                  Start
                </Button>
              </>
            ) : (
              <span role="alert" className="flex-1 text-[12px] text-ink-2">
                An agent runs under a project&apos;s settings. Add a project first, then try again.
              </span>
            )}
            <Button size={28} variant="ghost" onClick={() => setAskProject(null)}>
              Cancel
            </Button>
            <span className="basis-full text-[12px] text-ink-3 leading-[1.45]">This artifact has no project. The agent uses the settings of the project you pick; it still works only on this artifact.</span>
          </form>
        )}
        <FeedbackTray artifactId={meta.id} kind={meta.kind} pins={pins} versions={versions} onSend={sendFeedback} sending={busy === 'feedback'} {...(onCompare ? { onCompare } : {})} />
        {meta.kind === 'design' && <ExploreVariationsButton onClick={exploreVariations} disabled={busy !== null} />}
        </div>
        <div ref={dockBox} className={cn('relative', PHONE_DOCK)} {...atts.dropProps}>
          {pickerOpen && pickFrom && (
            <ArtifactPicker
              id={pickerId}
              projectId={pickFrom}
              triggerRef={pickerTrigger}
              exclude={excludeIds}
              max={MESSAGE_ARTIFACT_LIMIT - artifacts.length}
              onPick={(list) => {
                setArtifacts((prev) => [...prev, ...list.filter((a) => a.id !== meta.id && !prev.some((p) => p.id === a.id))]);
                setPickerOpen(false);
                ref.current?.focus();
              }}
              onClose={closePicker}
            />
          )}
          <div className={cn('flex flex-col gap-2 py-2 pr-2 pl-3 border bg-card rounded-xl', atts.dragging ? 'border-accent' : 'border-line-3')}>
            <AttachmentTray state={atts} className="pr-1.5" />
            {artifacts.length > 0 && (
              // The chips wrap; past two lines the row scrolls.
              <ul aria-label="Attached artifacts" className="flex flex-wrap gap-1.5 max-h-[58px] overflow-y-auto pr-1.5 m-0 p-0 list-none">
                {artifacts.map((a) => (
                  <li key={a.id} className="max-w-full min-w-0">
                    <Chip icon="artifacts" onRemove={() => setArtifacts((prev) => prev.filter((p) => p.id !== a.id))} removeLabel={`Remove ${a.title}`} className="max-w-full">
                      <span className="truncate max-w-[220px]">{a.title}</span>
                    </Chip>
                  </li>
                ))}
              </ul>
            )}
            {/* As the live conversation's compact Composer: the text on its own full-width row, the
                tools on a row beneath it, Start the agent at its right end. */}
            <div className={COMPACT_COMPOSER.rows}>
              <label htmlFor={inputId} className="sr-only">
                Message a new agent for this artifact
              </label>
              <textarea
                ref={ref}
                id={inputId}
                rows={2}
                value={text}
                disabled={busy !== null}
                placeholder={atts.dragging ? 'Drop to attach' : research ? RESEARCH_PLACEHOLDER : meta.kind === 'board' ? 'A small change to this board…' : 'What should change?'}
                onChange={(e) => setText(e.target.value)}
                onPaste={atts.onPaste}
                onKeyDown={(e) => {
                  if (enterSends(e) && !isImeComposing(e)) {
                    e.preventDefault();
                    if (canSend) sendText();
                  }
                }}
                className={cn(COMPACT_COMPOSER.text, 'min-w-0 resize-none phone:field-sizing-content phone:min-h-[54px] phone:max-h-[calc(var(--app-height)*0.3)] border-0 outline-none bg-transparent text-ink text-[13px] leading-[20px] touch:leading-[22px] py-[5px] placeholder:text-ink-3 focus-visible:outline-none')}
              />
              <div role="group" aria-label="Message tools" className={COMPACT_COMPOSER.tools}>
                <AttachFileButton state={atts} disabled={busy !== null} />
                <SketchButton state={atts} surface="agent_panel" disabled={busy !== null} />
                {pickFrom && (
                  <button
                    ref={pickerTrigger}
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={pickerOpen}
                    aria-controls={pickerOpen ? pickerId : undefined}
                    aria-label="Attach artifact"
                    title="Attach artifact"
                    disabled={busy !== null || artifacts.length >= MESSAGE_ARTIFACT_LIMIT}
                    onClick={() => setPickerOpen((o) => !o)}
                    className="w-[30px] h-[30px] touch:w-11 touch:h-11 shrink-0 rounded-[7px] border border-line-3 bg-transparent text-ink-2 flex items-center justify-center hover:bg-raised disabled:opacity-50"
                  >
                    <Icon name="artifacts" size={14} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={busy === 'text' ? 'Starting the agent' : 'Start the agent'}
                  title="Start the agent (Enter)"
                  disabled={!canSend}
                  onClick={sendText}
                  className={cn(COMPACT_COMPOSER.send, 'w-8 h-8 touch:w-11 touch:h-11 shrink-0 rounded-md border-0 bg-accent text-on-accent flex items-center justify-center hover:brightness-110 disabled:opacity-50')}
                >
                  <Icon name="arrow-up" size={18} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Explore variations… (designs, above the composer): fills the composer with a request for a few
 * distinct variations of the page (`variationsPrompt`) that the person edits before sending. The
 * contract tells the agent how to write them (variants/); the Viewer's Variations view shows them.
 */
function ExploreVariationsButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <div className="flex">
      <Button size={28} variant="ghost" onClick={onClick} disabled={disabled} title="Ask for a few distinct directions of this page, to compare side by side">
        Explore variations…
      </Button>
    </div>
  );
}

/** Focus a composer's textarea and select the template's placeholder, once the new text is rendered. */
function selectInComposer(el: HTMLTextAreaElement | null | undefined, [start, end]: [number, number]): void {
  setTimeout(() => {
    if (!el) return;
    el.focus();
    el.setSelectionRange(start, end);
  }, 0);
}
