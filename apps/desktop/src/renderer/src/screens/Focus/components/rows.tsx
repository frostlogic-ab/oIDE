/**
 * Transcript row components (Focus.dc.html). Each row is memoized on its `key` + `v` (see
 * model/transcript.ts) and the stable row context, so a new event re-renders only the rows it
 * changed, and partial deltas re-render nothing here (see Streaming.tsx).
 *
 * The context is split by how often it changes. `StableRowContext` (agent id, subagent infos, the
 * pending permission, callbacks) is a prop and part of the memo comparison. `RowLive` (the
 * per-batch subagent event map and the clock) is a React context read only by `SubagentCard`, so a
 * 16 ms event batch or a clock tick re-renders subagent cards but not the other rows. A running
 * command's elapsed time has its own once-a-second clock (`RunningMeta`), mounted only on that line.
 */
import { createContext, memo, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { AgentEvent, MessageAttachment, SubagentInfo } from '@oide/protocol';
import { Button, Icon, IconButton, cn, subagentStatusMeta, useContextMenu, type ContextMenuBinding, type ContextMenuEntry } from '@oide/ui';
import { MessageAttachments } from '../../../components/Attachments';
import { formatDuration, formatResetTime, formatTokens } from '../../../lib/format';
import { useTouch } from '../../../lib/phone';
import { trackContextMenuOpened } from '../../../lib/telemetry';
import { useAgents } from '../../../stores/agents';
import { useRouter } from '../../../stores/router';
import { getDraft, setDraft } from '../composerDrafts';
import { rowToMarkdown } from '../model/exportMarkdown';
import { modelEffort, routeLabel, subagentStatusText, tokenCount, toolCallTarget, worktreeRelativePath } from '../model/focus';
import {
  captureShotId,
  isRunningCommand,
  readImagePath,
  subagentFiles,
  subagentSteps,
  toolDiff,
  toolInputDetail,
  toolLineLabel,
  toolMeta,
  type DiffLine,
  type StepState,
  type ToolInputDetail,
  type ToolLine,
  type ToolMeta,
  type TranscriptRow,
  AUTO_BLOCKED_META,
  autoBlockReason,
  videoTakeOf,
} from '../model/transcript';
import { useExpanded } from '../model/ui';
import { isVaultAsk } from '../model/vaultCall';
import { CaptureShot, ReadImages } from './CaptureShot';
import { Markdown } from './Markdown';
import { TakePlayer } from './TakePlayer';

export interface RowContext {
  agentId: string;
  subagents: Readonly<Record<string, SubagentInfo>>;
  subEvents: ReadonlyMap<string, AgentEvent[]>;
  /** Tool use id of the pending permission prompt, when the CLI reported it. */
  pendingToolUseId?: string;
  /** Tool use id of the call Auto mode blocked last (`AgentSummary.autoBlocked`): its line reads "Blocked by Auto mode". */
  autoBlockedToolUseId?: string;
  /** A call of a Vault tool without a result waits for the person (`vaultCallWaits`). */
  waitsForVault?: boolean;
  now: number;
  onOpenSubagent(id: string): void;
  onOpenReview(): void;
  /** Tool use id → background command id (ADR 0054): the launching Bash line gets an "Open" link. */
  commandByToolUse?: Readonly<Record<string, string>>;
  onOpenCommand?(id: string): void;
}

/** What most rows read: everything in `RowContext` except the fields that change every batch / tick. */
export type StableRowContext = Omit<RowContext, 'subEvents' | 'now'>;

/** The fast-changing part of `RowContext`; only `SubagentCard` reads it. */
export type RowLive = Pick<RowContext, 'subEvents' | 'now'>;

export const RowLiveContext = createContext<RowLive>({ subEvents: new Map(), now: 0 });

/** Rows only the subagent view has: the info banner + task bubble, and the closing note. */
export type ViewRow =
  | TranscriptRow
  | { kind: 'sub-intro'; key: string; seq: number; v: number; task: string }
  | { kind: 'sub-outro'; key: string; seq: number; v: number; done: boolean; report?: string };

export const RowView = memo(
  function RowView({ row, ctx }: { row: ViewRow; ctx: StableRowContext }) {
    switch (row.kind) {
      case 'user':
        return row.origin === 'oide' ? (
          <OideMessage text={row.text} />
        ) : (
          <MessageMenu agentId={ctx.agentId} text={row.text} markdown={rowToMarkdown(row) ?? row.text} toComposer>
            <UserBubble text={row.text} attachments={row.attachments} />
          </MessageMenu>
        );
      case 'assistant':
        return (
          <MessageMenu agentId={ctx.agentId} text={row.text} markdown={row.text.trim()} rendered>
            <Markdown text={row.text} />
          </MessageMenu>
        );
      case 'thinking':
        return <Thinking rowKey={row.key} text={row.text} />;
      case 'tools':
        return <ToolCard lines={row.lines} ctx={ctx} />;
      case 'subagent':
        return <SubagentCard row={row} ctx={ctx} />;
      case 'notice':
        return <Notice tone={row.tone}>{row.text}</Notice>;
      case 'oide-notice':
        return <OideNoticeLine rowKey={row.key} line={row.line} text={row.text} />;
      case 'result':
        return <ResultLine row={row} />;
      case 'error':
        return (
          <Callout tone="bad" icon="alert-circle" title={row.code === 'auth' ? 'Signed out of Claude Code CLI' : 'The agent hit an error'}>
            {row.message}
          </Callout>
        );
      case 'rate-limit':
        return (
          <Callout tone="warn" icon="warning" title="Paused by plan limit">
            {row.message}
            {row.resetAt ? `. Resets ${formatResetTime(row.resetAt)}.` : '.'} oIDE does not retry on its own; resume the agent after the reset.
          </Callout>
        );
      case 'review':
        return <ReviewCard summary={row.summary} checks={row.checks} onOpen={ctx.onOpenReview} />;
      case 'sub-intro':
        return <SubIntro task={row.task} />;
      case 'sub-outro':
        return row.done && row.report ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-ink-3">Report to the lead agent</span>
            <MessageMenu agentId={ctx.agentId} text={row.report} markdown={row.report.trim()} rendered>
              <div className="px-3.5 py-2.5 rounded-[10px] border border-line-2 bg-card text-[12.5px]">
                <Markdown text={row.report} />
              </div>
            </MessageMenu>
          </div>
        ) : (
          <span className="text-[12px] text-ink-3">When it finishes, its report appears in the lead agent's transcript.</span>
        );
    }
  },
  (a, b) => a.row.key === b.row.key && a.row.v === b.row.v && a.ctx === b.ctx,
);

