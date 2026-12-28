/**
 * "Columns and properties" (ADR 0022): everything about a board's shape in one keyboard-friendly
 * dialog. Columns (name, colour, order, delete with where their cards go) and properties (name,
 * type, shown on cards, order, delete; options of selects with name and colour). Each change is a
 * board operation saved at once; names save when the field loses focus or on Enter.
 * On a phone a name has a line of its own, with its colour, role or type and its buttons under it.
 */
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { BOARD_COLORS, BOARD_PROPERTY_TYPES, BOARD_SOURCES_MAX, ISSUE_SYNC_REASON_TEXT, IssueLabel, resolveRoles, type BoardColor, type BoardColumn, type BoardOp, type BoardOpResult, type BoardProperty, type BoardPropertyType, type BoardRole, type BoardSource, type KanbanBoard } from '@oide/protocol';
import { Button, Checkbox, Dialog, IconButton, Select, Tabs, cn, tabPanelProps } from '@oide/ui';
import { OnceTip } from '../../../components/OnceTip';
import { plural } from '../../../lib/format';
import { lastSyncText, type IssueSync } from './issueSync';
import { chipStyle, COLOR_LABEL, PROPERTY_TYPE_LABEL, roleOfColumn, ROLE_LABEL, setRoleOp, typeChangeLoss } from './boardModel';

/** A row's name: on a phone the first line, alone. */
const NAME_LINE = 'phone:order-first phone:basis-full';
/** A row's buttons: one group at the end of a phone's last line, no box of their own elsewhere. */
const ROW_BUTTONS = 'contents phone:flex phone:ml-auto phone:gap-2';

/** Saves a name still being typed before its field goes away: a tap on an iPhone does not take the focus from it, and a removed field gets no blur. */
function saveTyped(): void {
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
}

type Apply = (ops: BoardOp[]) => Promise<BoardOpResult[] | null>;
const COLOR_OPTIONS = BOARD_COLORS.map((c) => ({ value: c, label: COLOR_LABEL[c] }));
const ROLE_OPTIONS = [{ value: '', label: 'No role' }, ...(['queue', 'inProgress', 'inReview', 'done'] as const).map((r) => ({ value: r, label: ROLE_LABEL[r] }))];

type SettingsTab = 'columns' | 'properties' | 'sources';

export function BoardSettings({
  board,
  apply,
  onClose,
  initialTab = 'properties',
  issues,
  onOpenReadiness,
}: {
  board: KanbanBoard;
  apply: Apply;
  onClose: () => void;
  initialTab?: SettingsTab;
  issues?: IssueSync;
  /** Boards of a project: closes this dialog and opens the Autopilot readiness panel. */
  onOpenReadiness?: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const tabsId = useId();
  const close = () => {
    saveTyped();
    onClose();
  };
  return (
    <Dialog
      open
      onClose={close}
      title="Columns and properties"
      description="Changes save as you make them; History keeps every version."
      width={620}
      footer={
        <>
          {onOpenReadiness && (
            <Button
              size={32}
              variant="ghost"
              onClick={() => {
                saveTyped();
                onOpenReadiness();
              }}
            >
              Autopilot readiness…
            </Button>
          )}
          <Button size={32} variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      {/* On a phone the dialog's body is the one thing that scrolls. */}
      <div className="flex flex-col gap-3 min-h-[320px] phone:min-h-0 phone:shrink-0">
        <Tabs
          idPrefix={tabsId}
          label="Board settings"
          value={tab}
          onChange={(t) => {
            saveTyped();
            setTab(t);
          }}
          tabs={[
            { id: 'properties' as const, label: 'Properties' },
            { id: 'columns' as const, label: 'Columns' },
            { id: 'sources' as const, label: 'Sources' },
          ]}
        />
        <div {...tabPanelProps(tabsId, tab)} className="flex flex-col gap-3 max-h-[52vh] overflow-y-auto pr-1 phone:max-h-none phone:overflow-visible phone:pr-0">
          {tab === 'columns' ? <ColumnsTab board={board} apply={apply} /> : tab === 'sources' ? <SourcesTab board={board} apply={apply} issues={issues} /> : <PropertiesTab board={board} apply={apply} />}
        </div>
      </div>
    </Dialog>
  );
}

/** A name field that saves on blur or Enter (and shows a newer saved name when not being edited). */
function NameField({ label, value, onSave, className }: { label: string; value: string; onSave: (name: string) => void; className?: string }) {
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    const n = draft.trim();
    if (n && n !== value) onSave(n);
    else setDraft(value);
  };
  return (
    <input
      aria-label={label}
      value={draft}
      maxLength={100}
      onFocus={() => setEditing(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          // Esc puts the name back; the dialog stays open.
          e.stopPropagation();
          setDraft(value);
          setEditing(false);
        }
      }}
      className={cn('touch:min-h-11', NAME_LINE, className ?? 'h-8 flex-1 min-w-0 px-2 rounded-md border border-line-3 bg-card text-[13px] text-ink outline-none focus:border-accent')}
    />
  );
}

