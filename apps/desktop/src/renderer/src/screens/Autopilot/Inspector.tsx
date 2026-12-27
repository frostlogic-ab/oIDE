import type { ReactNode } from 'react';
import type { LineDispatch, LineGraphEdge, LineGraphNode, LineNode } from '@oide/protocol';
import { Button, Icon, IconButton, Tabs, tabPanelProps } from '@oide/ui';
import { ResizableAside } from '../../components/ResizableAside';
import { PANELS } from '../../lib/panels';
import { navigate, type ScreenParams } from '../../stores/router';
import { flowDuration, plural } from '../../lib/format';
import { LINE_DESCRIPTIONS, LINE_ICONS, LINE_SETTINGS, SEND_BACK_SETTINGS, edgeSentence, type SettingsTarget } from './graph';
import { LINE_SETTING_NODES, LineSettings } from './LineSettings';
import { PROJECT_SETTING_NODES, ProjectSettings, type ProjectPart } from './ProjectSettings';
import { LINE_MILESTONES, shareText, waitGroups, waitText, type LiveMarker, type NodeStat } from './runs';

/** The selected stage's past runs in the range: its numbers and the loops that leave it. */
export interface PastRuns {
  stat: NodeStat | undefined;
  /** Why the range's cards waited; shown on Dispatch only. */
  dispatch?: LineDispatch | undefined;
  loops: Array<{ id: string; text: string }>;
  /** "the last 7 days". */
  range: string;
  /** Opens the Runs tab on the runs that went through the stage. */
  onRuns?: () => void;
  /** Opens the Runs tab on the runs that took a loop (its edge id). */
  onLoop?: (edgeId: string) => void;
}

export type InspectorTab = NonNullable<ScreenParams['autopilot']['tab']>;

const ID = 'autopilot-inspector';
const LINK = 'touch:relative touch:after:absolute touch:after:-inset-3.5 p-0 bg-transparent border-0 font-[inherit] text-[inherit] text-link underline-offset-2 hover:underline cursor-pointer tabular-nums';
const SECTION_LABEL = 'm-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

/** Why a stage is off, in the words of the setting that turned it off. */
const OFF_TEXT: Partial<Record<LineNode, string>> = {
  review: 'Off: the reviewer is turned off, so work goes from Checks straight to Verified and you review it yourself.',
  checks: 'Off: the gate runs no checks, so work passes this stage by and nothing is sent back from it.',
};

/** Open Settings on the block that shapes a stage. A project's own block needs a project; with All projects the section opens. */
export function openSettings(target: SettingsTarget, projectId: string | undefined): void {
  if (target.withProject && !projectId) navigate('settings', { section: target.section });
  else navigate('settings', { section: target.section, anchor: target.anchor, ...(target.withProject && projectId ? { projectId } : {}) });
}

/**
 * The right side panel: Overview (the selected stage, or an introduction to the line) and Runs (`runs`, the RunsTab;
 * a placeholder without it). Resizable; its width is kept in `settings.ui.panelWidths`. On a phone it is a sheet over the
 * line (`sheet`), whose header names what it shows, so the content does not repeat it there.
 */
