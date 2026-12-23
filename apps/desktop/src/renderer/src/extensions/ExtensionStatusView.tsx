import { useMemo } from 'react';
import type { ExtensionStatus, ExtensionStatusState } from '@oide/protocol';
import { Icon, Spinner, type IconName } from '@oide/ui';
import { navigate } from '../stores/router';
import { useProjects } from '../stores/projects';
import { outlineBtn } from '../screens/Settings/ui';
import { extensionLabel, projectStatuses, runStatusAction, statusKey, useExtensionStatuses } from './statuses';
import { useExtensions } from './store';

const LOOK: Readonly<Record<Exclude<ExtensionStatusState, 'working'>, { icon: IconName; tone: string; label: string }>> = {
  ok: { icon: 'check', tone: 'text-ok', label: 'OK' },
  attention: { icon: 'warning', tone: 'text-warn', label: 'Needs attention' },
  error: { icon: 'alert-circle', tone: 'text-bad', label: 'Error' },
};

function StatusIcon({ state }: { state: ExtensionStatusState }) {
  if (state === 'working') return <Spinner size={14} label="Working" className="shrink-0" />;
  const look = LOOK[state];
  return <Icon name={look.icon} size={14} title={look.label} className={`shrink-0 ${look.tone}`} />;
}

/** Settings › Extensions, under the extension's name: its overall status, then one line per project. */
export function ExtensionStatusLines({ extension }: { extension: string }) {
  const byKey = useExtensionStatuses((s) => s.byKey);
  const projects = useProjects((s) => s.list);
  const overall = byKey[statusKey(extension)];
  const perProject = projects.flatMap((p) => {
    const status = byKey[statusKey(extension, p.id)];
    return status ? [{ status, name: p.name }] : [];
  });
  if (!overall && !perProject.length) return null;
  return (
    <ul aria-label="Status" className="list-none m-0 mt-2 p-0 flex flex-col gap-2">
      {overall && <StatusLine status={overall} />}
      {perProject.map(({ status, name }) => (
        <StatusLine key={status.projectId} status={status} project={name} />
      ))}
    </ul>
  );
}

function StatusLine({ status, project }: { status: ExtensionStatus; project?: string }) {
  const percent = status.state === 'working' && status.progress !== undefined ? Math.round(status.progress * 100) : undefined;
  return (
    <li className="flex items-start gap-2 px-3 py-2 rounded-lg border border-line-2 bg-card text-[12.5px] leading-[1.45]">
      <span className="h-[18px] flex items-center">
        <StatusIcon state={status.state} />
      </span>
      {/* The text asks for a readable width first: buttons that do not fit in what is left go to a row below it, together. */}
      <div className="flex-1 min-w-0 flex flex-wrap items-start gap-2">
        <div className="grow basis-[max(60%,280px)] min-w-0 flex flex-col gap-1">
          <span className="text-ink break-words">
            {project && <span className="font-semibold">{project}: </span>}
            {status.text}
          </span>
          {status.detail && <span className="text-ink-3 whitespace-pre-line break-words">{status.detail}</span>}
          {percent !== undefined && (
            <span className="flex items-center gap-2">
              <span
                role="progressbar"
                aria-label={project ? `${project}: ${status.text}` : status.text}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="flex-1 h-1.5 rounded-full bg-chrome overflow-hidden"
              >
                <span className="block h-full bg-accent" style={{ width: `${percent}%` }} />
              </span>
              <span className="font-mono text-[11.5px] text-ink-3">{percent}%</span>
            </span>
          )}
        </div>
        {status.actions.length > 0 && (
          <div className="min-w-0 flex flex-wrap gap-2">
            {status.actions.map((a) => (
              <button
                key={a.command}
                type="button"
                className={outlineBtn}
                aria-label={project ? `${a.title}: ${project}` : undefined}
                onClick={() => void runStatusAction(status, a)}
              >
                {a.title}
              </button>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * Projects sidebar: one icon on a project's row while an extension works on it, needs the person or failed, in
 * the look of the most urgent one. Its tooltip and name say what each reports; a click opens Settings › Extensions.
 */
export function ProjectStatusIcon({ projectId }: { projectId: string }) {
  const byKey = useExtensionStatuses((s) => s.byKey);
  const installed = useExtensions((s) => s.installed);
  const statuses = useMemo(() => projectStatuses(byKey, projectId), [byKey, projectId]);
  const text = statuses.map((s) => `${extensionLabel(installed, s.extension)}: ${s.text}`).join('\n');
  const [top] = statuses;
  if (!top) return null;
  return (
    <button
      type="button"
      aria-label={text}
      title={text}
      onClick={() => navigate('settings', { section: 'ext' })}
      className="shrink-0 inline-flex items-center justify-center w-[22px] h-[22px] rounded-sm border-0 bg-transparent hover:bg-raised"
    >
      <StatusIcon state={top.state} />
    </button>
  );
}
