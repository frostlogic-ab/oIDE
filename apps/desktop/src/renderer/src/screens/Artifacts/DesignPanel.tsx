/**
 * The Design panel (Artifacts › open view › Preview › Select): the properties of the element selected
 * in a design's preview, read-only, as a Figma user expects them. Sections Layout (W, H, display,
 * direction, gap, the box model as a diagram), Text, Fill, Stroke, Radius, Effects and Opacity; above
 * them the ancestors (click to select one) and, while Alt measures, the distances. Copy CSS
 * and Copy as Tailwind put the selection's styles on the clipboard (designInspect.ts). With nothing
 * selected it shows the design's Styles (DesignStyles.tsx); with a selection, Fill and Text name the
 * variables and the text style that match first.
 *
 * Everything shown comes from the sandboxed frame (`oide-selected`, parsed with PreviewPickerMessage),
 * so it is only ever text: a swatch is painted only from a parsed hex colour, never from the frame's
 * string.
 *
 * With `edit` (an HTML design's saved version; screen-artifacts.md › Design panel) the sections are
 * fields (DesignEditor.tsx): a change shows in the frame at once and becomes a pending edit; the
 * footer has Undo, Redo, Discard and Save, and "Ask the agent" for edits the source map cannot write.
 * Its summary names both kinds ("3 to save · 2 for the agent") and opens the list of pending changes
 * grouped by element (click one to select it, × to take it back); Ask the agent shows the request
 * before it goes (AskAgentForm.tsx). Variable edits (Styles) have their own strip in the footer,
 * shown whatever is selected.
 * A React element adds its Tailwind classes as chips (ClassChips.tsx) and, when it is made several
 * times from one JSX (`instances`), says "Edits all N" before anything changes.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { PreviewMeasure, PreviewSelected } from '@oide/protocol';
import { Button, cn, Icon, IconButton, type IconName } from '@oide/ui';
import { ResizableAside } from '../../components/ResizableAside';
import { AskAgentForm } from './AskAgentForm';
import { ClassChips, type ClassChipsProps } from './ClassChips';
import { DesignEditor, type DesignEditorProps } from './DesignEditor';
import { PANELS } from '../../lib/panels';
import { usePhone, useTouch } from '../../lib/phone';
import { trackDesignSelect } from '../../lib/telemetry';
import { toast } from '../../stores/ui';
import { borderOf, colourLabel, cssHex, gapOf, isTransparent, selectionCss, selectionTailwind, sizeLabel } from './designInspect';
import { textStyleFor, textStyleLabel, variablesForColour, type DesignStyles } from './model';
import { IMAGE_ACCEPT } from './designInsert';
import { ARRANGE_LABELS, ARRANGE_OPS, type ArrangeOp } from './arrangeModel';
import type { ArrangeProps } from './useCanvas';
import { editWords, refusalText, type EditGroup, type PendingEdit } from './designEdits';

/** Where the Select tool can step from the selection (`up` takes `levels`, for the breadcrumb). */
export type SelectNav = 'parent' | 'child' | 'next' | 'prev' | 'up';

export interface DesignPanelProps {
  selection: PreviewSelected | null;
  measure: PreviewMeasure | null;
  onNav: (to: SelectNav, levels?: number) => void;
  /** The design's scanned styles: Fill and Text offer the matching variables and text style first. */
  styles?: DesignStyles | null;
  /** The Styles tab, shown while nothing is selected. */
  stylesTab?: ReactNode;
  /** Direct edits: the fields are editable (else the panel only shows values). */
  edit?: DesignPanelEdit;
  /** Several elements selected (Shift+click): Align and Distribute. */
  arrange?: ArrangeProps;
  /** A line under the heading (the Canvas: inspect only, and where to edit). */
  note?: ReactNode;
  /** Variable edits (Styles) not saved yet: their strip in the footer. */
  vars?: VariablesBarProps;
  /** On a phone the panel is the lower half of the screen (a sheet), open while the caller says so. */
  sheet: { open: boolean; onClose: () => void };
  /** On a phone: show Layers instead (one of the two sheets is open at a time). */
  onLayers?: () => void;
}

/** The footer's strip for the Styles tab's variable edits (shown whatever is selected). */
export interface VariablesBarProps {
  count: number;
  /** How many of them are not valid values (Save waits). */
  invalid: number;
  saving: boolean;
  /** Why Save cannot write now. */
  blocked?: string;
  /**
   * The other Design panel changes Save writes too (field, Layers and Insert edits, first, as their
   * own version: variable edits saved alone would leave them on an older version). 0: only the variables.
   */
  alsoSaves: number;
  onSave: () => void;
  onDiscard: () => void;
}

