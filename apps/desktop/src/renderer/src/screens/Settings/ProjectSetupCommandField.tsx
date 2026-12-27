import { useEffect, useId, useState } from 'react';
import { PROJECT_CHECK_LIMITS, type Project } from '@oide/protocol';
import { cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { settingsAnchorId } from '../../stores/router';
import { toast } from '../../stores/ui';
import type { ProjectChecksState } from './ProjectChecksEditor';
import { GroupHeading, Rd, SavedToProject, inpSm, outlineBtn } from './ui';

const MAX = PROJECT_CHECK_LIMITS.maxCommand;

/**
 * Settings › Projects › Setup command (`.oide/config.json` › `setup`): what oIDE runs once in each new worktree. Reads
 * `checks.forProject` › `setup`, which also names the lockfile install used without one: the suggestion. Save goes to
 * `settings.saveProjectSetup`; main shows the whole command in a native dialog first. The `setup` anchor of Settings.
 */
export function ProjectSetupCommandField({ project, checks, onDirtyChange }: { project: Project; checks: ProjectChecksState; onDirtyChange?: (dirty: boolean) => void }) {
  const { info, error, reload } = checks;
  const setup = project.trusted ? info?.setup : undefined;
  const saved = setup?.kind === 'declared' ? setup.command : '';
  /** The person's unsaved text; undefined shows what is saved. */
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const headingId = useId();
  const descId = `${headingId}-desc`;
  const value = draft ?? saved;
  const dirty = !!setup && value.trim() !== saved.trim();
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const save = async (command: string | null) => {
    setBusy(true);
    try {
      await oide.invoke('settings.saveProjectSetup', { projectId: project.id, setup: command });
      await reload();
      setDraft(undefined);
      toast(command === null ? `Cleared the setup command for ${project.name}` : `Saved the setup command for ${project.name}`, 'success');
    } catch (err) {
      toast(`Couldn't save the setup command: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  // Written by hand with several lines, or longer than this field takes: shown, and changed in the file.
  const byHand = /[\r\n]/.test(saved) || saved.length > MAX;
  let body;
  if (!project.trusted) body = <Rd>Trust this project to set a setup command: oIDE never runs commands from an untrusted one.</Rd>;
  else if (error) body = <Rd className="text-bad">Couldn't read the project's setup command: {error}</Rd>;
  else if (!setup) body = null;
  else
    body = (
      <>
        <Rd id={descId}>
          Runs once in each new worktree, for example <span className="font-mono">npm install</span>.
        </Rd>
        {byHand ? (
          <>
            <pre className="m-0 px-2.5 py-1.5 rounded-md border border-line-3 bg-card font-mono text-[12px] text-ink-2 whitespace-pre-wrap break-all">{saved}</pre>
            <Rd>
              It has several lines or is very long, so change it in <span className="font-mono">.oide/config.json</span>.
            </Rd>
          </>
        ) : (
          <input
            aria-labelledby={headingId}
            aria-describedby={descId}
            placeholder={setup.kind === 'lockfile' ? setup.command : 'npm install'}
            spellCheck={false}
            maxLength={MAX}
            disabled={busy}
            className={cn(inpSm, 'w-full font-mono')}
            value={value}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && dirty) void save(value.trim() || null);
            }}
          />
        )}
        {setup.kind === 'lockfile' && (
          <div className="flex items-center gap-2 flex-wrap">
            <Rd className="flex-1 min-w-[200px]">
              Without one, oIDE runs <code className="font-mono text-[11.5px] text-ink-2 break-all">{setup.command}</code> (from {setup.lockfile}).
            </Rd>
            <button type="button" className={outlineBtn} disabled={busy || value === setup.command} onClick={() => setDraft(setup.command)}>
              Use this command
            </button>
          </div>
        )}
        {setup.kind === 'none' && (
          <Rd className="text-warn">
            {setup.reason === 'opted-out'
              ? 'Not set, and this project turned the lockfile install off: new worktrees start without dependencies.'
              : 'Not set, and oIDE found no lockfile to install from: new worktrees start without dependencies.'}
          </Rd>
        )}
        <div className="flex items-center gap-2 flex-wrap">
          <SavedToProject file="config.json" className="flex-1 min-w-[200px]" />
          {setup.kind === 'declared' && (
            <button type="button" className={outlineBtn} aria-label="Clear the setup command" disabled={busy} onClick={() => void save(null)}>
              Clear
            </button>
          )}
          {!byHand && (
            <>
              <button type="button" className={outlineBtn} aria-label="Discard the setup command edit" disabled={!dirty || busy} onClick={() => setDraft(undefined)}>
                Discard
              </button>
              <button
                type="button"
                className="inline-flex items-center justify-center h-[30px] px-3 rounded-[7px] border border-transparent bg-accent text-on-accent font-semibold text-[12.5px] hover:brightness-110 disabled:opacity-50"
                disabled={!dirty || busy}
                onClick={() => void save(value.trim() || null)}
              >
                {busy ? 'Saving…' : 'Save setup command'}
              </button>
            </>
          )}
        </div>
      </>
    );
  return (
    <section id={settingsAnchorId('setup', project.id)} data-settings-row tabIndex={-1} aria-labelledby={headingId} className="flex flex-col gap-2 outline-none scroll-mt-4">
      <GroupHeading id={headingId}>
        <span data-row-label>Setup command</span>
      </GroupHeading>
      {body}
    </section>
  );
}
