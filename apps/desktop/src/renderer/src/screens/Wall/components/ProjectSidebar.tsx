import { memo, useCallback, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { restsOnVault, type Project } from '@oide/protocol';
import { Button, Icon, IconButton, SectionLabel, Spinner, StatusDot, cn, useContextMenu } from '@oide/ui';
import { onWall, useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { openNewProject } from '../../../stores/newProject';
import { useScope } from '../../../stores/scope';
import { useWall } from '../wallState';
import { useMarksShown } from '../line/useMarks';
import { inWallView, matchesFilter, queryWords } from '../logic';
import { focusTile, tileDomId } from './AgentTile';
import { ResizableAside } from '../../../components/ResizableAside';
import { OnceTip } from '../../../components/OnceTip';
import { StatusMark } from '../../../components/StatusMark';
import { MARK_PHRASE } from '../../../lib/line';
import { PANELS } from '../../../lib/panels';
import { usePhone, useTouch } from '../../../lib/phone';
import { agentMenuItems, agentMenuLabel } from '../../../lib/agentMenu';
import { trackContextMenuOpened } from '../../../lib/telemetry';
import { useArchiveAgent } from './VideoTakes';
import { useGit, useSyncStates } from '../../SourceControl/gitStore';
import { runSync } from '../../SourceControl/actions';
import { CommitDialog } from '../../SourceControl/CommitDialog';
import { DeleteProjectDialog, RemoveProjectDialog, projectMenuItems, type ProjectDialog } from './ProjectMenu';
import { projectMenuCommandsFor } from '../../../extensions/model';
import { useExtensions } from '../../../extensions/store';
import { ProjectStatusIcon } from '../../../extensions/ExtensionStatusView';

/** Opens the New project dialog (open a folder, clone a repository, or create one). */
export function openProject(): void {
  openNewProject('open');
}

/**
 * Projects + sessions tree (Main.dc.html left aside, 248px). "All projects" and each project
 * header are the shared project scope switcher (they scope the Wall, Files and Source control).
 * Clicking an agent selects its tile, or its row on the line; from Archived it goes to the one of the two used last.
 * On a phone it is the sheet `sheet` opens, and a project or an agent chosen there closes it.
 */
export function ProjectSidebar({ sheet }: { sheet?: { open: boolean; onClose(): void } }) {
  const phone = usePhone();
  const close = sheet?.onClose;
  const chosen = useCallback(() => close?.(), [close]);
  const projects = useProjects((s) => s.list);
  const scope = useScope((s) => s.scope);
  const line = useWall((s) => s.view === 'line');
  const total = useAgents((s) => s.order.filter((id) => { const a = s.byId[id]; return !!a && onWall(a); }).length);
  // main fetches every project in the background; `behind` from git.sync drives each Pull button.
  useSyncStates(projects.map((p) => p.id));
  // Opened from a project's right-click menu; keeps the project so it outlives its removal.
  const [dialog, setDialog] = useState<ProjectDialog>();
  return (
    <>
      <ResizableAside panel={PANELS.wallProjects} sheet={sheet && { ...sheet, title: 'Projects' }} aria-label="Projects" className="flex flex-col gap-1 px-2.5 py-3.5 bg-panel border-r border-line box-border overflow-y-auto">
        <div className="flex items-center justify-between px-1.5 pb-2">
          <SectionLabel as="h2" className="phone:hidden">Projects</SectionLabel>
          {phone ? (
            <Button size={32} icon="plus" className="grow min-h-11" onClick={openProject}>
              New project
            </Button>
          ) : (
            <IconButton icon="plus" aria-label="New project" title="New project: open a folder, clone or create a repository" onClick={openProject} />
          )}
        </div>

        <button
          type="button"
          aria-pressed={scope === 'all'}
          title="Scopes the wall, Files and Source control"
          onClick={() => {
            void useScope.getState().setScope('all');
            chosen();
          }}
          className={cn(
            'flex items-center gap-2 p-1.5 mb-1 touch:min-h-11 border rounded-[7px] text-[13px] font-semibold text-left',
            scope === 'all' ? 'border-line-3 bg-selected text-ink' : 'border-transparent bg-transparent text-ink-2 hover:bg-raised',
          )}
        >
          <Icon name="projects" className="text-ink-3" />
          <span className="flex-1">All projects</span>
          <span className="text-ink-3 text-[12px] font-normal">{total}</span>
        </button>

        {projects.map((p, i) => (
          <ProjectGroup key={p.id} project={p} selected={scope === p.id} first={i === 0} onDialog={setDialog} onChosen={chosen} />
        ))}

        <div className="flex-1" />
        {line ? <LineLegend /> : <TilesLegend />}
      </ResizableAside>
      {/* Outside the aside: on a phone Back closes the sheet, which hides everything in it. */}
      {dialog && <ProjectDialogs dialog={dialog} onClose={() => setDialog(undefined)} />}
    </>
  );
}

function ProjectDialogs({ dialog, onClose }: { dialog: ProjectDialog; onClose: () => void }) {
  const { kind, project } = dialog;
  const sync = useGit((s) => s.byProject[project.id]?.sync);
  if (kind === 'remove') return <RemoveProjectDialog project={project} onClose={onClose} />;
  if (kind === 'delete') return <DeleteProjectDialog project={project} sync={sync} onClose={onClose} />;
  return <CommitDialog open onClose={onClose} projectId={project.id} projectName={project.name} branch={sync?.branch ?? 'main'} files={sync?.dirtyFiles ?? []} />;
}

const LEGEND = 'flex flex-col gap-1.5 p-2.5 mt-3 border border-line-2 rounded-lg bg-card';

/** The line's legend: the marks its rows have now, drawn as the rows draw them. Nothing while the line has no rows. */
function LineLegend() {
  const scope = useScope((s) => s.scope);
  const query = useWall((s) => s.query);
  const marks = useMarksShown(scope, query);
  if (marks.length === 0) return null;
  return (
    <div className={LEGEND}>
      <SectionLabel>Legend</SectionLabel>
      <ul aria-label="Legend" className="list-none m-0 p-0 flex flex-col gap-1.5">
        {marks.map((mark) => (
          <li key={mark} className="flex items-center gap-2 text-ink-2">
            <StatusMark mark={mark} />
            {MARK_PHRASE[mark]}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TilesLegend() {
  return (
    <div className={LEGEND}>
      <SectionLabel>Legend</SectionLabel>
      <LegendRow color="var(--color-ok)">Running</LegendRow>
      <LegendRow color="var(--color-warn)">Waiting on you</LegendRow>
      <LegendRow color="var(--color-review)">Ready for review</LegendRow>
      <span className="flex items-center gap-2 text-ink-2 mt-1">
        <span className="font-mono h-4 px-[5px] rounded-lg border border-line-4 text-[9.5px] text-ink-3 inline-flex items-center">S</span>
        Subagent, letter = model
      </span>
    </div>
  );
}

function LegendRow({ color, children }: { color: string; children: string }) {
  return (
    <span className="flex items-center gap-2 text-ink-2">
      <StatusDot color={color} size={7} />
      {children}
    </span>
  );
}

function ProjectGroup({ project, selected, first, onDialog, onChosen }: { project: Project; selected: boolean; first: boolean; onDialog: (d: ProjectDialog) => void; onChosen: () => void }) {
  const ids = useAgents(useShallow((s) => s.order.filter((id) => { const a = s.byId[id]; return !!a && a.projectId === project.id && onWall(a); })));
  const menu = useContextMenu({ keyOffset: 24, onOpen: (via) => trackContextMenuOpened('wall_project', via) });
  const rowRef = useRef<HTMLButtonElement>(null);
  const phone = usePhone();
  const touch = useTouch();
  return (
    <div className={cn('flex flex-col gap-0.5', !first && 'mt-1.5')} role="group" aria-label={project.name}>
      <div className="flex items-center gap-1">
        <button
          ref={rowRef}
          type="button"
          aria-pressed={selected}
          title={`Show only ${project.name}`}
          aria-haspopup="menu"
          onClick={() => {
            // In the sheet a tap always chooses: it closes, so nobody would see that the project was let go.
            void useScope.getState().setScope(selected && !phone ? 'all' : project.id);
            onChosen();
          }}
          // Right click, or the keyboard's way in: the Menu key or Shift+F10 opens it under the row.
          {...menu.bind()}
          className={cn(
            'flex flex-1 min-w-0 items-center gap-2 p-1.5 touch:min-h-11 rounded-sm border-0 font-semibold text-[13px] text-left',
            selected || menu.open ? 'bg-selected text-ink' : 'bg-transparent text-ink hover:bg-raised',
          )}
        >
          <Icon name="folder" className="text-ink-3" />
          <span className="flex-1 truncate">{project.name}</span>
          <span className="text-ink-3 text-[12px] font-normal">{ids.length}</span>
        </button>
        <ProjectStatusIcon projectId={project.id} />
        <PullButton project={project} />
        {touch && (
          <IconButton icon="more" iconSize={20} aria-label={`Actions for ${project.name}`} aria-haspopup="menu" aria-expanded={menu.open} onClick={(e) => menu.openFrom(e.currentTarget)} />
        )}
      </div>
      {menu.open && menu.menu(projectMenuItems(project, useGit.getState().byProject[project.id]?.sync, onDialog, projectMenuCommandsFor(useExtensions.getState().installed, project.id, useExtensions.getState().projectStates[project.id])), `Actions for ${project.name}`)}
      {ids.map((id) => (
        <SidebarAgent key={id} agentId={id} onChosen={onChosen} />
      ))}
      {/* Once there is an agent to scope: only the first project row offers it (the first copy to ask wins). */}
      {first && (
        <OnceTip id="wall.project-scope" byTouch="Tap a project to show only its agents. It also scopes Files and Source control. Its ··· starts an agent there, pulls, commits or pushes." anchorRef={rowRef} when={ids.length > 0} placement="right" title="Focus on one project">
          Click a project to show only its agents. It also scopes Files and Source control. Right-click it to start an agent
          there, pull, commit or push.
        </OnceTip>
      )}
    </div>
  );
}

/**
 * "Pull N" next to a project whose main checkout is behind its upstream (after the background
 * fetch). Runs `git pull --ff-only`; when the branch also has unpushed commits (diverged) it opens the
 * rebase-or-merge dialog instead. Other failures (local changes in the way) toast git's reason.
 */
function PullButton({ project }: { project: Project }) {
  const behind = useGit((s) => s.byProject[project.id]?.sync?.behind ?? 0);
  const upstream = useGit((s) => s.byProject[project.id]?.sync?.upstream);
  const branch = useGit((s) => s.byProject[project.id]?.sync?.branch);
  const ahead = useGit((s) => s.byProject[project.id]?.sync?.ahead ?? 0);
  const [busy, setBusy] = useState(false);
  if (behind <= 0 && !busy) return null;
  const commits = `${behind} new ${behind === 1 ? 'commit' : 'commits'}`;
  const pull = async () => {
    setBusy(true);
    await runSync(project.id, 'Pull', 'sidebar');
    setBusy(false);
  };
  return (
    <button
      type="button"
      onClick={() => void pull()}
      disabled={busy}
      aria-label={`Pull ${commits} into ${project.name}`}
      aria-haspopup={ahead > 0 ? 'dialog' : undefined}
      title={
        ahead > 0
          ? `${branch ?? 'This branch'} has diverged from ${upstream ?? 'its upstream'} (${behind} behind, ${ahead} to push). Rebase or merge to combine them.`
          : `${branch ?? 'This branch'} is ${behind} behind ${upstream ?? 'its upstream'}. Pull ${commits} (fast-forward only).`
      }
      className="shrink-0 inline-flex items-center gap-1 h-[22px] touch:h-11 px-1.5 touch:px-3 rounded-sm border border-warn-line bg-transparent text-warn text-[11.5px] font-semibold hover:bg-warn-bg-2 disabled:opacity-60"
    >
      {busy ? <Spinner size={12} label={`Pulling ${project.name}`} /> : <Icon name="arrow-down" size={12} />}
      <span>Pull</span>
      {!busy && <span className="font-normal tabular-nums">{behind}</span>}
    </button>
  );
}

/** The agent whose tile or row to select: a reviewer has no row on the line, the builder it reviews stands for it (lib/line.ts). */
function shownAs(agentId: string): string {
  const builder = useWall.getState().view === 'line' ? useAgents.getState().byId[agentId]?.reviewOf : undefined;
  return builder ?? agentId;
}

/**
 * Archived has no live agents: go to the live view used last and select the agent there. Its tile or row is not drawn
 * yet, so the filter, the search and the scope are each asked whether they hide it, and only one that does is reset.
 */
function selectFromArchived(agentId: string): void {
  useWall.getState().showLive();
  const { view, filter, query, setFilter, setQuery, setFocused } = useWall.getState();
  const target = shownAs(agentId);
  const { byId } = useAgents.getState();
  const agent = byId[target] ?? byId[agentId];
  if (!agent) return;
  const { scope, setScope } = useScope.getState();
  const projects = useProjects.getState().list;
  if (scope !== 'all' && agent.projectId !== scope) void setScope('all');
  if (!inWallView(agent, { scope: 'all', words: queryWords(query), projects })) setQuery('');
  // The line has no filter chips.
  if (view !== 'line' && !matchesFilter(agent, filter)) setFilter('all');
  setFocused(target);
  requestAnimationFrame(() => focusTile(target));
}

/**
 * One agent under its project. Click selects its tile or row (from Archived, in the live view used last); a right-click,
 * or the Menu key / Shift+F10, opens the agent's menu (`agentMenuItems`, the tile's). Subscribes to a few fields only;
 * the menu reads the whole agent.
 */
const SidebarAgent = memo(function SidebarAgent({ agentId, onChosen }: { agentId: string; onChosen: () => void }) {
  const title = useAgents((s) => s.byId[agentId]?.title ?? '');
  const status = useAgents((s) => s.byId[agentId]?.status);
  // Its turn is over, but it needs the person: amber, as its mark on the line.
  const forVault = useAgents((s) => Boolean(s.byId[agentId] && restsOnVault(s.byId[agentId])));
  const purpose = useAgents((s) => s.byId[agentId]?.purpose);
  const videoExport = useAgents((s) => s.byId[agentId]?.videoExport);
  const focused = useWall((s) => s.focusedId === agentId);
  const menu = useContextMenu({ keyOffset: 32, onOpen: (via) => trackContextMenuOpened('wall_sidebar_agent', via) });
  // Archive from the menu asks first for a video export session, like the tile's.
  const { archive, dialog: archiveDialog } = useArchiveAgent({ id: agentId, title, purpose, videoExport });
  const agent = menu.open ? useAgents.getState().byId[agentId] : undefined;
  const select = () => {
    if (useWall.getState().view === 'archived') return selectFromArchived(agentId);
    const target = shownAs(agentId);
    const el = document.getElementById(tileDomId(target));
    if (el) {
      el.focus();
      el.scrollIntoView?.({ block: 'nearest' });
    } else {
      // Hidden by the filter, the search or the scope: show everything, then select it.
      useWall.getState().setFilter('all');
      useWall.getState().setQuery('');
      void useScope.getState().setScope('all');
      useWall.getState().setFocused(target);
      requestAnimationFrame(() => document.getElementById(tileDomId(target))?.focus());
    }
  };
  return (
    <>
      <button
        type="button"
        onClick={() => {
          select();
          onChosen();
        }}
        {...menu.bind()}
        aria-current={focused ? 'true' : undefined}
        title={title}
        className={cn(
          'flex items-start touch:items-center gap-2 py-[5px] pr-1.5 pl-8 touch:min-h-11 rounded-sm border-0 text-left text-[13px] leading-[1.3]',
          focused || menu.open ? 'bg-selected text-ink' : 'bg-transparent text-ink-2 hover:bg-raised',
        )}
      >
        {/* Full titles wrap to two lines (the canvas lists short names; ours are the agent's goal). */}
        {status && <StatusDot status={status} color={forVault ? 'var(--color-warn)' : undefined} size={7} className="mt-[5px] touch:mt-0" />}
        <span className="line-clamp-2 min-w-0 break-words">{title}</span>
      </button>
      {agent && menu.menu(agentMenuItems(agent, { surface: 'wall_sidebar_agent', archive: () => void archive() }), agentMenuLabel(agent))}
      {archiveDialog}
    </>
  );
});
