/**
 * The Design panel's Styles tab (shown while Select is on and nothing is selected): the design's
 * colours and text styles in one place, as a Figma user expects its styles and variables.
 * - Colours: the custom properties declared on `:root` (edit a value: live in the preview frame at
 *   once, `oide-set-vars`; Save writes every file that declares it as one version), the colours
 *   written out in the HTML, CSS and JSX with how often (Make a variable: declare `--name` and use it
 *   everywhere, after a preview of the count and the files; a Tailwind React design asks its agent),
 *   and the colours the Design rules name that the design does not use. A variable whose value
 *   differs from the rules is flagged.
 * - Text styles, Spacing and Radii in use, with counts.
 *
 * Everything is read from the saved version's files (`artifacts.files` / `artifacts.readFile`) and
 * scanned by the pure helpers in model.ts; writes go through main (`artifacts.writeFiles` with the
 * version they were read at as `baseVersion`). File text is only ever shown as text.
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import type { ArtifactMeta } from '@oide/protocol';
import { Button, TextField, cn } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { trackDesignStyles } from '../../lib/telemetry';
import { useProjects } from '../../stores/projects';
import { toast } from '../../stores/ui';
import { useDesignRules } from './DesignRules';
import { useArtifactFeedback } from './feedbackStore';
import {
  applyVariableEdits,
  colourKey,
  compareWithRules,
  isStyleSourcePath,
  makeVariableMode,
  makeVariablePlan,
  rulesColours,
  textStyleLabel,
  validVariableValue,
  variableName,
  type DesignStyles,
  type RulesColour,
  type StyleFile,
} from './model';

/** At most this many files are read, each at most this big (a design, not a code base). */
const MAX_FILES = 60;
const MAX_FILE_BYTES = 512 * 1024;

/**
 * The saved version's pages, stylesheets and components, for the Styles tab (only while `enabled`).
 * When main cannot list files (an older artifact store), the saved entry stands in.
 */
export function useDesignStyleFiles(meta: Pick<ArtifactMeta, 'id' | 'entry'>, saved: { version: number; content: string }, enabled: boolean): { files: StyleFile[] | null; version: number } {
  const [state, setState] = useState<{ files: StyleFile[] | null; version: number }>({ files: null, version: saved.version });
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const version = saved.version;
    const fallback = [{ path: meta.entry, text: saved.content }];
    void (async () => {
      let files: StyleFile[] = fallback;
      try {
        const list = await oide.invoke('artifacts.files', { id: meta.id });
        const wanted = list.filter((f) => f.text && f.size <= MAX_FILE_BYTES && isStyleSourcePath(f.path)).slice(0, MAX_FILES);
        const read = await Promise.all(
          wanted.map(async (f) => {
            const c = await oide.invoke('artifacts.readFile', { id: meta.id, path: f.path });
            return c.encoding === 'utf8' ? { path: f.path, text: c.data } : null;
          }),
        );
        const ok = read.filter((f): f is StyleFile => !!f);
        if (ok.length) files = ok;
      } catch {
        // Listing or reading failed: the entry the preview shows is still known.
      }
      if (live) setState({ files, version });
    })();
    return () => {
      live = false;
    };
  }, [enabled, meta.id, meta.entry, saved.version, saved.content]);
  return state;
}