/**
 * A right-click on a row whose text the user has selected, or on a link, is left to the native edit
 * menu (Copy, Open link: main/edit-context-menu.ts): not calling `preventDefault` lets Chromium send it.
 */
function wantsNativeMenu(e: MouseEvent<Element>): boolean {
  if (e.target instanceof Element && e.target.closest('a[href]')) return true;
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || sel.toString() === '') return false;
  for (let i = 0; i < sel.rangeCount; i++) if (sel.getRangeAt(i).intersectsNode(e.currentTarget)) return true;
  return false;
}

/** `bind`, except that a right-click over selected text or a link keeps the native menu. */
function rowBinding(b: ContextMenuBinding): ContextMenuBinding {
  return {
    onContextMenu: (e) => {
      if (!wantsNativeMenu(e)) b.onContextMenu(e);
    },
    onKeyDown: b.onKeyDown,
  };
}

const copy = (text: string) => void navigator.clipboard.writeText(text).catch(() => {});

/**
 * A message row's right-click menu: Copy text, Copy as Markdown and, on the user's own message, Put
 * in composer (fills the Composer draft, never sends). `rendered`: Copy text copies the text as shown
 * (the rendered Markdown), else the message text as is. By touch a "…" under the message opens the same menu: a long
 * press alone is invisible.
 */