export interface DesignPanelEdit extends Pick<DesignEditorProps, 'onStyle' | 'fonts' | 'swatches' | 'changed' | 'onReset' | 'onEditText' | 'colourVars'> {
  /** Where the selection is written (`App.jsx:12:5`, `index.html:14`) and Show in Code, when it is known. */
  source?: { label: string; onShow?: () => void; off?: string };
  /** Why nothing can be changed now (Code has unsaved edits, the edits wait on a conflict). */
  blocked?: string;
  /** Why the selection's changes go to the agent as a request instead of the file, when they do. */
  askReason?: string;
  /** A React element made this many times from one JSX: every edit changes all of them. */
  instances?: number;
  /** A React element's Tailwind classes (the Classes chips). */
  classes?: ClassChipsProps;
  /** Why a text edit of the selection goes to the agent (its text is code). */
  textNote?: string;
  /** The selection is an `img`: its alt text and Replace. `autoFocus`: it was just inserted. */
  image?: { alt: string; onAlt: (alt: string) => void; onReplace: (file: File) => void; autoFocus?: boolean };
  /** Make a block (an HTML page's element): its block name ('' when it is none). */
  block?: {
    name: string;
    /** false: not made (a name another block has, or nothing can be edited now; the user was told). */
    onMake: (name: string) => boolean | void;
    /** The page of another block with this name, else null (the field warns before Enter). */
    taken?: (name: string) => string | null;
  };
  pending: { save: number; ask: number; canUndo: boolean; canRedo: boolean; saving: boolean; asking: boolean };
  onUndo: () => void;
  onRedo: () => void;
  onDiscard: () => void;
  onSave: () => void;
  /** The artifact the edits are of (Ask the agent names its agent). */
  artifactId: string;
  /** Every pending edit (to save and for the agent), grouped by element. */
  groups: EditGroup[];
  /** The request Ask the agent starts from. */
  askText: string;
  /** The requests it is about (the ones pending now). */
  askEdits: PendingEdit[];
  /** Every edit in the pending steps (whether a request shown in the form is still pending). */
  stepEdits: ReadonlySet<PendingEdit>;
  /** Send the request (as edited) about `edits` to the agent, or add it to Feedback; resolves whether it went. */
  onAsk: (text: string, how: 'send' | 'queue', edits: readonly PendingEdit[]) => Promise<boolean>;
  /** Take one change back (the list's ×). */
  onRevert: (edit: PendingEdit) => void;
  /** Select a group's element in the preview. */
  onPick: (group: EditGroup) => void;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "3 to save · 2 for the agent". */
export function pendingSummary(save: number, ask: number): string {
  const parts = [save ? `${save} to save` : '', ask ? `${ask} for the agent` : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No pending changes';
}

/** The pending changes, by element: click an element to select it, × takes one change back. */
function PendingList({ edit }: { edit: DesignPanelEdit }) {
  return (
    <ul aria-label="Pending changes" className="m-0 p-0 list-none flex flex-col gap-1.5 max-h-[220px] overflow-auto">
      {edit.groups.map((g) => (
        <li key={g.key} className="flex flex-col gap-0.5 min-w-0">
          <button type="button" onClick={() => edit.onPick(g)} title={`Select ${g.selector} on ${g.page}`} className="self-start max-w-full touch:min-h-11 truncate text-left font-mono text-[11.5px] text-link hover:underline rounded-[4px]">
            {g.page} › {g.selector}
          </button>
          <ul className="m-0 p-0 list-none flex flex-col">
            {g.edits.map((e, i) => {
              const words = editWords(e);
              return (
                <li key={i} className="flex items-start gap-1.5 min-w-0 text-[12px]">
                  <span className="flex-1 min-w-0 break-words text-ink-2">
                    {words}
                    <span className={cn('ml-1.5 text-[11px]', e.writable ? 'text-ink-3' : 'text-warn')}>{e.writable ? 'to save' : 'for the agent'}</span>
                    {e.refused && <span className="block text-[11px] text-ink-3">Not saved: {refusalText(e.refused)}</span>}
                  </span>
                  <button
                    type="button"
                    aria-label={`Undo this change: ${words}`}
                    title="Take this change back"
                    disabled={edit.pending.saving}
                    onClick={() => edit.onRevert(e)}
                    className="h-5 w-5 touch:h-11 touch:w-11 shrink-0 inline-flex items-center justify-center rounded-[4px] text-ink-3 hover:bg-raised hover:text-ink disabled:opacity-50"
                  >
                    <Icon name="close" size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/**
 * The pending edits' bar: what Save writes and what goes to the agent (the list behind the summary),
 * Undo, Redo, Discard and Save; Ask the agent shows the request before it goes.
 */
function PendingBar({ edit }: { edit: DesignPanelEdit }) {
  const p = edit.pending;
  const [open, setOpen] = useState(false);
  /** The form's request and the requests it is about, as they were when it opened. */
  const [asking, setAsking] = useState<{ text: string; edits: PendingEdit[]; n: number } | null>(null);
  const openAsk = () => setAsking((a) => ({ text: edit.askText, edits: edit.askEdits, n: (a?.n ?? 0) + 1 }));
  const listId = useId();
  const any = p.save + p.ask > 0;
  // What is still pending of the requests in the form, and the requests made since (not in its text).
  const inForm = asking ? asking.edits.filter((e) => edit.stepEdits.has(e)) : [];
  const since = asking ? edit.askEdits.filter((e) => !asking.edits.includes(e)).length : 0;
  // Requests in its text undone or taken back since: the text says more than is pending, so it waits.
  const withdrawn = asking ? asking.edits.length - inForm.length : 0;
  const note = withdrawn
    ? `${withdrawn === 1 ? 'One request in this message was' : `${withdrawn} requests in this message were`} undone or taken back since it opened, so the message no longer matches. Rebuild it to send.`
    : since
      ? `${since === 1 ? 'One more request was' : `${since} more requests were`} made since this opened: ${since === 1 ? 'it is' : 'they are'} not in this message and ${since === 1 ? 'stays' : 'stay'} in the list.`
      : undefined;
  // Nothing left to ask about (sent, discarded, undone): the form goes.
  const gone = !!asking && !inForm.length;
  useEffect(() => {
    if (gone) setAsking(null);
  }, [gone]);
  if (!any && !p.canUndo && !p.canRedo) return null;
  return (
    <div role="group" aria-label="Design panel edits" className="shrink-0 px-3 py-2 border-t border-line flex flex-col gap-2 bg-card">
      <div className="flex items-center gap-1.5 flex-wrap">
        {any ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
            title={open ? 'Hide the pending changes' : 'Show the pending changes'}
            className="flex-1 min-w-0 touch:min-h-11 flex items-center gap-1 text-left text-[12px] text-ink-2 hover:text-ink rounded-[4px]"
          >
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} />
            <span aria-live="polite" className="truncate">
              {pendingSummary(p.save, p.ask)}
            </span>
          </button>
        ) : (
          <span className="flex-1 min-w-0 text-[12px] text-ink-3" aria-live="polite">
            No pending changes
          </span>
        )}
        <Button size={28} variant="ghost" disabled={!p.canUndo || p.saving} onClick={edit.onUndo} title="Undo (Ctrl+Z)">
          Undo
        </Button>
        <Button size={28} variant="ghost" disabled={!p.canRedo || p.saving} onClick={edit.onRedo} title="Redo (Shift+Ctrl+Z)">
          Redo
        </Button>
      </div>
      {any && open && (
        <div id={listId}>
          <PendingList edit={edit} />
        </div>
      )}
      {asking && inForm.length > 0 && (
        <AskAgentForm
          key={asking.n}
          artifactId={edit.artifactId}
          initial={asking.text}
          busy={p.asking}
          stale={withdrawn > 0}
          {...(note ? { note, onRebuild: openAsk } : {})}
          onCancel={() => setAsking(null)}
          onSend={(text) => void edit.onAsk(text, 'send', inForm).then((ok) => ok && setAsking(null))}
          onQueue={(text) => void edit.onAsk(text, 'queue', inForm).then((ok) => ok && setAsking(null))}
        />
      )}
      <div className="flex items-center gap-1.5 flex-wrap justify-end">
        {p.ask > 0 && !asking && (
          <Button size={28} disabled={p.asking} onClick={openAsk} title="Read the request for the agent, then send it or add it to Feedback">
            {p.asking ? 'Asking…' : `Ask the agent (${p.ask})`}
          </Button>
        )}
        <Button size={28} variant="ghost" disabled={!any || p.saving} onClick={edit.onDiscard} title="Discard every pending change (Undo discard in the message brings them back)">
          Discard
        </Button>
        <Button size={28} variant="primary" disabled={!p.save || p.saving || !!edit.blocked} onClick={edit.onSave} title={p.save ? `Save ${p.save === 1 ? 'the change' : `the ${p.save} changes`} as one version (Ctrl+S)` : 'Nothing to save: the changes left go to the agent'}>
          {p.saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </div>
  );
}

/** The variable edits' strip: how many, Discard and Save, whatever is selected. */
function VariablesBar({ count, invalid, saving, blocked, alsoSaves, onSave, onDiscard }: VariablesBarProps) {
  const all = alsoSaves > 0;
  return (
    <div role="group" aria-label="Variable changes" className="shrink-0 px-3 py-2 border-t border-line flex flex-col gap-1.5 bg-card">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="flex-1 min-w-0 text-[12px] text-ink-2" aria-live="polite">
          {plural(count, 'variable change')}
          {invalid > 0 ? ` (${invalid} not valid yet)` : ''}
        </span>
        <Button size={28} variant="ghost" disabled={saving} onClick={onDiscard} aria-label="Discard variable changes">
          Discard
        </Button>
        <Button
          size={28}
          variant="primary"
          disabled={saving || invalid > 0 || !!blocked}
          onClick={onSave}
          aria-label={all ? 'Save all Design panel changes' : 'Save variable changes'}
          title={blocked ?? (all ? `Saves the ${plural(alsoSaves, 'other change')} below as one version, then the variable changes as another` : 'Save writes every file that declares them, as one version')}
        >
          {saving ? 'Saving…' : all ? 'Save all' : 'Save'}
        </Button>
      </div>
      {all && !blocked && <span className="text-[11.5px] text-ink-3">Save all also saves the {plural(alsoSaves, 'other change')} below, first.</span>}
      {blocked && <span className="text-[11.5px] text-ink-3">{blocked}</span>}
    </div>
  );
}

const round = (n: number) => String(Math.round(n * 100) / 100);

const ARRANGE_ICON: Record<ArrangeOp, IconName> = {
  left: 'align-left',
  center: 'align-center',
  right: 'align-right',
  top: 'align-top',
  middle: 'align-middle',
  bottom: 'align-bottom',
  'distribute-horizontal': 'distribute-horizontal',
  'distribute-vertical': 'distribute-vertical',
};

/**
 * Align and Distribute for a multiple selection. An op that does not apply stays focusable with
 * `aria-disabled` and its reason (title, and pressing it says it); one reason for all is shown.
 */
function ArrangeSection({ arrange, blocked, editing }: { arrange: ArrangeProps; blocked?: string; editing?: string }) {
  const reasons = [...new Set(ARRANGE_OPS.map((op) => arrange.off[op]).filter((r): r is string => !!r))];
  const allOff = ARRANGE_OPS.every((op) => arrange.off[op]);
  return (
    <section aria-label="Align and distribute" className="px-3 py-2.5 border-b border-line flex flex-col gap-1.5">
      <h3 className="m-0 text-[11.5px] font-semibold text-ink-2 uppercase tracking-[0.04em]">{arrange.count} selected</h3>
      <div role="toolbar" aria-label="Align and distribute" className="flex flex-wrap items-center gap-1">
        {ARRANGE_OPS.map((op, i) => {
          const off = blocked ?? arrange.off[op];
          return (
            <button
              key={op}
              type="button"
              aria-label={ARRANGE_LABELS[op]}
              aria-disabled={off ? true : undefined}
              title={off ? `${ARRANGE_LABELS[op]}: ${off}` : ARRANGE_LABELS[op]}
              onClick={() => (blocked ? toast(blocked, 'info') : arrange.onArrange(op))}
              className={cn('h-7 w-7 touch:h-11 touch:w-11 inline-flex items-center justify-center rounded-md border border-line-3 text-ink-2', off ? 'opacity-50 cursor-not-allowed' : 'hover:bg-raised hover:text-ink', i === 6 && 'ml-2')}
            >
              <Icon name={ARRANGE_ICON[op]} size={15} />
            </button>
          );
        })}
      </div>
      {(blocked || allOff || reasons.length > 0) && (
        <p className="m-0 text-[11.5px] leading-[1.45] text-ink-3">{blocked ?? (allOff ? reasons[0] : reasons.join(' '))}</p>
      )}
      {editing && (
        <p role="note" className="m-0 text-[11.5px] leading-[1.45] text-ink-2">
          <strong className="font-semibold text-ink">Fields edit all {arrange.count}</strong>: a change in Layout, Spacing, Text, Fill, Stroke, Radius, Effects or Opacity, or its Reset, applies to every selected element. The fields and their changed marks show <span className="font-mono text-ink">{editing}</span>, the last one selected; Edit text, classes, the image and Make a block change it only.
        </p>
      )}
    </section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="px-3 py-2.5 border-b border-line flex flex-col gap-1.5">
      <h3 id={id} className="m-0 text-[11.5px] font-semibold text-ink-2 uppercase tracking-[0.04em]">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Label / value pairs, two per row (one with `single`, for long labels). */
function Props({ items, single }: { items: Array<[string, ReactNode] | null | false | undefined | ''>; single?: boolean }) {
  const rows = items.filter((x): x is [string, ReactNode] => !!x);
  if (!rows.length) return null;
  return (
    <dl className={cn('m-0 grid gap-x-2 gap-y-1 text-[12px] items-baseline', single ? 'grid-cols-[auto_1fr]' : 'grid-cols-[auto_1fr_auto_1fr]')}>
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="m-0 text-ink font-mono text-[11.5px] truncate" title={typeof v === 'string' ? v : undefined}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One wide label / value row (long values: font family, gradients, shadows). */
function Wide({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2 text-[12px] min-w-0">
      <span className="text-ink-3 shrink-0">{label}</span>
      <span className="text-ink font-mono text-[11.5px] min-w-0 break-words">{children}</span>
    </div>
  );
}

/** A colour: the variables holding it first, then a swatch (from the parsed hex only) and its hex, or the computed string. */
function Colour({ value, vars = [] }: { value: string | undefined; vars?: readonly string[] }) {
  const hex = cssHex(value);
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0 flex-wrap">
      {vars.slice(0, 3).map((v) => (
        <span key={v} className="h-[18px] px-1 rounded-[4px] border border-line-3 bg-card font-mono text-[11px] text-link" title={`The variable ${v} holds this colour`}>
          var({v})
        </span>
      ))}
      <span aria-hidden className={cn('w-3.5 h-3.5 shrink-0 rounded-[3px] border border-line-3', !hex && 'bg-[repeating-linear-gradient(45deg,#343A44_0_2px,transparent_2px_4px)]')} style={hex ? { background: hex } : undefined} />
      <span className="font-mono text-[11.5px] text-ink truncate">{colourLabel(value)}</span>
    </span>
  );
}

/** Margin › border › padding › content, as in the browser's DevTools. */
function BoxDiagram({ sel }: { sel: PreviewSelected }) {
  const { margin: m, border: b, padding: p } = sel.box;
  const ring = (label: string, s: typeof m, cls: string, inner: ReactNode) => (
    <div className={cn('relative rounded-[6px] border px-6 py-4 text-center', cls)}>
      <span className="absolute left-1.5 top-0.5 text-[10px] text-ink-3">{label}</span>
      <span className="absolute left-1/2 -translate-x-1/2 top-0.5 text-[10.5px] font-mono">{round(s.top)}</span>
      <span className="absolute left-1/2 -translate-x-1/2 bottom-0.5 text-[10.5px] font-mono">{round(s.bottom)}</span>
      <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[10.5px] font-mono">{round(s.left)}</span>
      <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10.5px] font-mono">{round(s.right)}</span>
      {inner}
    </div>
  );
  const sides = (s: typeof m) => `${round(s.top)} ${round(s.right)} ${round(s.bottom)} ${round(s.left)}`;
  return (
    <div role="img" aria-label={`Box model: margin ${sides(m)}, border ${sides(b)}, padding ${sides(p)}, content ${sizeLabel(sel)}`} className="text-ink-2 select-none">
      {ring(
        'margin',
        m,
        'border-dashed border-line-3',
        ring('border', b, 'border-line-3 bg-card', ring('padding', p, 'border-line-3 border-dashed bg-raised', <div className="rounded-[4px] bg-selected px-2 py-1 font-mono text-[11px] text-ink">{sizeLabel(sel)}</div>)),
      )}
    </div>
  );
}

/** Design panel › Image: the alt text (applied on Enter or leaving the field) and Replace (a file picker). */
function ImageSection({ alt, onAlt, onReplace, autoFocus, disabled }: NonNullable<DesignPanelEdit['image']> & { disabled: boolean }) {
  const [value, setValue] = useState(alt);
  useEffect(() => setValue(alt), [alt]);
  const field = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) field.current?.focus();
  }, [autoFocus]);
  const id = useId();
  const commit = () => {
    if (value !== alt) onAlt(value);
  };
  return (
    <Section title="Image">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="text-[12px] text-ink-3 shrink-0">
          Alt text
        </label>
        <input
          id={id}
          ref={field}
          value={value}
          maxLength={300}
          disabled={disabled}
          placeholder="Describe the image"
          onChange={(e) => setValue(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              setValue(alt);
            }
          }}
          className="flex-1 min-w-0 h-7 px-2 rounded-md border border-line-3 bg-card text-ink text-[12px] outline-none focus:border-accent disabled:opacity-60"
        />
      </div>
      <div>
        <Button size={28} icon="image" disabled={disabled} onClick={() => picker.current?.click()} title="Choose another image file: it is copied into the design's assets folder">
          Replace…
        </Button>
        <input
          ref={picker}
          type="file"
          accept={IMAGE_ACCEPT}
          hidden
          aria-label="Replace image file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) onReplace(f);
          }}
        />
      </div>
    </Section>
  );
}

/** Make a block: name the selection, and Assets lists it (on every page of the design) to insert copies. */
function BlockSection({ name, onMake, taken, suggestion, disabled }: NonNullable<DesignPanelEdit['block']> & { suggestion: string; disabled: boolean }) {
  const [naming, setNaming] = useState<string | null>(null);
  const id = useId();
  if (naming !== null) {
    const on = naming.trim() ? (taken?.(naming) ?? null) : null;
    const done = (v: string | null) => {
      // A taken name keeps the field open (Enter); a click away gives up.
      if (v !== null && on) return;
      setNaming(null);
      if (v !== null && v.trim()) onMake(v);
    };
    return (
      <Section title="Block">
        <div className="flex items-center gap-2">
          <label htmlFor={id} className="text-[12px] text-ink-3 shrink-0">
            Block name
          </label>
          <input
            id={id}
            autoFocus
            value={naming}
            maxLength={100}
            onChange={(e) => setNaming(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                done(naming);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                done(null);
              }
            }}
            onBlur={() => (on ? setNaming(null) : done(naming))}
            aria-invalid={!!on}
            aria-describedby={on ? `${id}-taken` : undefined}
            className="flex-1 min-w-0 h-7 px-2 rounded-md border border-accent bg-card text-ink text-[12px] outline-none"
          />
        </div>
        {on && (
          <p id={`${id}-taken`} role="alert" className="m-0 mt-1 text-[11.5px] text-warn">
            “{naming.trim()}” is already a block (on {on}). Choose another name.
          </p>
        )}
      </Section>
    );
  }
  return (
    <Section title="Block">
      {name ? (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[12px] text-ink-2 min-w-0 truncate">
            A reusable block: <strong className="font-semibold text-ink">{name}</strong>
          </span>
          <Button size={28} variant="ghost" disabled={disabled} onClick={() => onMake('')}>
            Stop being a block
          </Button>
        </div>
      ) : (
        <div>
          <Button size={28} icon="frame" disabled={disabled} onClick={() => setNaming(suggestion.charAt(0).toUpperCase() + suggestion.slice(1))} title="Name it, and Assets lists it on every page of the design to insert copies">
            Make a block
          </Button>
        </div>
      )}
    </Section>
  );
}

const MEASURE_SIDES = [
  ['top', 'Up'],
  ['right', 'Right'],
  ['bottom', 'Down'],
  ['left', 'Left'],
] as const;

export function DesignPanel({ selection: sel, measure, onNav, styles = null, stylesTab, edit, arrange, vars, note, sheet, onLayers }: DesignPanelProps) {
  const phone = usePhone();
  const touch = useTouch();
  const headingId = useId();
  const hintId = useId();

  const copy = async (what: 'css' | 'tailwind') => {
    if (!sel) return;
    const text = what === 'css' ? selectionCss(sel) : selectionTailwind(sel);
    try {
      await navigator.clipboard.writeText(text);
      trackDesignSelect(what === 'css' ? 'copy_css' : 'copy_tailwind');
      toast(what === 'css' ? 'Copied the CSS' : 'Copied the Tailwind classes', 'success');
    } catch {
      toast('Could not copy to the clipboard', 'warning');
    }
  };

  // Keyboard on the selection's header, as in the frame: Enter / Shift+Enter, Tab / Shift+Tab. Only
  // when there is somewhere to go, so Tab still moves focus on from the last sibling.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!sel || e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const to: SelectNav | null = e.key === 'Enter' ? (e.shiftKey ? 'parent' : 'child') : e.key === 'Tab' ? (e.shiftKey ? 'prev' : 'next') : null;
    if (!to || !sel.nav[to as 'parent' | 'child' | 'next' | 'prev']) return;
    e.preventDefault();
    onNav(to);
  };

  const s = sel?.style;
  const flex = !!s?.display && /flex/.test(s.display);
  const grid = !!s?.display && /grid/.test(s.display);
  const gap = sel ? gapOf(sel) : null;
  const border = sel ? borderOf(sel) : null;
  const textStyle = sel?.text && s ? textStyleFor(styles, s) : undefined;

  return (
    <ResizableAside
      panel={PANELS.artifactsDesign}
      sheet={{ ...sheet, half: true, title: 'Design' }}
      aria-labelledby={headingId}
      // On a phone all of it scrolls under the heading: half a screen has no room for footers that stay.
      className="min-h-0 flex flex-col rounded-xl border border-line-2 bg-panel box-border overflow-hidden phone:overflow-y-auto phone:relative"
      onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
        // F2: edit the selection's text in place, from anywhere in the panel but a field being typed in.
        if (e.key !== 'F2' || !edit?.onEditText || edit.blocked || e.ctrlKey || e.metaKey || e.altKey) return;
        if ((e.target as Element | null)?.closest?.('input, select, textarea, [contenteditable="true"]')) return;
        e.preventDefault();
        edit.onEditText();
      }}
    >
      <div className="h-10 phone:h-11 shrink-0 px-3 phone:pr-0 flex items-center border-b border-line phone:sticky phone:top-0 phone:z-20 phone:bg-panel">
        <h2 id={headingId} className="m-0 phone:flex-1 text-[12.5px] font-semibold text-ink">
          Design
        </h2>
        {phone && (
          <>
            {edit && (edit.pending.canUndo || edit.pending.canRedo) && (
              <IconButton icon="undo" aria-label="Undo the last change" disabled={!edit.pending.canUndo || edit.pending.saving} onClick={edit.onUndo} />
            )}
            {onLayers && (
              <Button size={28} variant="ghost" onClick={onLayers}>
                Layers
              </Button>
            )}
            <IconButton icon="close" aria-label="Close Design" onClick={sheet.onClose} />
          </>
        )}
      </div>
      {note && (
        <p role="note" className="m-0 px-3 py-2 text-[11.5px] leading-[1.45] text-ink-2 border-b border-line">
          {note}
        </p>
      )}
      {!sel ? (
        <div className="flex-1 min-h-0 overflow-auto phone:flex-none phone:overflow-visible">
          <p className="m-0 px-3 pt-3 pb-2 text-[12.5px] text-ink-3 leading-[1.5] border-b border-line">
            {touch
              ? 'Tap an element in the preview to see its size, layout, type and colours. A tap on the empty page clears it.'
              : 'Click an element in the preview to see its size, layout, type and colours. With one selected, hold Alt over another to measure the distance between them; Esc or a click on the empty page clears it.'}
          </p>
          {stylesTab && (
            <div role="region" aria-label="Styles">
              {stylesTab}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-auto phone:flex-none phone:overflow-visible">
          {arrange && <ArrangeSection arrange={arrange} {...(edit?.blocked ? { blocked: edit.blocked } : {})} {...(edit ? { editing: sel.tag } : {})} />}
          {sel.path.length > 0 && (
            <nav aria-label="Ancestors" className="px-3 pt-2.5">
              <ol className="m-0 p-0 list-none flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[11.5px] font-mono">
                {sel.path.map((c, i) => (
                  <li key={i} className="flex items-center gap-1">
                    <button type="button" className="text-link hover:underline rounded-[4px] px-0.5 touch:min-h-11 touch:px-1.5" onClick={() => onNav('up', sel.path.length - i)}>
                      {c.tag}
                      {c.label}
                    </button>
                    <span aria-hidden className="text-ink-4">
                      ›
                    </span>
                  </li>
                ))}
                <li aria-current="location" className="text-ink px-0.5">
                  {sel.tag}
                </li>
              </ol>
            </nav>
          )}
          <div
            tabIndex={0}
            role="group"
            aria-label={`Selected: ${sel.tag}, ${sizeLabel(sel)}`}
            aria-describedby={hintId}
            onKeyDown={onKeyDown}
            className="mx-3 mt-2 mb-2.5 px-2 py-1.5 rounded-md border border-accent bg-selected flex flex-col gap-0.5 outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span className="font-mono text-[11.5px] text-ink truncate" title={sel.selector}>
              {sel.selector}
            </span>
            {sel.text && <span className="text-[12px] text-ink-2 truncate">&ldquo;{sel.text}&rdquo;</span>}
            {edit?.source && (
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="font-mono text-[11px] text-ink-3 truncate min-w-0" title={`Written in ${edit.source.label}`}>
                  {edit.source.label}
                </span>
                {edit.source.onShow && (
                  <button
                    type="button"
                    onClick={edit.source.onShow}
                    disabled={!!edit.source.off}
                    className="shrink-0 touch:min-h-11 text-[11.5px] text-link hover:underline disabled:text-ink-3 disabled:no-underline rounded-[4px] px-0.5"
                    title={edit.source.off ?? `Open Code at ${edit.source.label}`}
                  >
                    Show in Code
                  </button>
                )}
              </span>
            )}
            <span id={hintId} className="sr-only">
              Enter selects the first child, Shift+Enter the parent, Tab and Shift+Tab the next and previous sibling. Escape clears the selection; Escape again stops selecting.
            </span>
          </div>

          {/* By touch the way in to the text is the first thing under the element: there is no double click to know about. */}
          {touch && sel.textOnly && edit?.onEditText && (
            <div className="mx-3 mb-2.5">
              <Button size={28} icon="pencil" disabled={!!edit.blocked} onClick={edit.onEditText}>
                Edit text
              </Button>
            </div>
          )}

          {measure && (
            <Section title="Distance">
              <Wide label="To">{measure.tag}</Wide>
              <Props items={MEASURE_SIDES.map(([k, label]) => measure.distances[k] !== undefined && [label, `${round(measure.distances[k]!)}px`])} />
            </Section>
          )}

          {edit && (edit.blocked || edit.askReason) && (
            <p role="note" className={cn('mx-3 mb-2 mt-0 px-2 py-1.5 rounded-md text-[11.5px] leading-[1.45] border', edit.blocked ? 'border-line-3 text-ink-3' : 'border-warn-line text-ink-2')}>
              {edit.blocked ?? edit.askReason}
            </p>
          )}
          {edit && !edit.blocked && !edit.askReason && edit.instances && (
            <p role="note" className="mx-3 mb-2 mt-0 px-2 py-1.5 rounded-md text-[11.5px] leading-[1.45] border border-line-3 text-ink-2">
              <strong className="font-semibold text-ink">Edits all {edit.instances}</strong>: this element is made {edit.instances} times from one place in the code, so a change here changes every one of them.
            </p>
          )}
          {edit?.textNote && !edit.blocked && (
            <p role="note" className="mx-3 mb-2 mt-0 px-2 py-1.5 rounded-md text-[11.5px] leading-[1.45] border border-line-3 text-ink-3">
              {edit.textNote}
            </p>
          )}
          {edit?.classes && <ClassChips {...edit.classes} disabled={!!edit.blocked || edit.classes.disabled} />}
          {edit?.image && <ImageSection key={`image|${sel.page}|${sel.src ?? sel.selector}`} {...edit.image} disabled={!!edit.blocked} />}
          {edit?.block && <BlockSection key={`block|${sel.page}|${sel.src ?? sel.selector}`} {...edit.block} suggestion={sel.tag} disabled={!!edit.blocked} />}
          {edit ? (
            <DesignEditor
              sel={sel}
              blocked={edit.blocked}
              onStyle={edit.onStyle}
              fonts={edit.fonts}
              swatches={edit.swatches}
              styles={styles}
              {...(edit.changed ? { changed: edit.changed } : {})}
              {...(edit.onReset ? { onReset: edit.onReset } : {})}
              {...(edit.onEditText ? { onEditText: edit.onEditText } : {})}
              {...(edit.colourVars ? { colourVars: edit.colourVars } : {})}
            />
          ) : (
          <>
          <Section title="Layout">
            <Props
              items={[
                ['W', round(sel.rect.w)],
                ['H', round(sel.rect.h)],
                s?.display && ['Display', s.display],
                s?.position && s.position !== 'static' && ['Position', s.position],
                flex && s?.flexDirection && ['Direction', s.flexDirection],
                flex && s?.flexWrap && s.flexWrap !== 'nowrap' && ['Wrap', s.flexWrap],
                (flex || grid) && s?.justifyContent && s.justifyContent !== 'normal' && ['Justify', s.justifyContent],
                (flex || grid) && s?.alignItems && s.alignItems !== 'normal' && ['Align', s.alignItems],
                (flex || grid) && gap && ['Gap', gap.row === gap.column ? gap.row : `${gap.row} ${gap.column}`],
              ]}
            />
            {grid && s?.gridTemplateColumns && s.gridTemplateColumns !== 'none' && <Wide label="Columns">{s.gridTemplateColumns}</Wide>}
            {grid && s?.gridTemplateRows && s.gridTemplateRows !== 'none' && <Wide label="Rows">{s.gridTemplateRows}</Wide>}
            <BoxDiagram sel={sel} />
          </Section>

          {sel.text && (
            <Section title="Text">
              {textStyle && <Wide label="Style">{textStyleLabel(textStyle)}</Wide>}
              {s?.fontFamily && <Wide label="Font">{s.fontFamily}</Wide>}
              <Props
                single
                items={[
                  s?.fontSize && ['Size', s.fontSize],
                  s?.fontWeight && ['Weight', s.fontWeight],
                  s?.lineHeight && ['Line height', s.lineHeight],
                  s?.letterSpacing && ['Letter spacing', s.letterSpacing],
                  s?.textAlign && ['Align', s.textAlign],
                ]}
              />
              {s?.color && (
                <Wide label="Colour">
                  <Colour value={s.color} vars={variablesForColour(styles, s.color)} />
                </Wide>
              )}
            </Section>
          )}

          <Section title="Fill">
            {!isTransparent(s?.backgroundColor) && <Colour value={s?.backgroundColor} vars={variablesForColour(styles, s?.backgroundColor)} />}
            {s?.backgroundImage && <Wide label="Gradient">{s.backgroundImage}</Wide>}
            {isTransparent(s?.backgroundColor) && !s?.backgroundImage && <span className="text-[12px] text-ink-3">None</span>}
          </Section>

          <Section title="Stroke">
            {border ? (
              <>
                <Props
                  items={[
                    ['Width', border.uniform ? `${round(border.widths.top)}px` : `${round(border.widths.top)} ${round(border.widths.right)} ${round(border.widths.bottom)} ${round(border.widths.left)}`],
                    ['Style', border.style],
                  ]}
                />
                <Colour value={s?.borderColor} />
              </>
            ) : (
              <span className="text-[12px] text-ink-3">None</span>
            )}
          </Section>

          <Section title="Radius">
            <span className="font-mono text-[11.5px] text-ink">{s?.borderRadius && s.borderRadius !== '0px' ? s.borderRadius : '0'}</span>
          </Section>

          <Section title="Effects">
            {s?.boxShadow && s.boxShadow !== 'none' ? <Wide label="Shadow">{s.boxShadow}</Wide> : <span className="text-[12px] text-ink-3">None</span>}
          </Section>

          <Section title="Opacity">
            <span className="font-mono text-[11.5px] text-ink">{s?.opacity ? `${Math.round(Number(s.opacity) * 100)}%` : '100%'}</span>
          </Section>
          </>
          )}

        </div>
      )}
      {vars && vars.count > 0 && <VariablesBar {...vars} />}
      {edit && <PendingBar edit={edit} />}
      <div className="shrink-0 p-3 border-t border-line flex flex-wrap gap-2">
        <Button size={28} icon="copy" disabled={!sel} onClick={() => void copy('css')}>
          Copy CSS
        </Button>
        <Button size={28} icon="copy" disabled={!sel} onClick={() => void copy('tailwind')}>
          Copy as Tailwind
        </Button>
      </div>
    </ResizableAside>
  );
}
