/**
 * The open view's **History** (the View switch's History): every saved version of the artifact,
 * newest first, in a rail on the left, and the selected one full size on the right. A design's
 * past version loads its read-only snapshot (`DesignFrame` with `pastVersion`, ADR 0048), so React
 * and multi-file versions render as they looked, at the Preview's Size; a doc renders its Markdown,
 * a whiteboard its drawing.
 *
 * Above the version: **Compare with current** (Compare, this version → the current one) and
 * **Restore vN** (`artifacts.restore`, through the Viewer: the whole snapshot becomes a new
 * version). ↑ / ↓ (Home / End) in the rail and , / . anywhere in the view step through the versions.
 * On a phone a select takes the rail's place, so the version has the whole width.
 *
 * Only kept versions are listed (artifacts keep their newest N, ADR 0051): when the oldest is past v1,
 * the rail ends with "Older versions are not kept (Settings › Artifacts keeps the newest N)", its link
 * opening that Settings section.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ArtifactMeta, ArtifactVersion } from '@oide/protocol';
import { Badge, Button, IconButton, Kbd, Select, Spinner, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { usePhone } from '../../lib/phone';
import { useKeymapScope } from '../../lib/useKeymap';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { ArtifactPreview, DesignFrame } from './Preview';
import { adjacentVersion, isNotKeptMessage, olderVersionsGone, versionLabel, versionsKeptFor } from './model';
import { PHONE_EDGES } from './phoneClasses';

export interface HistoryViewProps {
  meta: ArtifactMeta;
  /** Newest first (`artifacts.get`). */
  versions: readonly ArtifactVersion[];
  /** The current version's entry text. */
  content: string;
  agentTitle: (id: string) => string | undefined;
  /** A design's Preview Size as a CSS width (undefined: Fit). */
  width?: number | undefined;
  /** Why Restore is off (unsaved edits), if it is. */
  restoreBlocked?: string | undefined;
  restoring: boolean;
  /** Resolves to the new current version, or undefined when the restore failed. */
  onRestore: (version: number) => Promise<number | undefined>;
  onCompare: (version: number) => void;
}