function MessageMenu({ agentId, text, markdown, rendered, toComposer, children }: { agentId: string; text: string; markdown: string; rendered?: boolean; toComposer?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const touch = useTouch();
  const cm = useContextMenu({ onOpen: (via) => trackContextMenuOpened('focus_message', via) });
  const label = toComposer ? 'Actions for your message' : 'Actions for this message';
  const plain = () => (rendered ? ref.current?.innerText?.trim() || text : text);
  const items: ContextMenuEntry[] = [
    { id: 'copy', label: 'Copy text', icon: 'copy', onSelect: () => copy(plain()) },
    { id: 'copy-md', label: 'Copy as Markdown', onSelect: () => copy(markdown) },
    ...(toComposer
      ? [
          { id: 'sep', separator: true as const },
          {
            id: 'compose',
            label: 'Put in composer',
            onSelect: () => {
              const draft = getDraft(agentId);
              // Added after what is already typed, never over it.
              setDraft(agentId, draft.trim() ? `${draft.replace(/\s+$/, '')}\n\n${text}` : text, true);
            },
          },
        ]
      : []),
  ];
  return (
    <div ref={ref} {...rowBinding(cm.bind())} className={cm.open ? 'rounded-[10px] bg-selected' : undefined}>
      {children}
      {touch && (
        // 28px high in the layout; the finger's 44px reach into the gaps around it.
        <div className={cn('flex h-7 mt-1', toComposer && 'justify-end')}>
          <IconButton
            icon="more"
            iconSize={20}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={cm.open}
            className="relative min-h-7! after:absolute after:inset-x-0 after:-inset-y-[9px]"
            onClick={(e) => cm.openFrom(e.currentTarget)}
          />
        </div>
      )}
      {cm.menu(items, label)}
    </div>
  );
}

function UserBubble({ text, attachments }: { text: string; attachments?: readonly MessageAttachment[] }) {
  return (
    <div className="flex flex-col items-end gap-1.5">
      {attachments?.length ? (
        <div className="max-w-[80%]">
          <MessageAttachments attachments={attachments} />
        </div>
      ) : null}
      <div className="max-w-[80%] px-3.5 py-2.5 bg-selected rounded-[12px_12px_4px_12px] leading-[1.5] text-ink whitespace-pre-wrap break-words">{text}</div>
    </div>
  );
}

/** A message oIDE wrote to the agent (merge conflicts), plainly marked so it is never read as the user's. */
function OideMessage({ text }: { text: string }) {
  return (
    <div className="self-end max-w-[80%] flex flex-col gap-1" role="note" aria-label="Message sent by oIDE">
      <span className="self-end flex items-center gap-1 text-[11px] text-ink-3">
        <Icon name="branch" size={12} />
        Sent by oIDE
      </span>
      <div className="px-3.5 py-2.5 bg-panel border border-line-3 rounded-[12px_12px_4px_12px] leading-[1.5] text-ink-2 text-[12.5px] whitespace-pre-wrap break-words">{text}</div>
    </div>
  );
}

/**
 * A heads-up oIDE sent the agent mid-turn (overlap notice): one small oIDE line, not a message bubble,
 * with the message the agent read behind a disclosure.
 */
function OideNoticeLine({ rowKey, line, text }: { rowKey: string; line: string; text: string }) {
  const [open, toggle] = useExpanded(`oide-notice:${rowKey}`);
  return (
    <div className="flex flex-col gap-1.5" role="note" aria-label="Heads-up sent by oIDE">
      <div className="flex items-center gap-2 text-[11.5px] text-ink-3">
        <Icon name="branch" size={12} />
        <span className="min-w-0 break-words">{line}</span>
        <button type="button" aria-expanded={open} onClick={toggle} className="shrink-0 border-0 bg-transparent p-0 touch:min-h-11 text-[11.5px] text-link hover:underline">
          {open ? 'Hide message' : 'Show message'}
        </button>
      </div>
      {open && <div className="pl-4 border-l border-line-3 text-[12px] leading-[1.55] text-ink-3 whitespace-pre-wrap break-words">{text}</div>}
    </div>
  );
}

function SubIntro({ task }: { task: string }) {
  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex gap-2.5 items-start px-3 py-2.5 rounded-[10px] border border-line-2 bg-panel text-[12.5px] text-ink-2 leading-[1.5]">
        <Icon name="info" size={16} className="text-ink-3 mt-px" />
        <span>A subagent works on one task from the lead agent and reports back to it. To steer this one, message the lead agent below.</span>
      </div>
      <div className="self-end max-w-[80%] flex flex-col gap-1">
        <span className="self-end text-[11px] text-ink-3">Task from the lead agent</span>
        <div className="px-3.5 py-2.5 bg-selected rounded-[12px_12px_4px_12px] leading-[1.5] text-ink whitespace-pre-wrap break-words">{task || 'No task text was reported.'}</div>
      </div>
    </div>
  );
}