export function Inspector({
  node,
  edge,
  nodes = [],
  tab,
  projectId,
  past,
  onTab,
  onClear,
  runs,
  changes,
  sheet,
  agents,
  onOpenAgent,
}: {
  node: LineGraphNode | undefined;
  /** A selected send-back edge, instead of a stage. */
  edge?: LineGraphEdge | undefined;
  /** The line's stages, for the edge's sentence. */
  nodes?: readonly LineGraphNode[];
  tab: InspectorTab;
  projectId: string | undefined;
  past?: PastRuns | undefined;
  onTab: (tab: InspectorTab) => void;
  onClear: () => void;
  /** The Runs tab's content. */
  runs?: ReactNode;
  /** The Changes tab's content (Before and after). */
  changes?: ReactNode;
  /** Whether the sheet is open, on a phone. */
  sheet: { open: boolean; onClose: () => void };
  /** The agents on the selected stage, listed on a phone (the drawing has a marker for each). */
  agents?: readonly LiveMarker[] | undefined;
  onOpenAgent?: (agentId: string) => void;
}) {
  const title = tab === 'runs' ? 'Runs' : tab === 'changes' ? 'Changes' : edge ? sendBackTitle(edge, nodes) : (node?.title ?? INTRO_TITLE);
  return (
    <ResizableAside
      panel={PANELS.autopilotInspector}
      aria-label="Inspector"
      className="flex flex-col bg-panel border-l border-line box-border min-h-0"
      sheet={{ ...sheet, title }}
    >
      <div className="px-2 pt-2 border-b border-line">
        <Tabs
          tabs={[
            { id: 'overview', label: 'Overview' },
            { id: 'runs', label: 'Runs' },
            { id: 'changes', label: 'Changes' },
          ]}
          value={tab}
          onChange={onTab}
          label="Inspector"
          idPrefix={ID}
        />
      </div>
      <div {...tabPanelProps(ID, tab)} className="flex-1 min-h-0 overflow-auto phone:relative px-4 py-4 flex flex-col gap-3 outline-none">
        {tab === 'changes' ? (
          (changes ?? <p className="m-0 text-[12.5px] text-ink-3 leading-normal">Open a project to see the line’s setting changes.</p>)
        ) : tab === 'runs' ? (
          (runs ?? (
            <p className="m-0 text-[12.5px] text-ink-3 leading-normal">
              Past runs will show here: how many cards went through {node ? node.title : 'each stage'}, how long they stayed, and which were sent back.
            </p>
          ))
        ) : edge ? (
          <EdgeOverview edge={edge} nodes={nodes} projectId={projectId} onClear={onClear} />
        ) : node ? (
          <NodeOverview node={node} projectId={projectId} past={past} onClear={onClear} agents={agents} onOpenAgent={onOpenAgent} />
        ) : (
          <Intro />
        )}
      </div>
    </ResizableAside>
  );
}

const INTRO_TITLE = 'The Autopilot line';

const sendBackTitle = (edge: LineGraphEdge, nodes: readonly LineGraphNode[]) => {
  const name = (id: LineNode) => nodes.find((n) => n.id === id)?.title ?? id;
  return `${name(edge.from)} sends back to ${name(edge.to)}`;
};

function Intro() {
  return (
    <>
      <h2 className="phone:hidden m-0 text-[15px] font-semibold text-ink">{INTRO_TITLE}</h2>
      <p className="m-0 text-[12.5px] text-ink-2 leading-normal">
        The stages a card goes through once you approve it, from Dispatch to a merge. Solid arrows are the way work goes when nothing goes wrong; dashed ones
        go back to the builder: a failed gate, your answer, or a conflict when landing.
      </p>
      <p className="m-0 text-[12.5px] text-ink-3 leading-normal">
        Pick a stage to see what it does, who runs it and the settings that shape it. A dashed, dimmed stage is off: work passes it by.
      </p>
    </>
  );
}