function ColorPick({ label, value, onChange }: { label: string; value: BoardColor; onChange: (c: BoardColor) => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 phone:flex-[1_1_8rem]">
      <span aria-hidden="true" className="w-3 h-3 rounded-full border" style={{ background: chipStyle(value).color, borderColor: chipStyle(value).borderColor }} />
      <Select label={label} hideLabel size={28} value={value} onChange={(e) => onChange(e.target.value as BoardColor)} options={COLOR_OPTIONS} className="w-[96px] phone:w-full" containerClassName="phone:flex-1" />
    </span>
  );
}

function ColumnsTab({ board, apply }: { board: KanbanBoard; apply: Apply }) {
  const [name, setName] = useState('');
  const firstRole = useRef<HTMLSelectElement>(null);
  const hasRoles = board.columns.some((c) => roleOfColumn(board, c.id) !== null);
  const counts = new Map(board.columns.map((c) => [c.id, board.cards.filter((x) => x.column === c.id).length]));
  return (
    <>
      <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">
        Roles: the <strong className="text-ink-2">Queue</strong> holds the cards a person approved for agents (moving a card there yourself approves it);{' '}
        <strong className="text-ink-2">In progress</strong> and <strong className="text-ink-2">In review</strong> are where agents move their cards;{' '}
        <strong className="text-ink-2">Done</strong> columns close a card, so the cards waiting for it are no longer blocked. One column per role, except Done.
      </p>
      <ol className="list-none m-0 p-0 flex flex-col gap-2">
        {board.columns.map((c, i) => (
          <ColumnRow key={c.id} board={board} column={c} index={i} count={counts.get(c.id) ?? 0} apply={apply} roleRef={i === 0 ? firstRole : undefined} />
        ))}
      </ol>
      <OnceTip id="board.roles" anchorRef={firstRole} when={hasRoles} placement="bottom" title="Column roles" inDialog>
        Roles tell oIDE which column is the queue and which columns mean done. Approvals, Blocked by and Autopilot use them.
      </OnceTip>
      <form
        className="flex items-center gap-2 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          const n = name.trim();
          if (n) void apply([{ op: 'add_column', name: n }]).then((r) => r && setName(''));
        }}
      >
        <input
          aria-label="New column name"
          placeholder="New column"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          className="h-8 flex-1 min-w-0 touch:min-h-11 px-2 rounded-md border border-line-3 bg-card text-[13px] text-ink outline-none focus:border-accent placeholder:text-ink-4"
        />
        <Button size={32} type="submit" icon="plus" disabled={!name.trim()}>
          Add column
        </Button>
      </form>
    </>
  );
}