function Thinking({ rowKey, text }: { rowKey: string; text: string }) {
  const [open, toggle] = useExpanded(`think:${rowKey}`);
  const has = text.trim() !== '' && text.trim() !== 'Thinking…';
  if (!has) return <span className="text-[12px] text-ink-3 italic">Thinking…</span>;
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" aria-expanded={open} onClick={toggle} className="self-start flex items-center gap-1.5 border-0 bg-transparent p-0 touch:min-h-11 touch:pr-3 text-[12px] text-ink-3 hover:text-ink-2">
        <span aria-hidden="true" className="w-2.5 text-[11px]">
          {open ? '▾' : '▸'}
        </span>
        Thinking
      </button>
      {open && <div className="pl-4 border-l border-line-3 text-[12px] leading-[1.55] text-ink-3 whitespace-pre-wrap">{text}</div>}
    </div>
  );
}

const DOT: Record<StepState, { glyph: string; color: string }> = {
  done: { glyph: '●', color: 'var(--color-ok)' },
  run: { glyph: '◐', color: 'var(--color-accent)' },
  need: { glyph: '●', color: 'var(--color-warn)' },
  error: { glyph: '●', color: 'var(--color-bad)' },
};

function lineState(line: ToolLine, ctx: StableRowContext): StepState {
  const c = line.calls[line.calls.length - 1]!;
  if (ctx.pendingToolUseId && line.calls.some((x) => x.id === ctx.pendingToolUseId)) return 'need';
  if (line.calls.some((x) => x.result?.isError)) return 'error';
  if (!c.result) return ctx.waitsForVault && isVaultAsk(c.name) ? 'need' : 'run';
  return 'done';
}

function ToolCard({ lines, ctx }: { lines: ToolLine[]; ctx: StableRowContext }) {
  return (
    <div className="flex flex-col border border-line-2 rounded-[10px] overflow-hidden bg-card">
      {lines.map((line, i) => (
        <ToolLineView key={line.key} line={line} first={i === 0} ctx={ctx} />
      ))}
    </div>
  );
}

const DIFF_PREVIEW = 12;

function ToolLineView({ line, first, ctx }: { line: ToolLine; first: boolean; ctx: StableRowContext }) {
  const call = line.calls[0]!;
  const [open, toggle] = useExpanded(`out:${line.key}`);
  const [allDiff, toggleDiff] = useExpanded(`diff:${line.key}`);
  // Auto mode's classifier blocked it: from the parser's event, or the summary's last block.
  const blockedCall = line.calls.find((c) => c.autoBlocked || (ctx.autoBlockedToolUseId !== undefined && c.id === ctx.autoBlockedToolUseId));
  const meta: ToolMeta = blockedCall ? { text: AUTO_BLOCKED_META, tone: 'blocked' } : toolMeta(line);
  const blockReason = blockedCall ? (blockedCall.autoBlocked?.reason ?? autoBlockReason(blockedCall.result?.content)) : undefined;
  const state = lineState(line, ctx);
  const dot = meta.tone === 'blocked' && state === 'error' ? DOT.need : DOT[state];
  const diff = line.calls.length === 1 ? toolDiff(call.name, call.input) : null;
  // capture_page / artifact_capture: the image the agent looked at (ADR 0041).
  const shotId = line.calls.length === 1 ? captureShotId(call) : undefined;
  // video_export_finish: the take it delivered, playable here (ADR 0052).
  const take = line.calls.length === 1 ? videoTakeOf(call) : undefined;
  // Read / read_file of an image: the picture it read (one, or a strip for merged Reads).
  const images = line.calls.flatMap((c) => {
    const path = readImagePath(c);
    return path ? [{ toolUseId: c.id, name: path }] : [];
  });
  const output = line.calls
    .map((c) => (c.result ? (line.calls.length > 1 ? `${toolLineLabel({ key: c.id, calls: [c] })}\n${c.result.content}` : c.result.content) : ''))
    .filter(Boolean)
    .join('\n\n');
  // What the call asked for, unclipped (the full command): expandable even while it runs.
  const detail = line.calls.length === 1 ? toolInputDetail(call.name, call.input) : undefined;
  const canExpand = output.trim() !== '' || detail !== undefined;
  const label = toolLineLabel(line);
  const fullLabel = toolLineLabel(line, Infinity);
  // The Bash line that launched a background command opens that command's view (ADR 0054).
  const commandId = ctx.onOpenCommand ? line.calls.map((c) => ctx.commandByToolUse?.[c.id]).find(Boolean) : undefined;
  const lineMenu = useToolLineMenu({ line, agentId: ctx.agentId, output, canExpand, open, toggle });
  return (
    <>
      <button
        {...lineMenu.binding}
        type="button"
        aria-expanded={canExpand ? open : undefined}
        onClick={canExpand ? toggle : undefined}
        aria-label={`${label}${meta.text ? `, ${meta.text}` : ''}${blockReason ? `: ${blockReason}` : ''}${state === 'need' ? ', waiting for your permission' : state === 'run' ? ', running' : ''}`}
        className={`w-full flex items-center gap-2 px-3 py-[7px] touch:min-h-11 border-0 bg-transparent font-mono text-[12px] text-ink-code text-left ${first ? '' : 'border-t border-solid border-line'} ${canExpand ? 'hover:bg-raised cursor-pointer' : 'cursor-default'}${lineMenu.open ? ' !bg-selected' : ''}`}
      >
        <span aria-hidden="true" style={{ color: dot.color }}>
          {dot.glyph}
        </span>
        <span className="flex-1 min-w-0 truncate" title={fullLabel}>
          {label}
        </span>
        {meta.tone === 'diff' ? (
          <span className="shrink-0">
            {meta.additions ? <span className="text-ok">+{meta.additions}</span> : null}
            {meta.additions && meta.deletions ? ' ' : null}
            {meta.deletions ? <span className="text-bad">−{meta.deletions}</span> : null}
          </span>
        ) : state === 'need' ? (
          <span className="shrink-0 text-warn text-[11px]">waiting for you</span>
        ) : state === 'run' && isRunningCommand(line) ? (
          <RunningMeta line={line} />
        ) : meta.text ? (
          <MetaText meta={meta} />
        ) : null}
      </button>
      {commandId && <OpenCommandLink label={label} onOpen={() => ctx.onOpenCommand?.(commandId)} />}
      {lineMenu.menu}
      {shotId && <CaptureShot agentId={ctx.agentId} id={shotId} name={label} />}
      {take !== undefined && <TakePlayer agentId={ctx.agentId} n={take} />}
      {images.length > 0 && <ReadImages agentId={ctx.agentId} images={images} />}
      {diff && diff.length > 0 && <DiffBlock lines={diff} all={allDiff} onToggle={toggleDiff} preview={call.name === 'Write' || call.name === 'write_file' ? 6 : DIFF_PREVIEW} />}
      {open && blockedCall && <AutoBlockedReason reason={blockReason} />}
      {open && detail && <InputBlock detail={detail} />}
      {open && output.trim() !== '' && (
        <pre className="m-0 max-h-[240px] overflow-auto px-3 py-2 border-t border-line bg-chrome font-mono text-[11.5px] leading-[1.6] text-ink-3 whitespace-pre-wrap break-words">
          {output.length > 20_000 ? `${output.slice(0, 20_000)}\n… ${output.length - 20_000} more characters` : output}
        </pre>
      )}
    </>
  );
}

