/**
 * Design rules (docs/wiki/pages/artifacts.md › Design rules): the style guide a design's agent reads
 * first and follows. The Agent panel of a design shows which one under its header ("Follows
 * design-system.md", Change…, None); the picker lists the doc artifacts and the project's Markdown files.
 * Settings › Projects uses the same picker for the project's default.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ArtifactMeta, DesignRules, DesignRulesInfo, DesignRulesOptions, DesignRulesSource } from '@oide/protocol';
import { Button, Dialog, Icon, TextField, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { toast } from '../../stores/ui';
import { openArtifactAgent } from './openArtifactAgent';

/** The design's rules as main sees them, reloaded when an artifact changes (a doc can be renamed or deleted). */
export function useDesignRules(meta: Pick<ArtifactMeta, 'id' | 'kind'>): { info: DesignRulesInfo | null; reload(): void } {
  const [info, setInfo] = useState<DesignRulesInfo | null>(null);
  const design = meta.kind === 'design';
  const reload = useCallback(() => {
    if (!design) return;
    oide.invoke('artifacts.designRules', { id: meta.id }).then(setInfo, () => setInfo(null));
  }, [design, meta.id]);
  useEffect(() => {
    setInfo(null);
    reload();
    if (!design) return;
    // `used` is an agent reading something: nothing about rules changes.
    return oide.on('artifacts.changed', ({ change }) => {
      if (change !== 'used') reload();
    });
  }, [design, reload]);
  return { info, reload };
}

/**
 * The chip: "Follows design-system.md" or "No design rules", and a short tag: `default` (the project's default applies) or
 * `default off` (None on a design whose project has one).
 */
export function designRulesSummary(info: DesignRulesInfo | null): { text: string; tag?: string } {
  if (!info?.effective) return info?.own?.source === 'none' && info.projectDefault ? { text: 'No design rules', tag: 'default off' } : { text: 'No design rules' };
  return { text: `Follows ${info.effective.label}`, ...(info.effective.projectDefault ? { tag: 'default' } : {}) };
}