export function HistoryView({ meta, versions, content, agentTitle, width, restoreBlocked, restoring, onRestore, onCompare }: HistoryViewProps) {
  const latest = meta.version;
  // Older versions are deleted at each save past Settings › Artifacts' count (ADR 0051): the rail says so.
  const kept = versionsKeptFor(meta.kind, useSettings((s) => s.settings?.artifacts?.keepVersions));
  // Opens on the newest past version (what History is for), or the current one when there is no other.
  const [selected, setSelected] = useState(() => adjacentVersion(versions, latest, -1) ?? latest);
  // A restore (or an agent's save) makes a new current version: follow it when the current one was shown.
  const shownLatest = useRef(latest);
  useEffect(() => {
    setSelected((s) => (s === shownLatest.current || !versions.some((v) => v.version === s) ? latest : s));
    shownLatest.current = latest;
  }, [latest, versions]);

  const [texts, setTexts] = useState<Record<number, string>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const current = selected === latest;
  const text = current ? content : texts[selected];
  useEffect(() => {
    if (current || texts[selected] !== undefined) return;
    let on = true;
    setFailed(null);
    oide
      .invoke('artifacts.readVersion', { id: meta.id, version: selected })
      .then(({ content: c }) => on && setTexts((t) => ({ ...t, [selected]: c })))
      .catch((err) => {
        if (!on) return;
        const msg = ipcErrorMessage(err);
        setFailed(isNotKeptMessage(msg) ? msg : `Couldn't load v${selected}: ${msg}`);
      });
    return () => {
      on = false;
    };
    // texts is a cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, current, meta.id]);

  const rail = useRef<HTMLOListElement>(null);
  const select = (v: number | undefined, focus = false) => {
    if (v === undefined) return;
    setSelected(v);
    setFailed(null);
    if (focus) requestAnimationFrame(() => rail.current?.querySelector<HTMLButtonElement>(`[data-version="${v}"]`)?.focus());
  };
  const older = adjacentVersion(versions, selected, -1);
  const newer = adjacentVersion(versions, selected, 1);
  useKeymapScope('artifact-history', { 'artifacts.olderVersion': () => select(older), 'artifacts.newerVersion': () => select(newer) });
  const onRailKey = (e: KeyboardEvent) => {
    const sorted = versions.map((v) => v.version).sort((a, b) => a - b);
    const next = e.key === 'ArrowDown' ? older : e.key === 'ArrowUp' ? newer : e.key === 'Home' ? sorted[sorted.length - 1] : e.key === 'End' ? sorted[0] : null;
    if (next === null) return;
    e.preventDefault();
    select(next, true);
  };

  const info = versions.find((v) => v.version === selected);
  const label = info ? versionLabel(info, agentTitle) : `v${selected}`;
  const title = `${meta.title}, v${selected}`;
  const phone = usePhone();
  const notKept = olderVersionsGone(versions) && (
    <p className="m-0 px-2.5 text-[11.5px] leading-snug text-ink-3" data-testid="history-not-kept">
      Older versions are not kept (
      <button type="button" className="p-0 border-0 bg-transparent text-link hover:underline cursor-pointer" onClick={() => navigate('settings', { section: 'artifacts' })}>
        Settings › Artifacts
      </button>
      {kept === undefined ? ' keeps every version from now on' : ` keeps the newest ${kept}`})
    </p>
  );

  return (
    <div className="flex-1 min-w-0 min-h-0 flex gap-3">
      {!phone && <nav aria-label="Versions" className="w-[240px] shrink-0 min-h-0 flex flex-col gap-2">
        <span className="text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">Versions</span>
        <ol ref={rail} className="m-0 p-0 list-none flex-1 min-h-0 overflow-auto flex flex-col gap-0.5" onKeyDown={onRailKey}>
          {versions.map((v) => {
            const on = v.version === selected;
            return (
              <li key={v.version}>
                <button
                  type="button"
                  data-version={v.version}
                  aria-current={on ? 'true' : undefined}
                  tabIndex={on ? 0 : -1}
                  onClick={() => select(v.version)}
                  className={cn('w-full text-left px-2.5 py-1.5 rounded-md border text-[12.5px] leading-snug', on ? 'border-line-3 bg-selected text-ink' : 'border-transparent bg-transparent text-ink-2 hover:bg-raised')}
                >
                  {versionLabel(v, agentTitle)}
                  {v.version === latest && <span className="ml-1.5 text-[11px] text-ok">current</span>}
                </button>
              </li>
            );
          })}
        </ol>
        {notKept}
        <span className="text-[11px] text-ink-3">
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> or <Kbd>,</Kbd> <Kbd>.</Kbd> to step
        </span>
      </nav>}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-2">
        <div className="flex items-center gap-2 phone:gap-1 flex-wrap min-h-[28px] phone:px-2 phone:pt-1">
          <IconButton icon="chevron-left" aria-label="Older version" aria-keyshortcuts="," title="Older version (,)" disabled={older === undefined} onClick={() => select(older)} />
          <IconButton icon="chevron-right" aria-label="Newer version" aria-keyshortcuts="." title="Newer version (.)" disabled={newer === undefined} onClick={() => select(newer)} />
          {phone ? (
            <Select
              label="Version"
              hideLabel
              size={28}
              value={String(selected)}
              onChange={(e) => select(Number(e.target.value))}
              options={versions.map((v) => ({ value: String(v.version), label: `${versionLabel(v, agentTitle)}${v.version === latest ? ' (current)' : ''}` }))}
              containerClassName="flex-1 min-w-[60%]"
              className="w-full"
            />
          ) : (
            <span className="text-[12.5px] text-ink truncate min-w-0" aria-live="polite" title={label}>
              {label}
            </span>
          )}
          {phone ? null : current ? <Badge tone="ok">Current version</Badge> : <span className="text-[12px] text-ink-3 shrink-0">current is v{latest}</span>}
          {!phone && <span className="flex-1" />}
          {!current && (
            <>
              <Button size={28} onClick={() => onCompare(selected)} className="phone:flex-1">
                Compare with current
              </Button>
              <Button size={28} variant="primary" icon="undo" className="phone:flex-1" onClick={() => void onRestore(selected).then((n) => n !== undefined && setSelected(n))} disabled={restoring || restoreBlocked !== undefined} title={restoreBlocked ?? `Make v${selected} the current version again (a new version: nothing is lost)`}>
                {restoring ? 'Restoring…' : `Restore v${selected}`}
              </Button>
            </>
          )}
        </div>
        {phone && notKept}
        <div className={cn('relative flex-1 min-h-0 rounded-xl border border-line-2 bg-raised overflow-hidden', PHONE_EDGES)} data-testid="history-version">
          {failed ? (
            // Pruned while History was open (the store's "no longer kept"): a plain note, not an error.
            <div role={isNotKeptMessage(failed) ? 'status' : 'alert'} className={cn('p-4 text-[12.5px]', isNotKeptMessage(failed) ? 'text-ink-2' : 'text-bad')}>
              {failed}
            </div>
          ) : meta.kind === 'design' ? (
            <DesignFrame
              key={selected}
              artifactId={meta.id}
              title={title}
              html={text ?? ''}
              {...(current ? {} : { pastVersion: selected })}
              version={current ? latest : selected}
              className="w-full h-full"
              width={width}
              hostPrompts={false}
            />
          ) : text === undefined ? (
            <div className="absolute inset-0 flex items-center justify-center">
              <Spinner label={`Loading v${selected}`} />
            </div>
          ) : (
            <div className={cn('absolute inset-0', meta.kind === 'doc' && 'p-6 phone:p-0')}>
              <ArtifactPreview artifactId={meta.id} title={title} kind={meta.kind} content={text} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
