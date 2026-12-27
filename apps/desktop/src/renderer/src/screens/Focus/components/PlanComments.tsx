/**
 * Comment on the plan (Focus › Inspector › Details). The user selects text in the plan from plan mode,
 * clicks the floating Comment button, writes what should change, and repeats. Comments stay as drafts (planComments.ts) until Send, which sends
 * them all in one `plan-feedback` message. While the agent waits for plan approval, main answers
 * that prompt with the comments (deny, "keep planning"); otherwise they go as a normal message.
 *
 * By touch there is no mouseup to wait for: the selection grows with its handles, so the button follows
 * `selectionchange`. It sits at the lower edge of the panel, away from the phone's own menu at the selection.
 *
 * Commented passages are painted with the CSS Custom Highlight API (no changes to the plan's DOM).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { AgentSummary } from '@oide/protocol';
import { Button, Icon, IconButton } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { isImeComposing } from '../../../lib/ime';
import { useTouch } from '../../../lib/phone';
import { toast } from '../../../stores/ui';
import { passageOf, rangeAt, type PlanSelection } from '../model/planSelection';
import { useAgentPlanComments, usePlanComments, type PlanComment } from '../planComments';
import { Markdown } from './Markdown';
import { OnceTip } from '../../../components/OnceTip';

export const PLAN_COMMENT_HIGHLIGHT = 'oide-plan-comment';
export const PLAN_COMMENT_DRAFT_HIGHLIGHT = 'oide-plan-comment-draft';

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

function highlightApi(): { registry: HighlightRegistry; Highlight: HighlightCtor } | null {
  const registry = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS?.highlights;
  const Highlight = (globalThis as { Highlight?: HighlightCtor }).Highlight;
  return registry && Highlight ? { registry, Highlight } : null;
}

/**
 * How long a touch selection has to stay the same (ms). Also why a tap on Comment counts: it can clear the selection
 * before its click arrives.
 */
const SETTLE_MS = 250;

/** Where the Comment button or the form goes, in the plan box's coordinates. */
interface Spot {
  x: number;
  y: number;
}

/** The passage's position below its last line, relative to `box`. */
function spotBelow(box: HTMLElement, range: Range): Spot {
  const b = box.getBoundingClientRect();
  // Ranges have no geometry outside a real layout engine (jsdom): place it at the top.
  if (typeof range.getClientRects !== 'function') return { x: 0, y: 0 };
  const rects = range.getClientRects();
  const last = rects.length ? rects[rects.length - 1]! : range.getBoundingClientRect();
  return { x: Math.max(0, last.right - b.left), y: Math.max(0, last.bottom - b.top) };
}