/** The row under the Agent panel's header of a design. Nothing for other kinds. */
export function DesignRulesBar({ meta }: { meta: ArtifactMeta }) {
  const { info, reload } = useDesignRules(meta);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const problemId = useId();
  const projectPath = useProjects((s) => s.list.find((p) => p.id === meta.projectId)?.path);
  if (meta.kind !== 'design' || !info) return null;
  const set = async (rules: DesignRules | null) => {
    setBusy(true);
    try {
      await oide.invoke('artifacts.setDesignRules', { id: meta.id, rules });
      reload();
    } finally {
      setBusy(false);
    }
  };
  const eff = info.effective;
  const problem = eff?.problem;
  const offNone = info.own?.source !== 'none' && (!!eff || !!info.projectDefault);
  const summary = designRulesSummary(info);
  const tip = eff && !problem ? `${eff.projectDefault ? "The project's default (Settings › Projects). " : ''}The agent reads ${eff.label} before its first change and follows it.` : summary.tag ? "The project's default is off for this design." : undefined;
  const openRules = eff && !problem ? designRulesOpener(eff.rules, projectPath) : undefined;
  const chipClass = cn(
    'inline-flex items-center gap-1 h-[22px] px-2 rounded-[11px] border min-w-0',
    problem ? 'border-warn-line bg-warn-bg-2 text-warn' : eff ? 'border-line-3 bg-card text-ink-2' : 'border-line-3 bg-panel text-ink-3',
  );
  const chipBody = (
    <>
      {problem ? <Icon name="warning" size={12} className="shrink-0" /> : eff ? <Icon name={eff.rules.source === 'artifact' ? 'artifacts' : 'file'} size={12} className="shrink-0" /> : null}
      <span className="truncate">{problem ? `Can't read ${eff!.label}` : summary.text}</span>
      {!problem && summary.tag && <span className="shrink-0 text-ink-3 text-[11px]">· {summary.tag}</span>}
    </>
  );
  return (
    <div role="group" aria-label="Design rules" className="flex flex-col border-b border-line shrink-0 min-w-0 text-[12px]">
      <div className="flex items-center gap-1.5 px-3 h-9 min-w-0">
        {openRules ? (
          // Opens the rules: the doc in Artifacts, or the project file in Files.
          <button
            type="button"
            title={`Open ${eff!.label}. ${tip ?? ''}`.trim()}
            aria-label={`${summary.text}${summary.tag ? ` (${summary.tag})` : ''}: open ${eff!.label}`}
            onClick={openRules}
            className={cn(chipClass, 'cursor-pointer hover:bg-raised hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent')}
          >
            {chipBody}
          </button>
        ) : (
          <span title={tip} aria-describedby={problem ? problemId : undefined} className={chipClass}>
            {chipBody}
          </span>
        )}
        <span className="flex-1" />
        <button type="button" aria-label="Change design rules" disabled={busy} onClick={() => setPicking(true)} className="h-6 px-1.5 rounded-sm border-0 bg-transparent text-link text-[12px] shrink-0 hover:bg-raised disabled:opacity-60">
          Change…
        </button>
        {offNone && (
          <button
            type="button"
            disabled={busy}
            aria-label="No design rules for this design"
            onClick={() => void set({ source: 'none' }).catch((err: unknown) => toast(ipcErrorMessage(err), 'error'))}
            className="h-6 px-1.5 rounded-sm border-0 bg-transparent text-link text-[12px] shrink-0 hover:bg-raised disabled:opacity-60"
          >
            None
          </button>
        )}
      </div>
      {problem && (
        // The reason, as text (not only a tooltip): keyboard and screen-reader users read it too.
        <p id={problemId} className="m-0 px-3 pb-2 -mt-1 text-[12px] leading-[1.45] text-warn">
          {problem}{' '}
          <button type="button" disabled={busy} onClick={() => setPicking(true)} className="p-0 border-0 bg-transparent text-link text-[12px] underline underline-offset-2 hover:text-link-hover disabled:opacity-60">
            Choose other rules…
          </button>
        </p>
      )}
      <DesignRulesPicker
        open={picking}
        onClose={() => setPicking(false)}
        title="Design rules for this design"
        description="The agent reads them before its first change and follows them in every change. A request against them is flagged."
        {...(meta.projectId ? { projectId: meta.projectId } : {})}
        repoDocsOnly={meta.location === 'repo'}
        current={info.own && info.own.source !== 'none' ? info.own : undefined}
        {...(info.projectDefault ? { projectDefault: { rules: info.projectDefault, chosen: !info.own } } : {})}
        noneChosen={info.own?.source === 'none' || (!info.own && !info.projectDefault)}
        onPick={async (rules) => {
          await set(rules);
          setPicking(false);
        }}
        noneLabel="None"
        onNone={async () => {
          await set(info.projectDefault ? { source: 'none' } : null);
          setPicking(false);
        }}
        designId={meta.id}
        onWritten={() => {
          reload();
          setPicking(false);
        }}
      />
    </div>
  );
}

/**
 * What clicking the rules chip does: open the doc in Artifacts, or the project file in Files (from the
 * project's folder). Undefined when there is nothing to open (a project file of a design with no project).
 */
export function designRulesOpener(rules: DesignRulesSource, projectPath: string | undefined): (() => void) | undefined {
  if (rules.source === 'artifact') return () => navigate('artifacts', { artifactId: rules.artifactId, open: true });
  if (!projectPath) return undefined;
  return () => navigate('files', { root: projectPath, path: rules.path });
}

const sameRules = (a: DesignRulesSource | undefined, b: DesignRulesSource) =>
  !!a && a.source === b.source && (a.source === 'artifact' ? a.artifactId === (b as { artifactId: string }).artifactId : a.path === (b as { path: string }).path);