function ColumnRow({ board, column: c, index: i, count, apply, roleRef }: { board: KanbanBoard; column: BoardColumn; index: number; count: number; apply: Apply; roleRef?: RefObject<HTMLSelectElement | null> }) {
  const [deleting, setDeleting] = useState(false);
  const others = board.columns.filter((x) => x.id !== c.id);
  const [to, setTo] = useState(others[0]?.id ?? '');
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-line-2 bg-card p-2">
      <div className="flex items-center gap-2 phone:flex-wrap">
        <ColorPick label={`Colour of ${c.name}`} value={c.color} onChange={(color) => void apply([{ op: 'update_column', column: c.id, color }])} />
        <NameField label={`Name of column ${c.name}`} value={c.name} onSave={(n) => void apply([{ op: 'update_column', column: c.id, name: n }])} />
        <Select
          ref={roleRef}
          label={`Role of ${c.name}`}
          hideLabel
          size={28}
          value={roleOfColumn(board, c.id) ?? ''}
          onChange={(e) => void apply([setRoleOp(board, c.id, (e.target.value || null) as BoardRole | null)])}
          options={ROLE_OPTIONS}
          className="w-[112px] phone:w-full"
          containerClassName="phone:flex-[1_1_8rem]"
        />
        <span className="text-[12px] text-ink-3 w-[64px] shrink-0">{plural(count, 'card')}</span>
        <span className={ROW_BUTTONS}>
          <IconButton icon="arrow-up" aria-label={`Move ${c.name} left`} title="Move left" disabled={i === 0} onClick={() => void apply([{ op: 'move_column', column: c.id, index: i - 1 }])} />
          <IconButton icon="arrow-down" aria-label={`Move ${c.name} right`} title="Move right" disabled={i === board.columns.length - 1} onClick={() => void apply([{ op: 'move_column', column: c.id, index: i + 1 }])} />
          <IconButton icon="trash" aria-label={`Delete column ${c.name}`} title="Delete column" disabled={board.columns.length === 1} onClick={() => setDeleting((d) => !d)} />
        </span>
      </div>
      {deleting && (
        <div role="group" aria-label={`Delete column ${c.name}`} className="flex items-end gap-2 flex-wrap rounded-md bg-bad-bg border border-bad-line p-2">
          {count > 0 ? (
            <Select label={`Move its ${plural(count, 'card')} to`} size={28} value={to} onChange={(e) => setTo(e.target.value)} options={others.map((x) => ({ value: x.id, label: x.name }))} />
          ) : (
            <span className="text-[12.5px] text-ink-2">It has no cards.</span>
          )}
          <Button size={28} variant="danger" onClick={() => void apply([{ op: 'delete_column', column: c.id, ...(count ? { moveCardsTo: to } : {}) }])}>
            Delete column
          </Button>
          <Button size={28} variant="ghost" onClick={() => setDeleting(false)}>
            Cancel
          </Button>
        </div>
      )}
    </li>
  );
}

function PropertiesTab({ board, apply }: { board: KanbanBoard; apply: Apply }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<BoardPropertyType>('select');
  return (
    <>
      {board.properties.length === 0 && <p className="m-0 text-[12.5px] text-ink-3">No properties yet. Add one below: a priority, an effort, a type, a due date…</p>}
      <ol className="list-none m-0 p-0 flex flex-col gap-2">
        {board.properties.map((p, i) => (
          <PropertyRow key={p.id} board={board} property={p} index={i} apply={apply} />
        ))}
      </ol>
      <form
        className="flex items-end gap-2 pt-1 flex-wrap"
        onSubmit={(e) => {
          e.preventDefault();
          const n = name.trim();
          if (n) void apply([{ op: 'add_property', name: n, type }]).then((r) => r && setName(''));
        }}
      >
        <input
          aria-label="New property name"
          placeholder="New property"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          className="h-8 flex-1 min-w-[160px] touch:min-h-11 px-2 rounded-md border border-line-3 bg-card text-[13px] text-ink outline-none focus:border-accent placeholder:text-ink-4"
        />
        <Select label="Type" hideLabel size={34} value={type} onChange={(e) => setType(e.target.value as BoardPropertyType)} options={BOARD_PROPERTY_TYPES.map((t) => ({ value: t, label: PROPERTY_TYPE_LABEL[t] }))} />
        <Button size={32} type="submit" icon="plus" disabled={!name.trim()}>
          Add property
        </Button>
      </form>
    </>
  );
}

