/**
 * Autopilot (wiki screen-autopilot.md): the line an approved card goes through to a merge, drawn as blocks and
 * arrows from `lineGraph(settings, { projectId })`, for the window's project scope. It reads the live settings
 * store, so a change made in Settings (or another window) redraws it at once; nothing new is stored. The selected
 * stage and the inspector's tab live in the route.
 */
import { useEffect, useMemo, useState } from 'react';
import { lineGraph, type LineNode } from '@oide/protocol';
import { invokeOr } from '../../lib/bridge';
import { useProjects } from '../../stores/projects';
import { useRouter, type ScreenParams } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { Inspector, type InspectorTab } from './Inspector';
import { LineGraph } from './LineGraph';

/** How many checks the project declares and how many paths need a person, for the Checks and Needs you chips. */
function useLineCounts(projectId: string | undefined, trusted: boolean) {
  const globalPaths = useSettings((s) => s.settings?.permissions.humanPaths);
  const [checksCount, setChecksCount] = useState<number | undefined>();
  const [humanPathsCount, setHumanPathsCount] = useState<number | undefined>();

  useEffect(() => {
    setChecksCount(undefined);
    if (!projectId || !trusted) return;
    let live = true;
    void invokeOr('checks.forProject', { projectId }, null).then(
      (c) => live && setChecksCount(c?.exists ? c.checks.length : undefined),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [projectId, trusted]);

  useEffect(() => {
    let live = true;
    void invokeOr('settings.humanPaths', projectId ? { projectId } : {}, null).then(
      (h) => live && setHumanPathsCount(h ? h.builtIn.length + h.global.length + (h.projectTrusted ? (h.project?.length ?? 0) : 0) : undefined),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [projectId, globalPaths]);

  return { checksCount, humanPathsCount };
}

/** One object for "no params", so the route selector returns the same value while another screen shows. */
const NO_PARAMS: ScreenParams['autopilot'] = {};

export default function AutopilotScreen() {
  const params = useRouter((s): ScreenParams['autopilot'] => (s.route.screen === 'autopilot' ? s.route.params : NO_PARAMS));
  const replace = useRouter((s) => s.replace);
  const settings = useSettings((s) => s.settings);
  const scope = useScope((s) => s.scope);
  const project = useProjects((s) => (scope === 'all' ? undefined : s.list.find((p) => p.id === scope)));
  const projectId = scope === 'all' ? undefined : scope;
  const { checksCount, humanPathsCount } = useLineCounts(projectId, project?.trusted === true);

  const graph = useMemo(() => (settings ? lineGraph(settings, { projectId, checksCount, humanPathsCount }) : null), [settings, projectId, checksCount, humanPathsCount]);
  const selected = graph?.nodes.find((n) => n.id === params.node);
  const tab: InspectorTab = params.tab ?? 'overview';

  // The selection and tab replace the route: Back leaves the screen rather than stepping through stages.
  const go = (next: ScreenParams['autopilot']) => replace('autopilot', next);
  const select = (node: LineNode | undefined) => go({ ...(node ? { node } : {}), ...(params.tab ? { tab: params.tab } : {}) });

  return (
    <>
      <main className="flex-1 min-w-[360px] min-h-0 flex flex-col box-border">
        <div className="px-6 pt-5 pb-2 flex flex-col gap-1">
          <div className="flex items-baseline gap-3 flex-wrap">
            <h1 className="m-0 text-[18px] font-semibold">{project ? project.name : projectId ? 'This project' : 'All projects'}</h1>
            <span className="text-[12.5px] text-ink-3">From an approved card to a merge</span>
          </div>
          <span className="text-[12.5px] text-ink-3 leading-normal">
            {projectId ? 'The line as this project’s settings make it.' : 'The line as your settings make it; landing is set per project, so pick one to see how it lands.'}
          </span>
        </div>
        {graph ? (
          <LineGraph graph={graph} selected={selected?.id} onSelect={(n) => select(n)} />
        ) : (
          <p className="m-0 px-6 text-[12.5px] text-ink-3" role="status">
            Loading the line…
          </p>
        )}
      </main>
      <Inspector
        node={selected}
        tab={tab}
        projectId={projectId}
        onTab={(t) => go({ ...(params.node ? { node: params.node } : {}), ...(t === 'overview' ? {} : { tab: t }) })}
        onClear={() => select(undefined)}
      />
    </>
  );
}