function NodeOverview({
  node,
  projectId,
  past,
  onClear,
  agents,
  onOpenAgent,
}: {
  node: LineGraphNode;
  projectId: string | undefined;
  past: PastRuns | undefined;
  onClear: () => void;
  agents: readonly LiveMarker[] | undefined;
  onOpenAgent: ((agentId: string) => void) | undefined;
}) {
  const target = LINE_SETTINGS[node.id];
  return (
    <>
      <div className="phone:hidden flex items-center gap-2">
        <Icon name={LINE_ICONS[node.id]} size={16} className="text-ink-3" />
        <h2 className="m-0 text-[15px] font-semibold text-ink flex-1 min-w-0 truncate">{node.title}</h2>
        <IconButton icon="close" aria-label="Show the introduction" onClick={onClear} />
      </div>
      {node.off && (
        <p className="m-0 px-2.5 py-2 rounded-lg border border-dashed border-line-3 text-[12.5px] text-ink-2 leading-normal">
          {OFF_TEXT[node.id] ?? `Off: ${node.title} is turned off in Settings, so work passes it by.`}
        </p>
      )}
      <p className="m-0 text-[12.5px] text-ink-2 leading-normal">{LINE_DESCRIPTIONS[node.id]}</p>

      {agents && agents.length > 0 && (
        <>
          <h3 className={SECTION_LABEL}>Agents here</h3>
          <ul aria-label={`Agents in ${node.title}`} className="m-0 p-0 list-none flex flex-col gap-1.5">
            {agents.map((a) => (
              <li key={a.agentId}>
                <button
                  type="button"
                  data-agent={a.agentId}
                  onClick={() => onOpenAgent?.(a.agentId)}
                  className="w-full min-h-11 box-border px-3 py-1.5 flex items-center gap-2.5 text-left rounded-lg border border-line-2 bg-card cursor-pointer font-[inherit]"
                >
                  <span aria-hidden="true" className="shrink-0 w-2 h-2 rounded-full" style={{ background: a.color }} />
                  <span className="flex-1 min-w-0 flex flex-col">
                    <span className="text-[13px] text-ink wrap-anywhere">{a.title}</span>
                    <span className="text-[12px] text-ink-3">{a.status}</span>
                  </span>
                  <Icon name="chevron-right" size={14} className="shrink-0 text-ink-3" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 className={SECTION_LABEL}>Run by</h3>
      <p className="m-0 text-[12.5px] text-ink">{node.runBy}</p>

      {past && <PastRunsBlock node={node} past={past} />}

      {(node.chips.length > 0 || LINE_SETTING_NODES.has(node.id)) && (
        <>
          <h3 className={SECTION_LABEL}>Settings</h3>
          {node.chips.length > 0 && (
            <ul className="m-0 p-0 list-none flex flex-wrap gap-1.5" aria-label={`${node.title} settings`}>
              {node.chips.map((c) => (
                <li key={c} className="px-2 py-[3px] rounded-[6px] bg-selected text-[12px] text-ink-2">
                  {c}
                </li>
              ))}
            </ul>
          )}
          {LINE_SETTING_NODES.has(node.id) && <LineSettings part={node.id as 'dispatch' | 'build' | 'checks' | 'review' | 'landing'} />}
        </>
      )}

      {PROJECT_SETTING_NODES.has(node.id) && (
        <>
          <h3 className={SECTION_LABEL}>This project</h3>
          <ProjectSettings part={node.id as ProjectPart} projectId={projectId} />
        </>
      )}

      {target && (
        <div className="flex flex-wrap gap-2 mt-1">
          <Button size={28} variant="secondary" onClick={() => openSettings(target, projectId)}>
            Open in Settings
          </Button>
          {node.id === 'checks' && projectId && (
            <Button size={28} variant="ghost" onClick={() => openSettings({ section: 'projects', anchor: 'checks', withProject: true }, projectId)}>
              The project’s checks
            </Button>
          )}
          {node.id === 'landing' && projectId && (
            <Button size={28} variant="ghost" onClick={() => openSettings({ section: 'projects', anchor: 'landing', withProject: true }, projectId)}>
              The project’s landing
            </Button>
          )}
          {node.id === 'build' && (
            <Button size={28} variant="ghost" onClick={() => navigate('settings', { section: 'tech' })}>
              Techniques
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** A send-back edge: the gate sends failures back to the builder, at most so many rounds in a row. */
function EdgeOverview({ edge, nodes, projectId, onClear }: { edge: LineGraphEdge; nodes: readonly LineGraphNode[]; projectId: string | undefined; onClear: () => void }) {
  const from = nodes.find((n) => n.id === edge.from)?.title ?? edge.from;
  return (
    <>
      <div className="phone:hidden flex items-center gap-2">
        <Icon name="arrow-up" size={16} className="text-ink-3" />
        <h2 className="m-0 text-[15px] font-semibold text-ink flex-1 min-w-0 truncate">
          {sendBackTitle(edge, nodes)}
        </h2>
        <IconButton icon="close" aria-label="Show the introduction" onClick={onClear} />
      </div>
      <p className="m-0 text-[12.5px] text-ink-2 leading-normal">
        {edgeSentence(edge, nodes)}. When {from.toLowerCase()} fails, oIDE sends the failures back to the builder, which fixes them and submits again. After the last round
        the work is handed to you under Needs you. The same limit holds for every send-back from the gate.
      </p>
      <h3 className={SECTION_LABEL}>Settings</h3>
      <LineSettings part="send_back" />
      <div className="flex flex-wrap gap-2 mt-1">
        <Button size={28} variant="secondary" onClick={() => openSettings(SEND_BACK_SETTINGS, projectId)}>
          Open in Settings
        </Button>
      </div>
    </>
  );
}

/** What the cards waited for on Dispatch: each group with its share of the time, its total and its runs, largest first. */
function WaitsBlock({ dispatch }: { dispatch: LineDispatch }) {
  const groups = waitGroups(dispatch);
  return (
    <div className="flex flex-col gap-2 mt-1">
      <h4 className="m-0 text-[12.5px] font-semibold text-ink">Why cards waited</h4>
      {groups.length === 0 ? (
        <p className="m-0 text-[12.5px] text-ink-3 leading-normal">oIDE records why cards wait from this version on; these runs started before it.</p>
      ) : (
        <ul aria-label="Why cards waited" className="m-0 p-0 list-none flex flex-col gap-2 text-[12.5px] tabular-nums">
          {groups.map((g) => (
            <li key={g.id} data-wait={g.id} className="flex flex-col gap-0.5">
              <span className="flex items-baseline gap-3">
                <span className={`flex-1 min-w-0 ${g.id === 'unrecorded' ? 'text-ink-3' : 'text-ink'}`}>{g.label}</span>
                <span className="shrink-0 text-ink">{shareText(g.share)}</span>
              </span>
              <span className="text-[12px] text-ink-3">
                {waitText(g.ms)} · {plural(g.runs, 'run')}
              </span>
              {g.reasons.length > 0 && (
                <ul aria-label={`${g.label} by reason`} className="m-0 mt-0.5 p-0 pl-2.5 list-none flex flex-col gap-1 border-l-2 border-line-2 text-[12px]">
                  {g.reasons.map((r) => (
                    <li key={r.reason} data-wait-reason={r.reason} className="flex items-baseline gap-3">
                      <span className="flex-1 min-w-0 text-ink-2">{r.label}</span>
                      <span className="shrink-0 text-ink-3">
                        {waitText(r.ms)} · {plural(r.runs, 'run')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Runs, median and 90th percentile time, share of the lead time and the loops that leave the stage, for the range. */
function PastRunsBlock({ node, past }: { node: LineGraphNode; past: PastRuns }) {
  const s = past.stat;
  const timed = s && !LINE_MILESTONES.has(node.id) && s.medianMs !== undefined;
  return (
    <section aria-label="Past runs" className="flex flex-col gap-2">
      <h3 className={SECTION_LABEL}>Past runs · {past.range}</h3>
      {!s || s.runs === 0 ? (
        <p className="m-0 text-[12.5px] text-ink-3">No run reached {node.title} in {past.range}.</p>
      ) : (
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px] tabular-nums">
          <dt className="text-ink-3">Runs</dt>
          <dd className="m-0 text-ink">
            {past.onRuns ? (
              <button type="button" onClick={past.onRuns} aria-label={`${plural(s.runs, 'run')}: list the runs through ${node.title}`} className={LINK}>
                {plural(s.runs, 'run')}
              </button>
            ) : (
              plural(s.runs, 'run')
            )}
          </dd>
          {timed && (
            <>
              <dt className="text-ink-3">Median</dt>
              <dd className="m-0 text-ink">{flowDuration(s.medianMs!)}</dd>
              {s.p90Ms !== undefined && (
                <>
                  <dt className="text-ink-3">90th percentile</dt>
                  <dd className="m-0 text-ink">{flowDuration(s.p90Ms)}</dd>
                </>
              )}
              <dt className="text-ink-3">Share of lead time</dt>
              <dd className="m-0 text-ink">{shareText(s.share)}</dd>
            </>
          )}
        </dl>
      )}
      {node.id === 'dispatch' && past.dispatch && <WaitsBlock dispatch={past.dispatch} />}
      {past.loops.length > 0 && (
        <ul aria-label={`Loops from ${node.title}`} className="m-0 p-0 list-none flex flex-wrap gap-1.5">
          {past.loops.map((l) => (
            <li key={l.id} className="flex">
              {past.onLoop ? (
                <button
                  type="button"
                  onClick={() => past.onLoop!(l.id)}
                  aria-label={`${l.text}: list these runs`}
                  className="touch:min-h-11 px-2 py-[3px] rounded-[6px] border border-line-2 bg-transparent text-[12px] text-ink-2 tabular-nums cursor-pointer font-[inherit] hover:border-line-3 hover:text-ink"
                >
                  {l.text}
                </button>
              ) : (
                <span className="px-2 py-[3px] rounded-[6px] border border-line-2 text-[12px] text-ink-2 tabular-nums">{l.text}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
