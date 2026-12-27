/**
 * Which finished work can merge from the line (`lineMergeBlock` in lib/mergeAgent.ts) and which only Review can take, with the reason.
 * What oIDE lands on its own (`landsItself`) is in neither: it waits for nobody.
 * Asks git only about work the summary and the settings do not already rule out.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { AgentSummary } from '@oide/protocol';
import { oide } from '../../../lib/bridge';
import { BLOCKED, changesConfigFiles, lineMergeBlock, storedFacts, summaryBlock } from '../../../lib/mergeAgent';
import { useLandsItself } from '../../../lib/useLandsItself';
import { useMergePredictions } from '../../../stores/mergePrediction';
import { useSettings } from '../../../stores/settings';
import { useGit } from '../../SourceControl/gitStore';
import type { MergeGroup, ReadyWork, ReviewWork } from './asks';

/** `git.changed` comes in bursts. */
const REFRESH_MS = 400;

/** `agents` is the finished work the line shows, oldest first. `checking`: git has not answered yet for some of it. */
export function useReadyWork(agents: readonly AgentSummary[]): ReadyWork & { checking: boolean } {
  const settings = useSettings((s) => s.settings);
  // Read again when Source control sees a pull request.
  const git = useGit((s) => s.byProject);
  const known = useMemo(() => agents.map((agent) => ({ agent, facts: settings && git ? storedFacts(agent) : undefined })), [agents, settings, git]);
  const landsItself = useLandsItself();
  const asked = known.filter(({ agent, facts }) => facts && !summaryBlock(agent, facts)).map(({ agent }) => agent);
  const predictions = usePredictions(asked);
  const configFiles = useConfigFiles(asked, predictions);

  return useMemo(() => {
    const merge = new Map<string, MergeGroup>();
    const review: ReviewWork[] = [];
    let checking = false;
    for (const { agent, facts } of known) {
      if (!facts) {
        checking = true;
        continue;
      }
      if (landsItself(agent)) continue;
      const entry = predictions[agent.id];
      const prediction = entry?.prediction;
      const config = configFiles[agent.id];
      const waits = !summaryBlock(agent, facts) && (prediction ? prediction.status === 'clean' && config === undefined : !entry || entry.loading);
      if (waits) {
        checking = true;
        continue;
      }
      const block = lineMergeBlock(agent, { ...facts, ...(prediction ? { prediction } : {}), ...(typeof config === 'boolean' ? { configFiles: config } : {}) });
      if (!block) {
        const { projectId } = agent;
        const group = merge.get(projectId) ?? { kind: 'merge', key: `merge\n${projectId}`, agents: [], projectId, target: prediction!.target!.branch! };
        group.agents.push(agent);
        merge.set(projectId, group);
      } else review.push({ agent, why: BLOCKED[block] });
    }
    return { merge: [...merge.values()], review, checking };
  }, [known, predictions, configFiles, landsItself]);
}

/** Why each finished agent on the review card cannot merge from the line, for its row's tooltip. Kept by the answer strip. */
export const useNotMerging = create<{ why: Readonly<Record<string, string>> }>()(() => ({ why: {} }));

/** Tells the rows what the review card says, for as long as the strip is there. */
export function useTellRows(review: ReadyWork['review']): void {
  useEffect(() => useNotMerging.setState({ why: Object.fromEntries(review.map(({ agent, why }) => [agent.id, why])) }), [review]);
  useEffect(() => () => useNotMerging.setState({ why: {} }), []);
}

/** The agents' merge predictions, asked now and after each change in their projects. */
function usePredictions(agents: readonly AgentSummary[]) {
  const key = agents.map((a) => `${a.projectId}\n${a.id}`).join('\n\n');
  useEffect(() => {
    if (!key) return;
    const list = key.split('\n\n').map((k) => k.split('\n') as [projectId: string, id: string]);
    const load = (projectId?: string) => {
      for (const [project, id] of list) if (!projectId || project === projectId) void useMergePredictions.getState().load(id);
    };
    load();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const off = oide.on('git.changed', ({ projectId }) => {
      clearTimeout(timers.get(projectId));
      timers.set(projectId, setTimeout(() => load(projectId), REFRESH_MS));
    });
    return () => {
      off();
      timers.forEach((t) => clearTimeout(t));
    };
  }, [key]);
  return useMergePredictions(useShallow((s) => Object.fromEntries(agents.map((a) => [a.id, s.byAgent[a.id]]))));
}

/**
 * Whether each agent changes files that configure agents, git or MCP: read once per commit of its branch and gate
 * result, and only where the merge is predicted clean. Null: the read failed. The merge itself asks again.
 */
function useConfigFiles(agents: readonly AgentSummary[], predictions: ReturnType<typeof usePredictions>): Readonly<Record<string, boolean | null>> {
  const [read, setRead] = useState<Readonly<Record<string, boolean | null>>>({});
  const asked = useRef(new Set<string>());
  const key = agents
    .flatMap((a) => {
      const p = predictions[a.id]?.prediction;
      return p?.status === 'clean' ? [`${a.id}\n${p.branchSha}:${a.verification?.finishedAt}`] : [];
    })
    .join('\n\n');
  useEffect(() => {
    for (const work of key ? key.split('\n\n') : []) {
      if (asked.current.has(work)) continue;
      asked.current.add(work);
      void changesConfigFiles(work.split('\n')[0]!)
        .catch(() => null)
        .then((value) => setRead((r) => ({ ...r, [work]: value })));
    }
  }, [key]);
  return useMemo(() => Object.fromEntries((key ? key.split('\n\n') : []).flatMap((work) => (work in read ? [[work.split('\n')[0]!, read[work]!]] : []))), [key, read]);
}