export interface DesignRulesPickerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  /** The project whose Markdown files are offered (none: docs only). */
  projectId?: string;
  /**
   * Only the project's repo docs (a repo design, the project default): the choice is shared through git, and
   * a doc only on this computer would be missing for teammates.
   */
  repoDocsOnly?: boolean;
  /** The chosen source, marked in the list. */
  current: DesignRulesSource | undefined;
  /** A design's picker: "Use the project default" first (`chosen` when the design follows it). */
  projectDefault?: { rules: DesignRulesSource; chosen: boolean };
  /** The "no rules" choice is the current one. */
  noneChosen: boolean;
  noneLabel: string;
  onPick(rules: DesignRules | null): Promise<void>;
  onNone(): Promise<void>;
  /** A design's picker: Write them from the project… also makes this design follow the project's default. */
  designId?: string;
  /** Write them from the project… created the doc, made it the project's default and started its agent. */
  onWritten(): void;
}

/** Why Write them from the project… cannot run, if so (the reason shown under it). */
export function writeDesignRulesBlocker(projectId: string | undefined, options: DesignRulesOptions | null): string | undefined {
  if (!projectId) return 'This design belongs to no project, so there is no code to read. Designs in a project can.';
  if (options?.projectTrusted === false) return 'Trust this project first: its default design rules are saved in its .oide/config.json.';
  return undefined;
}