/** Under a launching Bash line: it went on in the background; Open shows its view (output, Stop). */
function OpenCommandLink({ label, onOpen }: { label: string; onOpen(): void }) {
  return (
    <div className="flex items-center gap-2 pl-[30px] pr-3 pb-[6px] -mt-[3px] text-[11.5px] text-ink-3">
      <Icon name="terminal" size={12} className="shrink-0" />
      <span>Running in the background</span>
      <button type="button" onClick={onOpen} aria-label={`Open background command ${label}`} className="border-0 bg-transparent p-0 touch:min-h-11 touch:min-w-11 text-link text-[11.5px] hover:text-link-hover hover:underline">
        Open
      </button>
    </div>
  );
}

/**
 * A tool line's right-click menu: Copy command (Bash, PowerShell, run_command), Copy path and Open in
 * Files (Read / Edit / Write and agy's read_file / edit_file / write_file; the file in the agent's
 * worktree), Copy output, Expand / Collapse. The command and path come from `toolCallTarget`.
 */
function useToolLineMenu({ line, agentId, output, canExpand, open, toggle }: { line: ToolLine; agentId: string; output: string; canExpand: boolean; open: boolean; toggle: () => void }) {
  const cm = useContextMenu({ onOpen: (via) => trackContextMenuOpened('focus_tool_line', via) });
  const items = (): ContextMenuEntry[] => {
    const call = line.calls.length === 1 ? line.calls[0]! : undefined;
    const target = call ? toolCallTarget(call.name, call.input) : {};
    const root = useAgents.getState().byId[agentId]?.worktreePath;
    const rel = target.path && root ? worktreeRelativePath(target.path, root) : undefined;
    const out: ContextMenuEntry[] = [];
    if (target.command !== undefined) out.push({ id: 'copy-command', label: 'Copy command', icon: 'copy', onSelect: () => copy(target.command!) });
    if (target.path !== undefined) {
      out.push({ id: 'copy-path', label: 'Copy path', icon: 'copy', onSelect: () => copy(target.path!) });
      out.push({
        id: 'open-files',
        label: 'Open in Files',
        disabled: !rel,
        title: rel ? undefined : "The file is not in the agent's worktree",
        onSelect: () => {
          if (root && rel) useRouter.getState().navigate('files', { root, path: rel });
        },
      });
    }
    if (output.trim() !== '') out.push({ id: 'copy-output', label: 'Copy output', icon: 'copy', onSelect: () => copy(output) });
    if (canExpand) {
      if (out.length) out.push({ id: 'sep', separator: true });
      out.push({ id: 'expand', label: open ? 'Collapse' : 'Expand', onSelect: toggle });
    }
    return out;
  };
  const shown = cm.open ? items() : [];
  return {
    open: cm.open,
    binding: rowBinding(cm.bind()),
    menu: shown.length ? cm.menu(shown, `Actions for ${toolLineLabel(line)}`) : null,
  };
}