/** The colours the design's rules name (Design rules: a doc artifact or a project file), or none. */
export function useRulesColours(meta: ArtifactMeta, enabled: boolean): RulesColour[] {
  const { info } = useDesignRules(meta);
  const projectPath = useProjects((s) => s.list.find((p) => p.id === meta.projectId)?.path);
  const [colours, setColours] = useState<RulesColour[]>([]);
  const eff = info?.effective;
  const source = eff && !eff.problem ? eff.rules : undefined;
  const sourceKey = source ? (source.source === 'artifact' ? `a:${source.artifactId}` : `f:${source.path}`) : '';
  useEffect(() => {
    setColours([]);
    if (!enabled || !source) return;
    let live = true;
    const read =
      source.source === 'artifact'
        ? oide.invoke('artifacts.get', { id: source.artifactId }).then((d) => d.content)
        : projectPath
          ? oide.invoke('files.read', { root: projectPath, path: source.path }).then((r) => (r.binary ? '' : r.content))
          : Promise.resolve('');
    read.then(
      (text) => live && setColours(rulesColours(text.slice(0, 200_000))),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // `source` is described by `sourceKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, sourceKey, projectPath]);
  return colours;
}

/** Pending variable edits: the value typed per variable name (only the valid ones go live). */
export type VariableEdits = Record<string, string>;

export interface StylesTabProps {
  meta: ArtifactMeta;
  files: StyleFile[] | null;
  /** The version the files were read at (the writes' `baseVersion`). */
  version: number;
  styles: DesignStyles | null;
  rules: RulesColour[];
  edits: VariableEdits;
  onEdits: (edits: VariableEdits) => void;
  /** Values to show in the frame now (`null`: back to the saved one). */
  onLive: (vars: Record<string, string | null>) => void;
  /** A version written from here (the preview reloads on it). */
  onSaved: (meta: ArtifactMeta) => void;
  /** Why nothing can be written now (unsaved edits in the Code view). */
  blocked?: string;
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="px-3 py-2.5 border-b border-line flex flex-col gap-1.5">
      <h3 id={id} className="m-0 text-[11.5px] font-semibold text-ink-2 uppercase tracking-[0.04em]">
        {title}
        {count !== undefined && (
          <>
            {' '}
            <span className="font-normal text-ink-3 normal-case tracking-normal">{count}</span>
          </>
        )}
      </h3>
      {children}
    </section>
  );
}

function Sub({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1 mt-1">
      <h4 id={id} className="m-0 text-[11px] text-ink-3">
        {title}
      </h4>
      {children}
    </div>
  );
}

/** A swatch painted only from a parsed colour key, never from file text. */
function Swatch({ value }: { value: string | undefined }) {
  const hex = value ? colourKey(value) : null;
  return <span aria-hidden className={cn('w-3.5 h-3.5 shrink-0 rounded-[3px] border border-line-3', !hex && 'bg-[repeating-linear-gradient(45deg,#343A44_0_2px,transparent_2px_4px)]')} style={hex ? { background: hex } : undefined} />;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "index.html (2), styles.css (1) and 3 more". */
const fileList = (files: ReadonlyArray<{ path: string; count: number }>) => {
  const shown = files.slice(0, 4).map((f) => `${f.path} (${f.count})`);
  return files.length > 4 ? `${shown.join(', ')} and ${files.length - 4} more` : shown.join(', ');
};
/** A variable name suggested from a rules label ("needs you amber" → `needs-you-amber`). */
const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/^--/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, 'c$1')
    .slice(0, 40);

/** What "Make a variable" is being asked for: a colour in use, or one from the design rules. */
interface MakeTarget {
  key: string;
  suggested: string;
}

export function StylesTab({ meta, files, version, styles, rules, edits, onEdits, onLive, onSaved, blocked }: StylesTabProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState<MakeTarget | null>(null);
  const mode = useMemo(() => (files ? makeVariableMode(files, meta.entry) : 'direct'), [files, meta.entry]);
  const cmp = useMemo(() => (styles ? compareWithRules(styles, rules) : { unused: [], differs: {} as Record<string, string> }), [styles, rules]);
  const editNames = Object.keys(edits);
  const invalid = editNames.filter((n) => validVariableValue(edits[n]!) !== null);
  const pending = editNames.length > 0;

  if (!files || !styles) return <p className="m-0 px-3 py-2.5 text-[12px] text-ink-3">Reading the design&apos;s styles…</p>;

  const write = async (changed: StyleFile[], note: string): Promise<ArtifactMeta | null> => {
    setBusy(true);
    setError(null);
    try {
      const next = await oide.invoke('artifacts.writeFiles', { id: meta.id, files: changed.map((f) => ({ path: f.path, encoding: 'utf8' as const, data: f.text })), note, baseVersion: version });
      onSaved(next);
      return next;
    } catch (err) {
      setError(ipcErrorCode(err) === 'conflict' ? 'Someone saved a newer version meanwhile. The styles were read again; try once more.' : ipcErrorMessage(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const setValue = (name: string, value: string) => {
    onEdits({ ...edits, [name]: value });
    setError(null);
    if (validVariableValue(value) === null) onLive({ [name]: value.trim() });
  };
  const discard = () => {
    onLive(Object.fromEntries(editNames.map((n) => [n, null])));
    onEdits({});
  };
  const save = async () => {
    if (!pending || invalid.length || busy || blocked) return;
    const changed = applyVariableEdits(files, edits);
    if (!changed.length) {
      // Every value typed is the saved one: nothing to write, nothing lost.
      if (editNames.every((n) => styles.vars.find((v) => v.name === n)?.value === edits[n]!.trim())) return discard();
      // Never drop an edit silently: it stays in the field and the preview.
      setError(`Couldn't find where to write ${editNames.join(', ')} in the files, so nothing was saved. Your edit stays in the preview; ask the agent to make the change.`);
      return;
    }
    const note = editNames.length === 1 ? `Changed ${editNames[0]}` : `Changed ${editNames.length} variables`;
    const next = await write(changed, note);
    if (!next) return;
    trackDesignStyles('edit_var');
    onEdits({});
    onLive(Object.fromEntries(editNames.map((n) => [n, null])));
    toast(`Saved ${meta.title} as v${next.version}`, 'success');
  };

  const flagged = (name: string) => cmp.differs[name];

  return (
    <div className="flex flex-col">
      {(pending || error) && (
        <div role="status" className="sticky top-0 z-10 px-3 py-2 border-b border-line bg-card flex flex-wrap items-center gap-2 text-[12px]">
          {pending && (
            <>
              <span className="flex-1 min-w-0 text-ink-2">
                {plural(editNames.length, 'variable')} changed in the preview. {blocked ?? 'Save writes one version.'}
              </span>
              <Button size={28} variant="ghost" onClick={discard} disabled={busy}>
                Discard
              </Button>
              <Button size={28} variant="primary" onClick={() => void save()} disabled={busy || invalid.length > 0 || !!blocked}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </>
          )}
          {error && (
            <span role="alert" className="basis-full text-bad">
              {error}
            </span>
          )}
        </div>
      )}

      <Section title="Colours">
        <Sub title="Variables">
          {styles.vars.length ? (
            <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
              {styles.vars.map((v) => {
                const value = edits[v.name] ?? v.value;
                const problem = edits[v.name] !== undefined ? validVariableValue(value) : null;
                const hex = colourKey(value);
                const rule = flagged(v.name);
                return (
                  <li key={v.name} className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {colourKey(v.value) || hex ? (
                        <input
                          type="color"
                          aria-label={`Pick ${v.name}`}
                          value={hex && hex.length === 7 ? hex.toLowerCase() : '#000000'}
                          onChange={(e) => setValue(v.name, e.target.value.toUpperCase())}
                          className="w-5 h-5 shrink-0 p-0 border border-line-3 rounded-[4px] bg-transparent cursor-pointer"
                        />
                      ) : (
                        <span className="w-5 shrink-0" />
                      )}
                      <span className="font-mono text-[11.5px] text-ink truncate min-w-0 flex-1" title={`${v.name}: used ${plural(v.uses, 'time')}, declared in ${v.decls.map((d) => d.path).join(', ')}`}>
                        {v.name}
                      </span>
                      <input
                        type="text"
                        aria-label={`Value of ${v.name}`}
                        aria-invalid={problem ? true : undefined}
                        value={value}
                        spellCheck={false}
                        onChange={(e) => setValue(v.name, e.target.value)}
                        className={cn('w-[108px] h-6 px-1.5 rounded-[4px] border bg-chrome font-mono text-[11.5px] text-ink outline-none focus:border-accent', problem ? 'border-bad-line' : edits[v.name] !== undefined ? 'border-accent' : 'border-line-3')}
                      />
                      <span className="w-7 shrink-0 text-right text-[11px] text-ink-3" title={`Used ${plural(v.uses, 'time')}`}>
                        {v.uses}×
                      </span>
                    </div>
                    {problem && <span className="pl-6 text-[11px] text-bad">{problem}</span>}
                    {v.decls.some((d) => d.conditional) && (
                      <span className="pl-6 text-[11px] text-ink-3">
                        {v.decls.some((d) => !d.conditional) ? 'Also overridden inside @media or @supports; Save leaves that override as it is.' : 'Declared only inside @media or @supports; Save changes that declaration.'}
                      </span>
                    )}
                    {rule && (
                      <span className="pl-6 flex items-center gap-1 text-[11px] text-warn" title={`The design rules give ${v.name} as ${rule}`}>
                        <Swatch value={rule} /> Design rules: {rule}
                        <button type="button" className="ml-1 text-link hover:underline" onClick={() => setValue(v.name, rule)}>
                          Use it
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="m-0 text-[12px] text-ink-3">No variables on :root yet. Make one from a colour below.</p>
          )}
        </Sub>

        <Sub title="In use">
          {styles.colours.length ? (
            <ul className="m-0 p-0 list-none flex flex-col gap-1">
              {styles.colours.map((c) => (
                <li key={c.key} className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Swatch value={c.key} />
                    <span className="font-mono text-[11.5px] text-ink">{c.key}</span>
                    <span className="flex-1 min-w-0 truncate text-[11px] text-ink-3" title={fileList(c.files)}>
                      {plural(c.count, 'use')} in {plural(c.files.length, 'file')}
                    </span>
                    <button
                      type="button"
                      aria-label={`Make a variable from ${c.key}`}
                      aria-expanded={making?.key === c.key}
                      onClick={() => setMaking(making?.key === c.key ? null : { key: c.key, suggested: '' })}
                      className="h-6 px-1.5 rounded-sm text-link text-[11.5px] hover:bg-raised shrink-0"
                    >
                      Make variable
                    </button>
                  </div>
                  {making?.key === c.key && <MakeVariable meta={meta} files={files} styles={styles} target={making} mode={mode} blocked={blocked ?? (pending ? 'Save or discard the variable changes first.' : undefined)} busy={busy} write={write} onDone={() => setMaking(null)} />}
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[12px] text-ink-3">No colours written out in the design&apos;s files.</p>
          )}
        </Sub>

        {cmp.unused.length > 0 && (
          <Sub title="From design rules">
            <ul className="m-0 p-0 list-none flex flex-col gap-1">
              {cmp.unused.map((r) => (
                <li key={r.key} className="flex flex-col gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Swatch value={r.key} />
                    <span className="font-mono text-[11.5px] text-ink">{r.key}</span>
                    <span className="flex-1 min-w-0 truncate text-[11px] text-ink-3">{r.label}</span>
                    <button
                      type="button"
                      aria-label={`Add ${r.key} from the design rules as a variable`}
                      aria-expanded={making?.key === r.key}
                      onClick={() => setMaking(making?.key === r.key ? null : { key: r.key, suggested: slug(r.name ?? r.label) })}
                      className="h-6 px-1.5 rounded-sm text-link text-[11.5px] hover:bg-raised shrink-0"
                    >
                      Add variable
                    </button>
                  </div>
                  {making?.key === r.key && <MakeVariable meta={meta} files={files} styles={styles} target={making} mode={mode} blocked={blocked ?? (pending ? 'Save or discard the variable changes first.' : undefined)} busy={busy} write={write} onDone={() => setMaking(null)} />}
                </li>
              ))}
            </ul>
          </Sub>
        )}
      </Section>

      <Section title="Text styles" count={styles.textStyles.length}>
        {styles.textStyles.length ? (
          <ul className="m-0 p-0 list-none flex flex-col gap-1">
            {styles.textStyles.map((t) => (
              <li key={t.key} className="flex items-baseline gap-2 text-[12px] min-w-0">
                <span className="flex-1 min-w-0 truncate text-ink" title={textStyleLabel(t)}>
                  {textStyleLabel(t)}
                </span>
                <span className="text-[11px] text-ink-3 shrink-0">{t.count}×</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-[12px] text-ink-3">No font sizes or families set in the files.</p>
        )}
      </Section>

      <Values title="Spacing" values={styles.spacing} empty="No padding, margin or gap values." />
      <Values title="Radii" values={styles.radii} empty="No border radius values." />
    </div>
  );
}

function Values({ title, values, empty }: { title: string; values: DesignStyles['spacing']; empty: string }) {
  return (
    <Section title={title} count={values.length}>
      {values.length ? (
        <ul className="m-0 p-0 list-none flex flex-wrap gap-1">
          {values.map((v) => (
            <li key={v.value} className="h-[22px] px-1.5 rounded-[4px] border border-line-3 bg-card flex items-center gap-1 text-[11.5px]">
              <span className="font-mono text-ink">{v.value}</span>
              <span className="text-ink-3">{v.count}×</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-[12px] text-ink-3">{empty}</p>
      )}
    </Section>
  );
}

/**
 * Make a variable: a name, then what will change (how many uses in which files, where it is
 * declared) before anything is written. A Tailwind React design hands the same request to its agent.
 */
function MakeVariable({
  meta,
  files,
  styles,
  target,
  mode,
  blocked,
  busy,
  write,
  onDone,
}: {
  meta: ArtifactMeta;
  files: StyleFile[];
  styles: DesignStyles;
  target: MakeTarget;
  mode: 'direct' | 'agent';
  blocked?: string;
  busy: boolean;
  write: (changed: StyleFile[], note: string) => Promise<ArtifactMeta | null>;
  onDone: () => void;
}) {
  const [raw, setRaw] = useState(target.suggested);
  const named = variableName(raw, styles.vars.map((v) => v.name));
  const name = 'name' in named ? named.name : null;
  const plan = useMemo(() => (name && mode === 'direct' ? makeVariablePlan(files, meta.entry, target.key, name) : null), [files, meta.entry, target.key, name, mode]);
  const colour = styles.colours.find((c) => c.key === target.key);
  const preview = plan
    ? plan.replaced
      ? `Replaces ${plural(plan.replaced, 'use')} of ${target.key} with var(${name}) in ${fileList(plan.perFile)}, and declares ${name} in ${plan.declaredIn.join(', ')}.`
      : `Declares ${name}: ${target.key} in ${plan.declaredIn.join(', ')}. Nothing uses it yet.`
    : null;

  const make = async () => {
    if (!plan || !name || busy || blocked) return;
    const next = await write(plan.files, `Made ${name} from ${target.key}`);
    if (!next) return;
    trackDesignStyles('make_var');
    toast(`${name} now holds ${target.key}${plan.replaced ? ` in ${plural(plan.replaced, 'place')}` : ''}`, 'success');
    onDone();
  };
  const ask = () => {
    if (!name) return;
    const where = colour ? ` It is used ${plural(colour.count, 'time')} (${fileList(colour.files)}).` : '';
    useArtifactFeedback.getState().add(meta.id, {
      page: meta.entry,
      text: '',
      comment: `Make a CSS variable ${name} with the value ${target.key} and use it wherever that colour is used (Tailwind classes included), so changing it once changes it everywhere.${where}`,
    });
    useArtifactFeedback.getState().setPanelOpen(true);
    toast('Added to the feedback for the agent: send it from the Agent panel.', 'success');
    onDone();
  };

  return (
    <div className="ml-5 p-2 rounded-md border border-line-3 bg-card flex flex-col gap-1.5">
      <TextField
        label="Variable name"
        size={28}
        mono
        placeholder="brand-blue"
        value={raw}
        autoFocus
        onChange={(e) => setRaw(e.target.value)}
        error={raw.trim() && 'error' in named ? named.error : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void (mode === 'direct' ? make() : ask());
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onDone();
          }
        }}
      />
      {mode === 'agent' ? (
        <p className="m-0 text-[11.5px] text-ink-3">This React design is styled with Tailwind classes, so the agent makes the variable and uses it.</p>
      ) : (
        preview && (
          <p className="m-0 text-[11.5px] text-ink-2" aria-live="polite">
            {preview}
          </p>
        )
      )}
      {blocked && <p className="m-0 text-[11.5px] text-warn">{blocked}</p>}
      <div className="flex justify-end gap-1.5">
        <Button size={28} variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {mode === 'agent' ? (
          <Button size={28} variant="primary" onClick={ask} disabled={!name}>
            Ask the agent
          </Button>
        ) : (
          <Button size={28} variant="primary" onClick={() => void make()} disabled={!plan || busy || !!blocked}>
            {busy ? 'Saving…' : 'Make variable'}
          </Button>
        )}
      </div>
    </div>
  );
}