/** A filterable list of sources: the project default (designs), None, the doc artifacts and the project's Markdown files. */
export function DesignRulesPicker({ open, onClose, title, description, projectId, repoDocsOnly, current, projectDefault, noneChosen, noneLabel, onPick, onNone, designId, onWritten }: DesignRulesPickerProps) {
  const [options, setOptions] = useState<DesignRulesOptions | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const docsId = useId();
  const filesId = useId();
  const writeId = useId();

  useEffect(() => {
    if (!open) return;
    setFilter('');
    setError(null);
    setOptions(null);
    let live = true;
    oide.invoke('artifacts.designRulesOptions', { ...(projectId ? { projectId } : {}), ...(repoDocsOnly ? { repoOnly: true } : {}) }).then(
      (o) => live && setOptions(o),
      (err: unknown) => live && setError(ipcErrorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, [open, projectId, repoDocsOnly]);

  const q = filter.trim().toLowerCase();
  const docs = useMemo(() => (options?.docs ?? []).filter((d) => !q || d.title.toLowerCase().includes(q)), [options, q]);
  const files = useMemo(() => (options?.files ?? []).filter((f) => !q || f.toLowerCase().includes(q)), [options, q]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const row = (key: string, label: string, chosen: boolean, onClick: () => void, opts: { icon?: 'file' | 'artifacts'; mono?: boolean; hint?: string } = {}) => (
    <li key={key}>
      <button
        type="button"
        aria-pressed={chosen}
        disabled={busy}
        onClick={onClick}
        className={cn(
          'w-full flex items-center gap-2 min-h-8 touch:min-h-11 px-2 py-1 rounded-md border-0 text-left text-[12.5px] disabled:opacity-60',
          chosen ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised hover:text-ink',
        )}
      >
        {opts.icon ? <Icon name={opts.icon} size={14} className="shrink-0 text-ink-3" /> : <span className="w-[14px] shrink-0" />}
        <span className={cn('truncate min-w-0', opts.mono && 'font-mono text-[12px]')}>{label}</span>
        {opts.hint && <span className="ml-auto shrink-0 text-[11.5px] text-ink-3">{opts.hint}</span>}
        {chosen && <span className="sr-only">(chosen)</span>}
      </button>
    </li>
  );

  const blocker = writeDesignRulesBlocker(projectId, options);
  const write = () =>
    void run(async () => {
      if (!projectId) return;
      const { doc, agent } = await oide.invoke('artifacts.writeDesignRules', { projectId, ...(designId ? { designId } : {}) });
      toast("Writing Design rules from the project's code. It is the project's default design rules.", 'success', { action: { label: 'Open', run: () => openArtifactAgent(doc.id, agent.id) } });
      onWritten();
    });

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title={title}
      description={description}
      width={520}
      initialFocus={inputRef}
      footer={
        <Button size={32} onClick={onClose} disabled={busy}>
          Close
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <TextField ref={inputRef} label="Filter" hideLabel placeholder="Filter docs and files" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {error && (
          <p role="alert" className="m-0 text-[12px] text-warn">
            {error}
          </p>
        )}
        <ul className="m-0 p-0 list-none flex flex-col gap-0.5">
          {projectDefault &&
            row('default', `Use the project default`, projectDefault.chosen, () => void run(() => onPick(null)), {
              hint: projectDefault.rules.source === 'project_file' ? projectDefault.rules.path : 'a doc',
            })}
          {row('none', noneLabel, noneChosen, () => void run(onNone))}
          <li>
            <button
              type="button"
              disabled={busy || !!blocker || (!!projectId && !options)}
              aria-describedby={writeId}
              onClick={write}
              className="w-full flex items-center gap-2 min-h-8 touch:min-h-11 px-2 py-1 rounded-md border-0 text-left text-[12.5px] bg-transparent text-link hover:bg-raised disabled:opacity-60 disabled:hover:bg-transparent"
            >
              <Icon name="pencil" size={14} className="shrink-0" />
              <span className="truncate min-w-0">Write them from the project…</span>
            </button>
            <p id={writeId} className="m-0 pl-8 pr-2 text-[11.5px] text-ink-3">
              {blocker ?? "An agent reads the project's styles and components and writes a Design rules doc, with the file each rule came from. It becomes the project's default."}
            </p>
          </li>
        </ul>
        <section aria-labelledby={docsId}>
          <h4 id={docsId} className="m-0 mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">
            Docs
          </h4>
          {!options ? (
            <p className="m-0 text-[12px] text-ink-3">{error ? '' : 'Loading…'}</p>
          ) : docs.length ? (
            <ul className="m-0 p-0 list-none flex flex-col gap-0.5 max-h-[160px] overflow-y-auto">
              {docs.map((d) => row(`doc:${d.id}`, d.title, sameRules(current, { source: 'artifact', artifactId: d.id }), () => void run(() => onPick({ source: 'artifact', artifactId: d.id })), { icon: 'artifacts' }))}
            </ul>
          ) : (
            <p className="m-0 text-[12px] text-ink-3">{q ? 'No doc matches.' : repoDocsOnly ? "No docs in this project's repository yet." : 'No docs yet.'}</p>
          )}
          {repoDocsOnly && <p className="m-0 mt-1 text-[11.5px] text-ink-3">Only docs saved in the project's repository: teammates get the choice through git.</p>}
        </section>
        {projectId && (
          <section aria-labelledby={filesId}>
            <h4 id={filesId} className="m-0 mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-ink-3">
              Project files
            </h4>
            {!options ? null : files.length ? (
              <ul className="m-0 p-0 list-none flex flex-col gap-0.5 max-h-[220px] overflow-y-auto">
                {files.map((f) => row(`file:${f}`, f, sameRules(current, { source: 'project_file', path: f }), () => void run(() => onPick({ source: 'project_file', path: f })), { icon: 'file', mono: true }))}
              </ul>
            ) : (
              <p className="m-0 text-[12px] text-ink-3">{q ? 'No Markdown file matches.' : 'No Markdown files in this project.'}</p>
            )}
            {options?.truncated && <p className="m-0 mt-1 text-[11.5px] text-ink-3">Showing the first {options.files.length} Markdown files.</p>}
          </section>
        )}
      </div>
    </Dialog>
  );
}