function PropertyRow({ board, property: p, index: i, apply }: { board: KanbanBoard; property: BoardProperty; index: number; apply: Apply }) {
  const [deleting, setDeleting] = useState(false);
  const [option, setOption] = useState('');
  /** A type change that would lose values, waiting for the user to confirm it. */
  const [retype, setRetype] = useState<{ to: BoardPropertyType; lost: number } | null>(null);
  const used = board.cards.filter((c) => c.props[p.id] !== undefined).length;
  const changeType = (to: BoardPropertyType) => {
    if (to === p.type) return;
    const lost = typeChangeLoss(board, p.id, to);
    if (lost > 0) setRetype({ to, lost });
    else void apply([{ op: 'update_property', property: p.id, type: to }]);
  };
  const hasOptions = p.type === 'select' || p.type === 'multi_select';
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-line-2 bg-card p-2">
      <div className="flex items-center gap-2 flex-wrap">
        <NameField label={`Name of property ${p.name}`} value={p.name} onSave={(n) => void apply([{ op: 'update_property', property: p.id, name: n }])} />
        <Select
          label={`Type of ${p.name}`}
          hideLabel
          size={28}
          value={p.type}
          onChange={(e) => changeType(e.target.value as BoardPropertyType)}
          options={BOARD_PROPERTY_TYPES.map((t) => ({ value: t, label: PROPERTY_TYPE_LABEL[t] }))}
          className="w-[120px] phone:w-full"
          containerClassName="phone:flex-[1_1_8rem]"
        />
        <Checkbox checked={p.showOnCard} onChange={(on) => void apply([{ op: 'update_property', property: p.id, showOnCard: on }])} label={<span className="text-[12px] text-ink-2">On cards</span>} />
        <span className={ROW_BUTTONS}>
          <IconButton icon="arrow-up" aria-label={`Move ${p.name} up`} title="Move up" disabled={i === 0} onClick={() => void apply([{ op: 'move_property', property: p.id, index: i - 1 }])} />
          <IconButton icon="arrow-down" aria-label={`Move ${p.name} down`} title="Move down" disabled={i === board.properties.length - 1} onClick={() => void apply([{ op: 'move_property', property: p.id, index: i + 1 }])} />
          <IconButton icon="trash" aria-label={`Delete property ${p.name}`} title="Delete property" onClick={() => setDeleting((d) => !d)} />
        </span>
      </div>
      {retype && (
        <div role="group" aria-label={`Change the type of ${p.name}`} className="flex items-center gap-2 flex-wrap rounded-md bg-bad-bg border border-bad-line p-2">
          <span className="text-[12.5px] text-ink-2 flex-1">
            As {PROPERTY_TYPE_LABEL[retype.to]}, {plural(retype.lost, 'card')} lose{retype.lost === 1 ? 's' : ''} {retype.lost === 1 ? 'its value' : 'their values'} (or part of {retype.lost === 1 ? 'it' : 'them'}).
          </span>
          <Button
            size={28}
            variant="danger"
            onClick={() => {
              const to = retype.to;
              setRetype(null);
              void apply([{ op: 'update_property', property: p.id, type: to }]);
            }}
          >
            Change type
          </Button>
          <Button size={28} variant="ghost" onClick={() => setRetype(null)}>
            Cancel
          </Button>
        </div>
      )}
      {deleting && (
        <div role="group" aria-label={`Delete property ${p.name}`} className="flex items-center gap-2 flex-wrap rounded-md bg-bad-bg border border-bad-line p-2">
          <span className="text-[12.5px] text-ink-2 flex-1">{used ? `Its value on ${plural(used, 'card')} goes too.` : 'No card has a value for it.'}</span>
          <Button size={28} variant="danger" onClick={() => void apply([{ op: 'delete_property', property: p.id }])}>
            Delete property
          </Button>
          <Button size={28} variant="ghost" onClick={() => setDeleting(false)}>
            Cancel
          </Button>
        </div>
      )}
      {hasOptions && (
        <div className="flex flex-col gap-1.5 pl-3 border-l-2 border-line-2">
          <ul aria-label={`Options of ${p.name}`} className="list-none m-0 p-0 flex flex-col gap-1.5">
            {(p.options ?? []).map((o) => (
              <li key={o.id} className="flex items-center gap-2 phone:flex-wrap phone:not-first:pt-1.5 phone:not-first:border-t phone:border-line-2">
                <ColorPick label={`Colour of ${o.name}`} value={o.color} onChange={(color) => void apply([{ op: 'update_option', property: p.id, option: o.id, color }])} />
                <NameField
                  label={`Name of option ${o.name}`}
                  value={o.name}
                  onSave={(n) => void apply([{ op: 'update_option', property: p.id, option: o.id, name: n }])}
                  className="h-7 flex-1 min-w-0 px-2 rounded-md border border-line-3 bg-panel text-[12.5px] text-ink outline-none focus:border-accent"
                />
                <IconButton icon="close" aria-label={`Delete option ${o.name}`} title="Delete option" onClick={() => void apply([{ op: 'delete_option', property: p.id, option: o.id }])} />
              </li>
            ))}
          </ul>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const n = option.trim();
              if (n) void apply([{ op: 'add_option', property: p.id, name: n }]).then((r) => r && setOption(''));
            }}
          >
            <input
              aria-label={`New option of ${p.name}`}
              placeholder="New option"
              value={option}
              maxLength={100}
              onChange={(e) => setOption(e.target.value)}
              className="h-7 flex-1 min-w-0 touch:min-h-11 px-2 rounded-md border border-line-2 bg-panel text-[12.5px] text-ink outline-none focus:border-accent placeholder:text-ink-4"
            />
            <Button size={28} type="submit" disabled={!option.trim()}>
              Add option
            </Button>
          </form>
        </div>
      )}
    </li>
  );
}