export function quoteSnippet(quote: string, max = 160): string {
  const flat = quote.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export interface PlanWithCommentsProps {
  agent: AgentSummary;
  plan: string;
}

/** The rendered plan with select-to-comment, the draft comments and the Send bar. */
export function PlanWithComments({ agent, plan }: PlanWithCommentsProps) {
  const agentId = agent.id;
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const comments = useAgentPlanComments(agentId);
  const touch = useTouch();
  /** A passage selected right now: the floating Comment button. */
  const [picked, setPicked] = useState<(PlanSelection & { at: Spot }) | null>(null);
  /** The passage being commented on: the form. */
  const [draft, setDraft] = useState<(PlanSelection & { at: Spot }) | null>(null);

  // A new agent or a new plan: whatever was half-picked belongs to the old one.
  useEffect(() => {
    setPicked(null);
    setDraft(null);
  }, [agentId, plan]);

  const readSelection = useCallback(() => {
    const root = view.current;
    const b = box.current;
    const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!root || !b || !sel || sel.rangeCount === 0 || sel.isCollapsed) {
      setPicked(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const passage = passageOf(root, range);
    setPicked(passage ? { ...passage, at: spotBelow(b, range) } : null);
  }, []);

  // The selection went away (a click elsewhere, Esc): so does the Comment button. By touch this also brings it.
  useEffect(() => {
    if (touch) {
      let settle: ReturnType<typeof setTimeout> | undefined;
      const onSettled = () => {
        clearTimeout(settle);
        settle = setTimeout(readSelection, SETTLE_MS);
      };
      document.addEventListener('selectionchange', onSettled);
      return () => {
        clearTimeout(settle);
        document.removeEventListener('selectionchange', onSettled);
      };
    }
    const onChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !view.current || !sel.rangeCount || !sel.getRangeAt(0).intersectsNode(view.current)) setPicked(null);
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, [touch, readSelection]);

  const openForm = () => {
    if (!picked) return;
    setDraft(picked);
    setPicked(null);
  };

  // Paint the commented passages (and the one being commented on) without touching the plan's DOM.
  useLayoutEffect(() => {
    const api = highlightApi();
    const root = view.current;
    if (!api) return;
    if (!root) {
      api.registry.delete(PLAN_COMMENT_HIGHLIGHT);
      api.registry.delete(PLAN_COMMENT_DRAFT_HIGHLIGHT);
      return;
    }
    const ranges = comments.filter((c) => c.plan === plan).flatMap((c) => rangeAt(root, c.start, c.end) ?? []);
    api.registry.set(PLAN_COMMENT_HIGHLIGHT, new api.Highlight(...ranges));
    const d = draft && rangeAt(root, draft.start, draft.end);
    if (d) api.registry.set(PLAN_COMMENT_DRAFT_HIGHLIGHT, new api.Highlight(d));
    else api.registry.delete(PLAN_COMMENT_DRAFT_HIGHLIGHT);
  }, [comments, plan, draft]);
  useEffect(
    () => () => {
      const api = highlightApi();
      api?.registry.delete(PLAN_COMMENT_HIGHLIGHT);
      api?.registry.delete(PLAN_COMMENT_DRAFT_HIGHLIGHT);
    },
    [],
  );

  const showInPlan = (c: PlanComment) => {
    const root = view.current;
    if (!root || c.plan !== plan) return;
    const r = rangeAt(root, c.start, c.end);
    const el = r?.startContainer.parentElement;
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    const sel = window.getSelection();
    if (r && sel) {
      sel.removeAllRanges();
      sel.addRange(r);
    }
  };

  const boxWidth = box.current?.clientWidth ?? 300;
  const buttonStyle: CSSProperties | undefined = picked ? { left: Math.min(Math.max(0, picked.at.x - 48), Math.max(0, boxWidth - 104)), top: picked.at.y + 4 } : undefined;

  return (
    <>
      <div ref={box} className="relative px-4 pb-3 text-[12.5px]" onMouseUp={touch ? undefined : () => setTimeout(readSelection, 0)} onKeyUp={(e) => e.shiftKey && readSelection()}>
        <div ref={view}>
          <Markdown text={plan} />
        </div>
        <OnceTip id="focus.plan-comments" anchorRef={view} placement="left" closeOnAnchorClick={false} title="Comment on the plan">
          Select any passage of the plan to comment on it, as in a document review. Send your comments and the agent
          revises its plan before it starts the work.
        </OnceTip>
        {!draft && (
          <p className="m-0 mt-1 text-[11.5px] text-ink-3" id={`${agentId}-plan-hint`}>
            {touch ? 'Press and hold text in the plan to comment on it.' : 'Select text in the plan to comment on it.'}
          </p>
        )}
        {picked && touch && (
          <div className="sticky bottom-0 z-20 -mx-4 mt-2 px-4 py-2 border-t border-line bg-panel">
            <Button variant="primary" icon="comment" className="w-full" onMouseDown={(e) => e.preventDefault()} onClick={openForm}>
              Comment
            </Button>
          </div>
        )}
        {picked && !touch && (
          <button
            type="button"
            style={buttonStyle}
            // Keep the selection: the click must not collapse it before the form opens.
            onMouseDown={(e) => e.preventDefault()}
            onClick={openForm}
            className="absolute z-20 h-7 px-2.5 rounded-md border border-line-3 bg-card shadow-dialog text-[12px] text-ink flex items-center gap-1.5 hover:bg-raised"
          >
            <Icon name="comment" size={14} />
            Comment
          </button>
        )}
        {draft && (
          <CommentForm
            key={`${draft.start}-${draft.end}`}
            quote={draft.quote}
            style={{ top: draft.at.y + 6 }}
            onCancel={() => setDraft(null)}
            onAdd={(body) => {
              usePlanComments.getState().add(agentId, { quote: draft.quote, body, start: draft.start, end: draft.end, plan });
              setDraft(null);
              window.getSelection()?.removeAllRanges();
            }}
          />
        )}
      </div>
      {comments.length > 0 && <CommentList agent={agent} plan={plan} comments={comments} onShow={showInPlan} />}
    </>
  );
}

function onFieldKeys(e: KeyboardEvent<HTMLElement>, submit: () => void, cancel: () => void) {
  if (isImeComposing(e)) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancel();
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    e.stopPropagation();
    submit();
  }
}

const FIELD = 'resize-none rounded-md border border-line-3 bg-chrome text-ink text-[12.5px] leading-[1.45] px-2 py-1.5 outline-none focus:border-accent font-sans';
const QUOTE = 'm-0 border-l-2 border-line-hover pl-2 text-ink-3 text-[12px] leading-[1.45] break-words';

/** "What should change here?" under the selected passage. Ctrl/Cmd+Enter adds, Esc cancels. */
function CommentForm({ quote, style, onAdd, onCancel, initial = '', submitLabel = 'Add comment' }: { quote: string; style?: CSSProperties; onAdd: (body: string) => void; onCancel: () => void; initial?: string; submitLabel?: string }) {
  const [text, setText] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useEffect(() => ref.current?.focus(), []);
  const add = () => {
    if (text.trim()) onAdd(text.trim());
  };
  return (
    <div
      role="dialog"
      aria-label="Comment on the plan"
      aria-describedby={`${id}-quote`}
      style={style}
      className={`${style ? 'absolute left-3 right-3 z-30 shadow-dialog' : ''} flex flex-col gap-2 p-3 rounded-[10px] border border-line-3 bg-card text-[12.5px]`}
      onKeyDown={(e) => onFieldKeys(e, add, onCancel)}
    >
      <p id={`${id}-quote`} className={`${QUOTE} line-clamp-3`}>
        {quoteSnippet(quote, 400)}
      </p>
      <label htmlFor={`${id}-text`} className="text-ink-2 text-[12px]">
        What should change here?
      </label>
      <textarea ref={ref} id={`${id}-text`} rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} className={FIELD} />
      <div className="flex items-center justify-end gap-2">
        <Button size={28} variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size={28} variant="primary" onClick={add} disabled={!text.trim()}>
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}

/** The draft comments, the optional overall note, and Send / Discard. */
function CommentList({ agent, plan, comments, onShow }: { agent: AgentSummary; plan: string; comments: readonly PlanComment[]; onShow: (c: PlanComment) => void }) {
  const agentId = agent.id;
  const note = usePlanComments((s) => s.notes[agentId] ?? '');
  const [editing, setEditing] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const noteId = useId();
  const approving = agent.pendingPermission?.toolName === 'ExitPlanMode' && !agent.pendingPermission.subagentId;
  const n = comments.length;

  const send = async () => {
    if (sending) return;
    setSending(true);
    try {
      await oide.invoke('agents.send', {
        agentId,
        message: { kind: 'plan-feedback', comments: comments.map((c) => ({ quote: c.quote, body: c.body })), ...(note.trim() ? { note: note.trim() } : {}) },
      });
      usePlanComments.getState().clear(agentId);
      toast(`Sent ${n} ${n === 1 ? 'comment' : 'comments'} on the plan to the agent`, 'success');
    } catch (err) {
      toast(ipcErrorMessage(err), 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <section aria-label="Your comments on the plan" className="flex flex-col">
      <h3 className="m-0 px-4 pt-1 pb-1 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">Your comments · {n}</h3>
      <ul className="m-0 list-none px-4 pb-2 flex flex-col gap-2">
        {comments.map((c) => (
          <li key={c.id} className="flex flex-col gap-1.5 p-2.5 rounded-lg border border-line-2 bg-card text-[12.5px]">
            {editing === c.id ? (
              <CommentForm
                quote={c.quote}
                initial={c.body}
                submitLabel="Save"
                onCancel={() => setEditing(null)}
                onAdd={(body) => {
                  usePlanComments.getState().update(agentId, c.id, body);
                  setEditing(null);
                }}
              />
            ) : (
              <>
                <div className="flex items-start gap-1">
                  {c.plan === plan ? (
                    <button type="button" onClick={() => onShow(c)} title="Show in the plan" className={`${QUOTE} flex-1 min-w-0 touch:min-h-11 text-left bg-transparent border-y-0 border-r-0 cursor-pointer hover:text-ink-2 line-clamp-3`}>
                      {quoteSnippet(c.quote)}
                    </button>
                  ) : (
                    <p className={`${QUOTE} flex-1 min-w-0 line-clamp-3`} title="On an earlier version of the plan">
                      {quoteSnippet(c.quote)}
                    </p>
                  )}
                  <IconButton icon="pencil" size={28} iconSize={14} aria-label="Edit comment" onClick={() => setEditing(c.id)} />
                  <IconButton icon="trash" size={28} iconSize={14} aria-label="Delete comment" onClick={() => usePlanComments.getState().remove(agentId, c.id)} />
                </div>
                <span className="text-ink leading-normal whitespace-pre-wrap break-words">{c.body}</span>
                {c.plan !== plan && <span className="text-[11.5px] text-ink-3">On an earlier version of the plan</span>}
              </>
            )}
          </li>
        ))}
      </ul>
      {/* Pinned to the bottom of the panel while the comments are scrolled out of view. */}
      <div className="sticky bottom-0 z-10 flex flex-col gap-2 px-4 py-3 border-t border-line bg-panel">
        <label htmlFor={noteId} className="sr-only">
          Overall note (optional)
        </label>
        <textarea
          id={noteId}
          rows={1}
          maxLength={4000}
          placeholder="Overall note (optional)"
          value={note}
          onChange={(e) => usePlanComments.getState().setNote(agentId, e.target.value)}
          onKeyDown={(e) => onFieldKeys(e, () => void send(), () => (e.currentTarget as HTMLTextAreaElement).blur())}
          className={FIELD}
        />
        <span className="text-[11.5px] text-ink-3">{approving ? 'The agent is waiting for plan approval: sending keeps it planning, with your comments.' : 'All comments go to the agent as one message.'}</span>
        <div className="flex items-center justify-end gap-2">
          <Button size={28} variant="ghost" disabled={sending} onClick={() => usePlanComments.getState().clear(agentId)}>
            Discard
          </Button>
          <Button size={28} variant="primary" icon="arrow-up" disabled={sending} onClick={() => void send()}>
            {sending ? 'Sending…' : `Send ${n} ${n === 1 ? 'comment' : 'comments'}`}
          </Button>
        </div>
      </div>
    </section>
  );
}