function MetaText({ meta }: { meta: ToolMeta }) {
  return <span className={`shrink-0 max-w-[45%] truncate text-[11px] ${meta.tone === 'bad' ? 'text-bad' : meta.tone === 'blocked' ? 'text-warn' : meta.tone === 'ok' ? 'text-ok' : 'text-ink-3'}`}>{meta.text}</span>;
}

/** Under an expanded line Auto mode blocked: the classifier's reason, and how to let the action through. */
function AutoBlockedReason({ reason }: { reason?: string }) {
  return (
    <div className="flex items-start gap-2 px-3 py-2 border-t border-line bg-chrome text-[12px] leading-normal text-ink-2">
      <Icon name="warning" size={13} className="shrink-0 mt-[2px] text-warn" />
      <span>
        Auto mode blocked this action{reason ? ' ' : '.'}
        {reason ? (
          <>
            (reason: <span className="text-ink">{reason}</span>).
          </>
        ) : null}{' '}
        To let it through, switch the agent to Manual and ask it to try again (Retry and ask me does both): you then decide at the permission prompt.
      </span>
    </div>
  );
}

/** The clock, floored to the second, ticking once a second while mounted (only running command lines mount it). */
function useSecondClock(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000) * 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000) * 1000), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/**
 * A running command's "running 1m 12s · times out in 3m 48s". It owns its once-a-second clock, so the
 * tick re-renders this span only: the line around it, and every finished line, stay memoized.
 */
function RunningMeta({ line }: { line: ToolLine }) {
  const now = useSecondClock();
  return <MetaText meta={toolMeta(line, now)} />;
}

