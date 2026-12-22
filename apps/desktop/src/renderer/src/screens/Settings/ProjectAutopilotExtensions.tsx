import { useCallback, useEffect, useId, useState } from 'react';
import { autopilotExtensionsFor, type InstalledExtension, type Project, type Settings } from '@oide/protocol';
import { Checkbox } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { extensionEnabledFor, extensionRisk, extensionTools } from '../Spawn/spawnModel';
import { LoadFailed, Rd, Row, outlineBtn, savePatch } from './ui';

/** The installed extensions, kept current. A failed read is an error, never an empty list: that would call every listed one uninstalled. */
function useInstalled(): { list: InstalledExtension[] | undefined; error: string | undefined; reload: () => void } {
  const [list, setList] = useState<InstalledExtension[]>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const show = (l: InstalledExtension[] | null) => {
      if (!live) return;
      setList(l ?? []);
      setError(undefined);
    };
    void invokeOr('extensions.installed', undefined, [] as InstalledExtension[]).then(show, (err) => live && setError(ipcErrorMessage(err)));
    const off = oide.on('extensions.changed', show);
    return () => {
      live = false;
      off();
    };
  }, [tick]);
  return { list, error, reload: useCallback(() => setTick((t) => t + 1), []) };
}

/** Why a listed extension gives Autopilot's agents nothing right now. */
function unavailable(ext: InstalledExtension | undefined, projectId: string): string {
  if (!ext) return 'Not installed';
  return extensionEnabledFor(ext, projectId) ? 'Gives agents no tools' : 'Off for this project';
}

/**
 * Settings › Projects › Autopilot: the extensions whose tools Autopilot's builders may use in this project
 * (`agents.autopilot.extensions[projectId]`, autopilot.md › The extensions a start may use). Also the Build stage of the
 * Autopilot screen. Trusted projects only (both places show it only there).
 */
export function ProjectAutopilotExtensions({ project, settings, onSaved }: { project: Project; settings: Settings; /** A change was saved (the Autopilot screen counts it). */ onSaved?: () => void }) {
  const saved = autopilotExtensionsFor(settings, project.id);
  const { list, error, reload } = useInstalled();
  const [busy, setBusy] = useState(false);
  const name = useId();

  const offered = (list ?? []).filter((e) => extensionEnabledFor(e, project.id) && extensionTools(e).length > 0);
  const stale = list && saved ? saved.filter((id) => !offered.some((e) => e.id === id)) : [];
  const none = !!saved && (saved.length === 0 || (!!list && stale.length === saved.length));

  /** `null` removes the project's entry: every extension that is on again. */
  const save = async (next: string[] | null) => {
    setBusy(true);
    const ok = await savePatch({ agents: { autopilot: { extensions: { [project.id]: next } } } });
    setBusy(false);
    if (ok) onSaved?.();
  };

  return (
    <Row
      setting={`agents.autopilot.extensions.${project.id}`}
      title="Extensions Autopilot’s agents may use"
      desc="For the agents Autopilot starts in this project from now on; running agents keep what they started with. Custom MCP servers are not covered."
      info="The extensions whose tools Autopilot’s agents get in this project, the one that fixes main included. With Only these, an extension you install or switch on later stays out until you tick it here, and so does one that only the project’s .oide/extensions.json turns on, which this list cannot show. Custom MCP servers are not covered: agents keep the ones set for the project. It applies from the next start; running agents keep what they started with. Spawn keeps its own choice, and triage and the reviewer get no extension tools. On this computer only."
    >
      {({ titleId, descId }) => (
        <div role="radiogroup" aria-labelledby={titleId} aria-describedby={descId} className="flex flex-col gap-2 min-w-0 max-w-full text-[13px]">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" name={name} className="accent-accent" checked={!saved} disabled={busy} onChange={() => void save(null)} />
            Every extension on for this project
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            {/* It starts with all of them ticked, so it waits until they are known. */}
            <input type="radio" name={name} className="accent-accent" checked={!!saved} disabled={busy || (!saved && !list)} onChange={() => void save(offered.map((e) => e.id))} />
            Only these
          </label>
          {error && !list && <LoadFailed what="the extensions" error={error} onRetry={reload} />}
          {saved && list && (
            <div role="group" aria-label="Extensions Autopilot’s agents may use" className="flex flex-col gap-1.5 pl-[22px] min-w-0">
              {offered.map((e) => (
                <Checkbox
                  key={e.id}
                  checked={saved.includes(e.id)}
                  disabled={busy}
                  onChange={(on) => void save(on ? [...saved, e.id] : saved.filter((id) => id !== e.id))}
                  label={
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      {e.displayName}
                      {extensionRisk(e) === 'ask' ? <span className="text-[11.5px] text-warn">asks first</span> : <span className="text-[11.5px] text-ink-3">read only</span>}
                    </span>
                  }
                />
              ))}
              {offered.length === 0 && <Rd>No extension that is on for this project gives agents tools.</Rd>}
              {stale.map((id) => {
                const ext = list.find((e) => e.id === id);
                const label = ext?.displayName ?? id;
                return (
                  <div key={id} className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className="text-ink-2 break-all">{label}</span>
                    <span className="text-[11.5px] text-warn">{unavailable(ext, project.id)}</span>
                    <button type="button" className={outlineBtn} disabled={busy} aria-label={`Remove ${label}`} onClick={() => void save(saved.filter((x) => x !== id))}>
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {none && (
            <Rd className="block text-warn">
              Autopilot’s agents get no extension tools.
            </Rd>
          )}
        </div>
      )}
    </Row>
  );
}