/** The `set_sources` op for a whole list (columns by id). */
function sourcesOp(list: readonly BoardSource[]): BoardOp {
  return { op: 'set_sources', sources: list.map((x) => ({ kind: x.kind, label: x.label, ...(x.column ? { column: x.column } : {}) })) };
}

/**
 * Sources (kanban-boards.md › Sources): GitHub issues with a label become cards, read with the user's own
 * gh. Only the user sets them (main refuses `set_sources` from agents). New cards never land in the queue.
 */
function SourcesTab({ board, apply, issues }: { board: KanbanBoard; apply: Apply; issues?: IssueSync | undefined }) {
  const [label, setLabel] = useState('oide');
  const [column, setColumn] = useState('');
  const sources = board.sources ?? [];
  const queue = resolveRoles(board).queue;
  const columns = board.columns.filter((c) => c.id !== queue);
  const status = issues?.status ?? null;
  // gh missing, an untrusted project or a board outside a project: nothing can sync, so nothing is added.
  const blocked = status?.reason === 'gh-missing' || status?.reason === 'untrusted' || status?.reason === 'no-project' ? status.reason : undefined;
  const full = sources.length >= BOARD_SOURCES_MAX;
  const parsed = IssueLabel.safeParse(label);
  const duplicate = parsed.success && sources.some((x) => x.label.toLowerCase() === parsed.data.toLowerCase());
  const problem = !parsed.success ? (parsed.error.issues[0]?.message ?? 'Not a label') : duplicate ? 'This board already has a source for that label.' : undefined;
  const columnOptions = [{ value: '', label: 'Default (Proposed)' }, ...columns.map((c) => ({ value: c.id, label: c.name }))];
  const setColumnOf = (i: number, to: string) => void apply([sourcesOp(sources.map((x, j) => (j === i ? { kind: x.kind, label: x.label, ...(to ? { column: to } : {}) } : x)))]);
  return (
    <>
      <p className="m-0 text-[12px] text-ink-3 leading-[1.5]">
        Bring GitHub issues onto this board as cards, through the GitHub CLI (gh) you are signed in to. Only issues with the label become cards: on a public repository anyone can open an
        issue, but only people with triage rights can label one. New cards land in the column you pick, never in the queue, so a person reads them before an agent starts. A changed or
        closed issue gets a comment on its card; the card itself changes only when you click Refresh from issue.
      </p>
      {status?.reason && status.reason !== 'no-source' && (
        <p role="status" className="m-0 rounded-md border border-warn-line bg-warn-bg px-3 py-2 text-[12.5px] text-ink-2">
          {ISSUE_SYNC_REASON_TEXT[status.reason]}
        </p>
      )}
      {sources.length > 0 && (
        <ul aria-label="Sources" className="list-none m-0 p-0 flex flex-col gap-2">
          {sources.map((src, i) => (
            <li key={src.label} className="flex items-center gap-2 phone:flex-wrap rounded-lg border border-line-2 bg-card p-2 text-[12.5px]">
              <span className="text-ink-3 shrink-0">GitHub issues labelled</span>
              <code className="font-mono text-[12px] text-ink px-1.5 py-0.5 rounded bg-panel border border-line-2 truncate">{src.label}</code>
              <span className="text-ink-3 shrink-0">into</span>
              <Select label={`Column for issues labelled ${src.label}`} hideLabel size={28} value={src.column ?? ''} onChange={(e) => setColumnOf(i, e.target.value)} options={columnOptions} className="w-[150px]" />
              <span className="flex-1" />
              <IconButton icon="trash" aria-label={`Remove the source for ${src.label}`} title="Remove source (its cards stay)" onClick={() => void apply([sourcesOp(sources.filter((_, j) => j !== i))])} />
            </li>
          ))}
        </ul>
      )}
      {status && sources.length > 0 && <p className="m-0 text-[12px] text-ink-3">{lastSyncText(status)}</p>}
      <form
        className="flex items-end gap-2 pt-1 flex-wrap"
        aria-label="Add a GitHub Issues source"
        onSubmit={(e) => {
          e.preventDefault();
          if (problem || !parsed.success || blocked || full) return;
          const next: BoardSource[] = [...sources, { kind: 'github-issues', label: parsed.data, ...(column ? { column } : {}) }];
          void apply([sourcesOp(next)]).then((r) => r && setLabel(''));
        }}
      >
        <label className="flex flex-col gap-1 flex-1 min-w-[160px] text-[12px] text-ink-3">
          Label
          <input
            value={label}
            maxLength={50}
            onChange={(e) => setLabel(e.target.value)}
            disabled={!!blocked || full}
            aria-invalid={!!problem && label.trim() !== ''}
            className="h-8 touch:min-h-11 px-2 rounded-md border border-line-3 bg-card text-[13px] text-ink outline-none focus:border-accent font-mono disabled:opacity-60"
          />
        </label>
        <Select label="Into column" size={34} value={column} onChange={(e) => setColumn(e.target.value)} options={columnOptions} disabled={!!blocked || full} />
        <Button size={32} type="submit" icon="plus" disabled={!!problem || !!blocked || full} title={blocked ? ISSUE_SYNC_REASON_TEXT[blocked] : problem}>
          Add GitHub Issues source
        </Button>
      </form>
      {full && <p className="m-0 text-[12px] text-ink-3">A board has at most {BOARD_SOURCES_MAX} sources.</p>}
      {label.trim() !== '' && problem && <p className="m-0 text-[12px] text-bad">{problem}</p>}
    </>
  );
}
