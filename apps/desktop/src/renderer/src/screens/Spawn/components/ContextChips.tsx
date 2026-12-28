import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { ContextChip } from '@oide/protocol';
import { Button, Chip, SegmentedControl, cn, fieldClass } from '@oide/ui';
import { AttachFileButton, SketchButton, useImagePreview, type AttachmentsState } from '../../../components/Attachments';
import { attachmentBytes, attachmentName, formatSize, imageSrc } from '../../../lib/attachments';
import { ArtifactPicker } from '../../../components/ArtifactPicker';
import { isImeComposing } from '../../../lib/ime';
import { OnceTip } from '../../../components/OnceTip';

/** The first of the Spawn dialog's tips (then Work in and Minimize, see Spawn/index.tsx). */
const CONTEXT_TIP_DELAY_MS = 800;

type Kind = ContextChip['kind'];

/** By touch a chip is as high as a finger, as the buttons beside it; a long name never leaves a phone's window. */
const CHIP = 'touch:h-11 touch:px-3 touch:rounded-[22px] phone:max-w-full';

export function chipLabel(c: ContextChip): string {
  if (c.kind === 'artifact') return c.title;
  if (c.kind === 'file') return c.title ?? c.path;
  return c.title ?? c.url.replace(/^https?:\/\//, '');
}

function chipKey(c: ContextChip): string {
  return c.kind === 'artifact' ? `a:${c.id}` : c.kind === 'file' ? `f:${c.path}` : `u:${c.url}`;
}

/**
 * "Context: [Main window v2] [src/shell/StatusBar.tsx] [+ Artifact, file or URL]" under the goal.
 * `attachments`: screenshots and files pasted, dropped or picked for the goal, as chips in the same row
 * (images with a thumbnail; click one to preview it, or a sketch to edit it), plus the Attach file and Sketch buttons;
 * they go with the first message.
 */
export function ContextChips({
  value,
  onChange,
  projectId,
  attachments,
  kinds = ['artifact', 'file', 'url'],
  tip = true,
  trailing,
  max,
  exclude = [],
}: {
  value: ContextChip[];
  onChange: (next: ContextChip[]) => void;
  projectId: string;
  attachments?: AttachmentsState;
  /** The kinds of context offered (Plan with an agent: artifacts and files, no URLs). */
  kinds?: readonly Kind[];
  /** Spawn's one-time tip on the trigger. */
  tip?: boolean;
  /** More controls at the end of the row (Plan with an agent: its "Add image" button). */
  trailing?: ReactNode;
  /** The most chips the row holds (Plan with an agent: `BOARD_PLAN_LIMITS.context`); none: no limit (Spawn). */
  max?: number;
  /** Artifact ids never offered (Plan with an agent: the board being planned). */
  exclude?: readonly string[];
}) {
  const [adding, setAdding] = useState(false);
  const preview = useImagePreview(attachments);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const limitId = useId();
  const full = max !== undefined && value.length >= max;
  // Several at once (the artifact picker), in the order picked; never past `max`, never a chip twice.
  const add = (list: readonly ContextChip[]) => {
    const next = [...value];
    for (const c of list) {
      if (max !== undefined && next.length >= max) break;
      if (!next.some((v) => chipKey(v) === chipKey(c))) next.push(c);
    }
    if (next.length !== value.length) onChange(next);
    setAdding(false);
    triggerRef.current?.focus();
  };
  const taken = [...exclude, ...value.flatMap((c) => (c.kind === 'artifact' ? [c.id] : []))];
  // Closing the panel from inside it (Add, Cancel, Esc) would drop focus to <body>; send it back to the trigger.
  const cancelAdding = () => {
    setAdding(false);
    triggerRef.current?.focus();
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-1.5 flex-wrap items-center" role="group" aria-label="Context for the agent">
        <span className="text-[12px] text-ink-3">Context:</span>
        {value.map((c) => (
          <Chip
            key={chipKey(c)}
            icon={c.kind === 'artifact' ? 'artifacts' : c.kind === 'file' ? 'file' : 'link'}
            iconColor={c.kind === 'artifact' ? 'var(--color-link)' : undefined}
            onRemove={() => onChange(value.filter((v) => chipKey(v) !== chipKey(c)))}
            removeLabel={`Remove ${chipLabel(c)}`}
            className={cn(CHIP, c.kind === 'file' && 'font-mono text-[11.5px]!')}
          >
            <span className="phone:truncate">{chipLabel(c)}</span>
          </Chip>
        ))}
        {attachments?.items.map(({ key, attachment: a }) => {
          const name = attachmentName(a);
          // A sketch's thumbnail reopens the Sketch canvas (Edit sketch) instead of the preview.
          const sketch = key in attachments.sketches;
          return (
            <Chip key={key} icon={a.kind === 'file' ? 'file' : undefined} onRemove={() => attachments.remove(key)} removeLabel={`Remove ${name}`} title={a.kind === 'file' ? a.path : name} className={cn(CHIP, 'max-w-[240px]')}>
              {a.kind === 'image' ? (
                <button
                  type="button"
                  aria-label={sketch ? `Edit ${name}` : `Preview ${name}`}
                  title={sketch ? 'Edit sketch' : undefined}
                  onClick={() => (sketch ? attachments.openSketch(key) : preview.open(key))}
                  className={`inline-flex items-center gap-1.5 min-w-0 touch:min-h-11 p-0 border-0 bg-transparent text-inherit hover:text-link ${sketch ? 'cursor-pointer' : 'cursor-zoom-in'}`}
                >
                  <img src={imageSrc(a)} alt="" className="w-4 h-4 rounded-[3px] object-cover" />
                  <span className="truncate">{name}</span>
                </button>
              ) : (
                <span className="truncate">{name}</span>
              )}
              <span className="font-mono text-[11px] text-ink-3">{formatSize(attachmentBytes(a))}</span>
            </Chip>
          );
        })}
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={adding}
          // aria-disabled, not disabled: focus comes back here after the add that fills the row, and
          // a disabled button would drop it to <body>; the note next to it says why.
          aria-disabled={full || undefined}
          aria-describedby={full ? limitId : undefined}
          onClick={() => !full && setAdding((a) => !a)}
          className={`h-[26px] touch:h-11 px-2.5 rounded-[13px] touch:rounded-[22px] border border-dashed border-line-hover bg-transparent text-ink-2 text-[12px] ${full ? 'opacity-50 cursor-default' : 'hover:text-ink hover:border-ink-4'}`}
        >
          {addLabel(kinds)}
        </button>
        {full && (
          <span id={limitId} className="text-[12px] text-ink-3">
            Up to {max} items of context
          </span>
        )}
        {attachments && <AttachFileButton state={attachments} variant="pill" />}
        {attachments && <SketchButton state={attachments} surface="spawn" variant="pill" />}
        {trailing}
      </div>
      {tip && (
        <OnceTip id="spawn.context" byTouch="Add an artifact (a design, doc or board), a file in the project or a link, and the agent reads it before it starts. Attach file adds other files and screenshots." anchorRef={triggerRef} inDialog placement="bottom" delayMs={CONTEXT_TIP_DELAY_MS} title="Give it what it needs">
          Add an artifact (a design, doc or board), a file in the project or a link, and the agent reads it before it
          starts. You can also paste or drop files and screenshots into the goal.
        </OnceTip>
      )}
      {attachments?.error && (
        <span className="text-[12px] text-bad" role="alert">
          {attachments.error}
        </span>
      )}
      {adding && !full && (
        <AddContext
          projectId={projectId}
          kinds={kinds}
          exclude={taken}
          room={max === undefined ? Infinity : max - value.length}
          limitNote={`Up to ${max} items of context`}
          triggerRef={triggerRef}
          onAdd={add}
          onCancel={cancelAdding}
        />
      )}
      {preview.dialog}
    </div>
  );
}

const KIND_LABELS: Record<Kind, string> = { artifact: 'Artifact', file: 'File', url: 'URL' };

/** "+ Artifact, file or URL" for the kinds offered. */
function addLabel(kinds: readonly Kind[]): string {
  const words = kinds.map((k, i) => (i === 0 ? KIND_LABELS[k] : k === 'url' ? 'URL' : KIND_LABELS[k].toLowerCase()));
  return `+ ${words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}` : words[0]}`;
}

function AddContext({
  projectId,
  kinds,
  exclude,
  room,
  limitNote,
  triggerRef,
  onAdd,
  onCancel,
}: {
  projectId: string;
  kinds: readonly Kind[];
  /** Artifact ids not to offer: the ones already chips and the host's own. */
  exclude: readonly string[];
  /** How many more chips fit (Infinity: no limit). */
  room: number;
  limitNote: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onAdd: (list: ContextChip[]) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const pickerId = useId();
  const [kind, setKind] = useState<Kind>(kinds[0] ?? 'artifact');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);

  // Opening the panel moves focus into it (to the selected kind), so the keyboard is not left on
  // the trigger and Esc closes the panel, not the whole Spawn dialog.
  useEffect(() => {
    groupRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
  }, []);

  useEffect(() => {
    setError(null);
    if (kind !== 'artifact') inputRef.current?.focus();
  }, [kind]);

  // File and URL: one chip from the text field (the artifact picker adds its own, several at once).
  const submit = () => {
    const v = text.trim();
    if (!v) return setError(kind === 'file' ? 'Type a path in the project.' : 'Type a URL.');
    if (kind === 'url') {
      try {
        const u = new URL(v);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocol');
      } catch {
        return setError('That is not a valid http(s) URL.');
      }
      return onAdd([{ kind: 'url', url: v }]);
    }
    if (/^([a-z]:)?[\\/]/i.test(v) || v.split(/[\\/]/).includes('..')) return setError('Use a path relative to the project, without "..".');
    return onAdd([{ kind: 'file', path: v.replace(/\\/g, '/') }]);
  };

  return (
    <div
      ref={groupRef}
      className="flex flex-col gap-2.5 p-3 rounded-lg border border-line-2 bg-panel"
      role="group"
      aria-label="Add context"
      onKeyDown={(e) => {
        // The Dialog closes on Esc from its own React onKeyDown; stopping propagation here keeps it open.
        if (isImeComposing(e)) {
          // Enter or Esc for the input method: neither submits nor closes the Dialog.
          e.stopPropagation();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
          return;
        }
        // The artifact picker handles its own Enter (Add N, or the row under the cursor).
        if (e.key === 'Enter' && kind !== 'artifact' && !e.ctrlKey && !e.metaKey && (e.target as HTMLElement).tagName !== 'BUTTON') {
          e.preventDefault();
          submit();
        }
      }}
    >
      <SegmentedControl
        label="Kind of context"
        variant="inset"
        value={kind}
        onChange={setKind}
        options={kinds.map((k) => ({ value: k, label: KIND_LABELS[k] }))}
        className="self-start"
      />
      {kind === 'artifact' ? (
        <ArtifactPicker
          inline
          id={pickerId}
          projectId={projectId}
          triggerRef={triggerRef}
          exclude={exclude}
          max={room}
          verb="Add"
          limitNote={limitNote}
          allTakenNote="Every artifact here is already in the context."
          onPick={(list) => onAdd(list.map((a) => ({ kind: 'artifact', id: a.id, title: a.title })))}
          onClose={onCancel}
        />
      ) : (
        <div className="flex items-center gap-2 phone:flex-wrap phone:justify-end">
          <label htmlFor={id} className="sr-only">
            {kind === 'file' ? 'File path in the project' : 'URL'}
          </label>
          <input
            id={id}
            ref={inputRef}
            type={kind === 'url' ? 'url' : 'text'}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              // The error was about the old text; it goes as soon as the user fixes it.
              setError(null);
            }}
            placeholder={kind === 'file' ? 'src/shell/StatusBar.tsx' : 'https://…'}
            aria-invalid={error ? true : undefined}
            className={fieldClass(34, 'chrome', Boolean(error), cn('flex-1 phone:basis-full', kind === 'file' && 'font-mono text-[12.5px]!'))}
          />
          <Button size={32} variant="primary" onClick={submit}>
            Add
          </Button>
          <Button size={32} variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
      {error && (
        <span className="text-[12px] text-bad" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