/** The expanded line's "Command" / "Input" block: what the call asked for, in full, with a Copy button. */
function InputBlock({ detail }: { detail: ToolInputDetail }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const what = detail.kind === 'command' ? 'command' : 'input';
  const copy = () => {
    void navigator.clipboard.writeText(detail.text).then(
      () => setCopied(true),
      () => {},
    );
  };
  return (
    <div className="border-t border-line bg-chrome px-3 py-2 flex flex-col gap-1" aria-label={detail.kind === 'command' ? 'Command' : 'Input'} role="group">
      <div className="flex items-center gap-2 font-sans text-[11px] text-ink-3">
        <span className="flex-1">{detail.kind === 'command' ? 'Command' : 'Input'}</span>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${what}`}
          className="flex items-center gap-1 border-0 bg-transparent p-0 touch:min-h-11 touch:min-w-11 text-[11px] text-ink-3 hover:text-ink-2 cursor-pointer"
        >
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="m-0 max-h-[240px] overflow-auto font-mono text-[11.5px] leading-[1.6] text-ink-code whitespace-pre-wrap break-words">{detail.text}</pre>
      {detail.notes.map((n, i) => (
        <span key={i} className="font-mono text-[11px] text-ink-3 whitespace-pre-wrap break-words">
          {n}
        </span>
      ))}
    </div>
  );
}

function DiffBlock({ lines, all, onToggle, preview }: { lines: DiffLine[]; all: boolean; onToggle: () => void; preview: number }) {
  const shown = all ? lines : lines.slice(0, preview);
  return (
    <div className="border-t border-line font-mono text-[11.5px] leading-[1.7] bg-chrome" aria-label="Changes">
      {shown.map((l, i) => (
        <div
          key={i}
          className={`px-3 whitespace-pre-wrap break-all ${l.t === '+' ? 'bg-ok-bg text-ok-bright' : l.t === '-' ? 'bg-bad-bg text-bad-bright' : 'text-ink-3'}`}
        >
          <span aria-hidden="true">{l.t === ' ' ? '  ' : `${l.t} `}</span>
          <span className="sr-only">{l.t === '+' ? 'added: ' : l.t === '-' ? 'removed: ' : ''}</span>
          {l.s}
        </div>
      ))}
      {lines.length > preview && (
        <button type="button" onClick={onToggle} className="w-full px-3 py-1 touch:min-h-11 border-0 border-t border-solid border-line bg-transparent text-left font-sans text-[11.5px] text-link hover:text-link-hover">
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  );
}

function SubagentCard({ row, ctx }: { row: Extract<TranscriptRow, { kind: 'subagent' }>; ctx: StableRowContext }) {
  const { subEvents, now } = useContext(RowLiveContext);
  const info = ctx.subagents[row.toolUseId];
  const status = info?.status ?? (row.report ? (row.report.isError ? 'error' : 'done') : 'queued');
  const [open, toggle] = useExpanded(`sub:${row.toolUseId}`, status === 'running');
  const events = subEvents.get(row.toolUseId) ?? EMPTY;
  const report = info?.report ?? row.report?.content;
  const steps = subagentSteps(events, { status, report, pendingToolUseId: status === 'needs-permission' ? ctx.pendingToolUseId : undefined, waitsForVault: ctx.waitsForVault });
  const meta = subagentStatusMeta(status);
  const name = info?.name ?? row.description;
  const latest = steps[steps.length - 1]?.text ?? (status === 'queued' ? 'Waiting to start' : 'Starting…');
  const sub: SubagentInfo = info ?? { id: row.toolUseId, agentId: ctx.agentId, name, task: row.prompt, status, subagentType: row.subagentType };
  return (
    <div className={`flex flex-col border rounded-[10px] overflow-hidden bg-card ${status === 'needs-permission' ? 'border-warn-line' : 'border-line-2'}`}>
      {/* One row at any width: nothing wraps mid-phrase; "routed as" gives way first (and drops
          below 700px of session width), then the name truncates. */}
      <div className="flex items-center gap-2 py-2 pl-1.5 pr-2.5 min-w-0">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className="flex-1 min-w-0 flex items-center gap-2 border-0 bg-transparent px-1 py-0.5 touch:min-h-11 text-ink text-left text-[12.5px] whitespace-nowrap overflow-hidden"
        >
          <span aria-hidden="true" className="text-ink-3 w-2.5 text-[11px] shrink-0">
            {open ? '▾' : '▸'}
          </span>
          <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: meta.color }} />
          <span className="text-[11px] text-ink-3 shrink-0 @max-[700px]:sr-only">Subagent</span>
          <span className="font-semibold min-w-[4ch] truncate" title={name}>
            {name}
          </span>
          <span className="font-mono text-[10.5px] px-1.5 py-px rounded-[5px] bg-selected text-ink-2 shrink-0">{modelEffort(sub)}</span>
          <span className="text-[11.5px] text-ink-3 min-w-0 truncate shrink-[8] @max-[700px]:hidden">routed as {routeLabel(sub)}</span>
        </button>
        <span className="text-[11.5px] whitespace-nowrap shrink-0" style={{ color: meta.color }}>
          {subagentStatusText(sub, now)}
        </span>
        <Button size={28} className="!h-[26px] !px-[9px] !text-[11.5px] shrink-0" onClick={() => ctx.onOpenSubagent(row.toolUseId)} aria-label={`Open subagent ${name}`}>
          Open
        </Button>
      </div>
      {!open ? (
        <div className="font-mono pl-[34px] pr-3 pb-[9px] text-[11.5px] text-ink-3 truncate" title={steps[steps.length - 1]?.full ?? latest}>
          {latest}
        </div>
      ) : (
        <div className="flex flex-col border-t border-line bg-panel">
          {steps.length === 0 && <div className="font-mono py-1.5 pl-[34px] pr-3 text-[11.5px] text-ink-3">{status === 'queued' ? 'Waiting to start' : 'No tool calls yet'}</div>}
          {steps.map((st) => (
            <div key={st.key} className="font-mono flex items-center gap-2 py-1.5 pl-[34px] pr-3 text-[11.5px] text-ink-code">
              <span aria-hidden="true" style={{ color: DOT[st.state].color }}>
                {DOT[st.state].glyph}
              </span>
              <span className="flex-1 min-w-0 truncate" title={st.full}>
                {st.text}
              </span>
              {st.meta && <span className={`shrink-0 text-[11px] ${st.state === 'need' ? 'text-warn' : st.state === 'error' ? 'text-bad' : 'text-ink-3'}`}>{st.meta}</span>}
            </div>
          ))}
          <div className="font-sans flex items-center gap-1.5 pl-[34px] pr-3 pt-0.5 pb-2 text-[11px] text-ink-3">
            {formatTokens(tokenCount(info?.usage))} tokens · {subagentFiles(events)}
            {sub.startedAt && sub.endedAt ? ` · ${formatDuration(sub.endedAt - sub.startedAt)}` : ''}
          </div>
        </div>
      )}
    </div>
  );
}

const EMPTY: AgentEvent[] = [];

function Notice({ tone, children }: { tone: 'info' | 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  const color = tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-warn' : tone === 'ok' ? 'text-ok' : 'text-ink-3';
  return (
    <div className={`flex items-center gap-2.5 text-[11.5px] ${color}`}>
      <span aria-hidden="true" className="flex-1 h-px bg-line" />
      <span>{children}</span>
      <span aria-hidden="true" className="flex-1 h-px bg-line" />
    </div>
  );
}

function ResultLine({ row }: { row: Extract<TranscriptRow, { kind: 'result' }> }) {
  if (row.localCommand) return <Notice tone="info">/{row.localCommand} finished</Notice>;
  const parts = [row.numTurns ? `${row.numTurns} ${row.numTurns === 1 ? 'turn' : 'turns'}` : '', row.durationMs ? formatSeconds(row.durationMs) : ''].filter(Boolean);
  if (row.isError) {
    return <Notice tone="bad">{row.subtype === 'error_during_execution' ? 'Turn stopped' : `Turn ended with an error (${row.subtype})`}{parts.length ? ` · ${parts.join(' · ')}` : ''}</Notice>;
  }
  return <Notice tone="info">Turn finished{parts.length ? ` · ${parts.join(' · ')}` : ''}</Notice>;
}

function formatSeconds(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function Callout({ tone, icon, title, children }: { tone: 'bad' | 'warn'; icon: 'alert-circle' | 'warning'; title: string; children: ReactNode }) {
  return (
    <div role={tone === 'bad' ? 'alert' : undefined} className={`flex gap-2.5 items-start px-3 py-2.5 rounded-[10px] border text-[12.5px] leading-[1.5] ${tone === 'bad' ? 'bg-bad-bg border-bad-line' : 'bg-warn-bg border-warn-line'}`}>
      <Icon name={icon} size={16} className={`mt-px ${tone === 'bad' ? 'text-bad' : 'text-warn'}`} />
      <div className="flex flex-col gap-0.5 min-w-0">
        <span className={`font-semibold ${tone === 'bad' ? 'text-bad-bright' : 'text-warn'}`}>{title}</span>
        <span className="text-ink-2 break-words">{children}</span>
      </div>
    </div>
  );
}

function ReviewCard({ summary, checks, onOpen }: { summary: string; checks: Array<{ name: string; status: string; detail?: string }>; onOpen: () => void }) {
  return (
    <div className="flex flex-col gap-2 px-3.5 py-3 rounded-[10px] border border-review-line bg-review-bg">
      <div className="flex items-center gap-2">
        <Icon name="check" size={16} className="text-review" />
        <span className="flex-1 font-semibold text-[12.5px] text-review">Submitted for review</span>
        <Button size={28} variant="review-outline" onClick={onOpen}>
          Review changes
        </Button>
      </div>
      <Markdown text={summary} className="text-[12.5px]" />
      {checks.length > 0 && (
        <ul className="m-0 p-0 list-none flex flex-col gap-1 text-[12px]">
          {checks.map((c, i) => (
            <li key={i} className="flex gap-2 items-center">
              <span aria-hidden="true" className={c.status === 'passed' ? 'text-ok' : c.status === 'failed' ? 'text-bad' : 'text-warn'}>
                ●
              </span>
              <span className="phone:shrink-0 phone:max-w-[45%] phone:wrap-anywhere text-ink-2">{c.name}</span>
              {c.detail && <span className="phone:min-w-0 phone:wrap-anywhere text-ink-3">· {c.detail}</span>}
              <span className="sr-only">({c.status})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
