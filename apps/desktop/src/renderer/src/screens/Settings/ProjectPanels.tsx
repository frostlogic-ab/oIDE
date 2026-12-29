/**
 * Settings › Projects › Open projects: one bordered, collapsible panel per project, so it is clear where
 * each project's settings start and end. The header (name, path, summary chips, Trusted) always shows;
 * the setup list, Checks, Autopilot, Landing, Designs and Branches and worktrees sit in the body, collapsed by default. See
 * docs/wiki/pages/screen-settings.md.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { landingModeOf, type Project, type Settings } from '@oide/protocol';
import { Icon, Tooltip, cn } from '@oide/ui';
import { readFlags, writeFlags } from '../../lib/localFlags';
import { useSetTrust } from '../../lib/useSetTrust';
import { useLanding } from '../../stores/landing';
import { settingsAnchorId, useRouter, type SettingsAnchor } from '../../stores/router';
import { toast } from '../../stores/ui';
import { useProjectChecks } from '../Review/ProjectChecks';
import type { LoadError } from './index';
import { ProjectAutopilotExtensions } from './ProjectAutopilotExtensions';
import { ProjectAutopilotModels } from './ProjectAutopilotModels';
import { ProjectChecksEditor } from './ProjectChecksEditor';
import { ProjectKeepBoth } from './ProjectKeepBoth';
import { ProjectLeftovers } from './ProjectLeftovers';
import { ProjectGateBatch } from './ProjectGateBatch';
import { ProjectLanding } from './ProjectLanding';
import { ProjectReadyWorktrees } from './ProjectReadyWorktrees';
import { ProjectSetupCommandField } from './ProjectSetupCommandField';
import { ProjectSetupList, useSetupListHidden } from './ProjectSetupList';
import { ProjectDesignRules } from './ProjectDesignRules';
import { GroupHeading, Rd, inp, outlineBtn } from './ui';

/* ------------------------------------------------------------ expanded state */

const STORAGE_KEY = 'oide.settings.projectPanels';

/**
 * Which panels a person opened or closed, by project id: local UI state on this computer (not a
 * setting), kept in localStorage so it survives reopening Settings and restarting oIDE. A project with
 * no entry uses the default (collapsed, or expanded when it is the only project).
 */
export const useProjectPanels = create<{
  expanded: Record<string, boolean>;
  setExpanded(ids: readonly string[], open: boolean): void;
}>((set) => ({
  expanded: readFlags(STORAGE_KEY),
  setExpanded: (ids, open) =>
    set((s) => {
      const expanded = { ...s.expanded };
      for (const id of ids) expanded[id] = open;
      writeFlags(STORAGE_KEY, expanded);
      return { expanded };
    }),
}));

/** Settings anchors that point at one project's block: a link to one of them opens that project's panel. */
const PROJECT_ANCHORS: ReadonlySet<SettingsAnchor> = new Set([
  'project',
  'project-setup',
  'checks',
  'setup',
  'landing',
  'keep-both',
  'leftovers',
]);

/** With more projects than this, a filter field and Expand all / Collapse all show above the list. */
export const FILTER_FROM = 6;

/* ------------------------------------------------------------- summary chips */

type Landing = Settings['agents']['landing'];

/**
 * How the project lands Verified work, for the header chip: its How work lands choice
 * (`landingModeOf`). Under Manual, a forge auto-merge switch still on from before says so.
 */
export function landingLabel(landing: Landing, projectId: string): string {
  const mode = landingModeOf({ agents: { landing } }, projectId);
  if (mode === 'merge_main') return 'Merge into main';
  if (mode === 'pull_request') return landing.autoMerge[projectId]?.on ? 'Pull request · auto-merge' : 'Pull request';
  return landing.autoMerge[projectId]?.on ? 'Manual · auto-merge on' : 'Manual';
}

interface Chip {
  label: string;
  /** Where clicking it scrolls to (a DOM id inside the panel). */
  target: string;
  warn?: boolean;
}

const chipCls =
  'inline-flex items-center h-[22px] px-2 rounded-[11px] border text-[11.5px] whitespace-nowrap';

/* ------------------------------------------------------------------- section */

export function ProjectPanels({
  projects,
  errors,
  settings,
}: {
  projects: Project[];
  errors: LoadError[];
  settings: Settings | null;
}) {
  const route = useRouter((s) => s.route);
  const linked =
    route.screen === 'settings' && route.params.anchor && PROJECT_ANCHORS.has(route.params.anchor)
      ? route.params.projectId
      : undefined;
  const stored = useProjectPanels((s) => s.expanded);
  const setExpanded = useProjectPanels((s) => s.setExpanded);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');

  // A link to one project's block opens its panel, and keeps it open after the link is consumed.
  // A layout effect: the panel is open before Settings looks for the block to scroll to.
  const toSetupList = route.screen === 'settings' && route.params.anchor === 'project-setup';
  useLayoutEffect(() => {
    if (!linked) return;
    setExpanded([linked], true);
    // A link to a setup list a person put away shows it again.
    if (toSetupList) useSetupListHidden.getState().setHidden(linked, false);
  }, [linked, toSetupList, setExpanded]);

  const onDirty = useCallback(
    (id: string, d: boolean) => setDirty((m) => (!!m[id] === d ? m : { ...m, [id]: d })),
    [],
  );
  const isExpanded = (id: string) => !!dirty[id] || id === linked || (stored[id] ?? projects.length === 1);

  const many = projects.length >= FILTER_FROM;
  const q = query.trim().toLowerCase();
  const shown =
    many && q
      ? projects.filter((p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q))
      : projects;

  const setTrust = useSetTrust();

  return (
    <>
      {projects.length === 0 && <Rd className="mt-3">No projects open.</Rd>}
      {many && (
        <div className="mt-3 flex items-center gap-2 flex-wrap">
          <input
            type="search"
            aria-label="Filter projects"
            placeholder="Filter by name or path"
            className={cn(inp, 'flex-1 min-w-[200px]')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            type="button"
            className={outlineBtn}
            onClick={() =>
              setExpanded(
                shown.map((p) => p.id),
                true,
              )
            }
          >
            Expand all
          </button>
          <button
            type="button"
            className={outlineBtn}
            onClick={() =>
              setExpanded(
                shown.map((p) => p.id),
                false,
              )
            }
          >
            Collapse all
          </button>
        </div>
      )}
      {many && q && shown.length === 0 && <Rd className="mt-3">No project matches "{query.trim()}".</Rd>}
      <div className="mt-3 flex flex-col gap-3">
        {shown.map((p) => (
          <ProjectPanel
            key={p.id}
            project={p}
            errors={errors.filter((e) => e.projectId === p.id)}
            settings={settings}
            expanded={isExpanded(p.id)}
            dirty={!!dirty[p.id]}
            onExpanded={(open) => setExpanded([p.id], open)}
            onDirty={onDirty}
            onTrust={(t) => void setTrust(p, t)}
          />
        ))}
      </div>
    </>
  );
}

/* --------------------------------------------------------------------- panel */

function ProjectPanel({
  project: p,
  errors,
  settings,
  expanded,
  dirty,
  onExpanded,
  onDirty,
  onTrust,
}: {
  project: Project;
  errors: LoadError[];
  settings: Settings | null;
  expanded: boolean;
  dirty: boolean;
  onExpanded(open: boolean): void;
  onDirty(projectId: string, dirty: boolean): void;
  onTrust(trusted: boolean): void;
}) {
  const base = useId();
  const nameId = `${base}-name`;
  const bodyId = `${base}-body`;
  const autopilotId = `${base}-autopilot`;
  const landingId = `${base}-landing`;
  const branchesId = `${base}-branches`;
  const designId = `${base}-design`;
  const errorsId = `settings-project-errors-${p.id}`;
  const checks = useProjectChecks(p.id, p.trusted);
  const [rulesUnreadable, setRulesUnreadable] = useState(false);
  const hold = useLanding((s) => s.status.projects.find((x) => x.projectId === p.id)?.holding);
  const [checksDirty, setChecksDirty] = useState(false);
  const [setupDirty, setSetupDirty] = useState(false);
  const listHidden = useSetupListHidden((s) => !!s.hidden[p.id]);
  useEffect(() => onDirty(p.id, checksDirty || setupDirty), [onDirty, p.id, checksDirty, setupDirty]);

  const toggle = () => {
    // Unsaved edits of the checks or the setup command keep the panel open: closing it would hide them.
    if (expanded && dirty) {
      toast(`Save or discard the edits in ${p.name} first`, 'info');
      return;
    }
    onExpanded(!expanded);
  };

  /** Open the panel and bring one of its blocks into view (a summary chip's click). */
  const reveal = (target: string) => {
    onExpanded(true);
    requestAnimationFrame(() => {
      const el = document.getElementById(target);
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.focus({ preventScroll: true });
    });
  };

  /** Puts the setup list away. Its button goes with it, so the panel takes the focus. */
  const hideSetupList = () => {
    useSetupListHidden.getState().setHidden(p.id, true);
    document.getElementById(settingsAnchorId('project', p.id))?.focus({ preventScroll: true });
  };

  const { info, error } = checks;
  const chips = useMemo(() => {
    const out: Chip[] = [];
    if (errors.length)
      out.push({
        label:
          errors.length === 1 ? "Can't read a settings file" : `Can't read ${errors.length} settings files`,
        target: errorsId,
        warn: true,
      });
    if (!p.trusted) return out;
    const checksAt = settingsAnchorId('checks', p.id);
    if (error) out.push({ label: "Can't read checks", target: checksAt, warn: true });
    else if (info) {
      const n = info.checks.length;
      out.push({ label: n === 0 ? 'No checks' : `${n} ${n === 1 ? 'check' : 'checks'}`, target: checksAt });
      if (n > 0 && !info.accepted) out.push({ label: 'Checks to accept', target: checksAt, warn: true });
      if (info.errors.length) out.push({ label: 'checks.json has errors', target: checksAt, warn: true });
    }
    if (settings)
      out.push({
        label: landingLabel(settings.agents.landing, p.id),
        target: settingsAnchorId('landing', p.id),
      });
    if (rulesUnreadable)
      out.push({
        label: "Can't read branch rules",
        target: settingsAnchorId('landing', p.id),
        warn: true,
      });
    if (hold && settings && landingModeOf(settings, p.id) === 'merge_main')
      out.push({ label: 'Landing on hold', target: settingsAnchorId('landing', p.id), warn: true });
    return out;
  }, [errors.length, errorsId, p.trusted, p.id, info, error, settings, rulesUnreadable, hold]);

  return (
    <section
      aria-labelledby={nameId}
      id={settingsAnchorId('project', p.id)}
      data-project-panel={p.id}
      tabIndex={-1}
      className="rounded-[10px] border border-line-3 bg-card outline-none scroll-mt-4 focus-visible:border-accent"
    >
      <div className="flex items-center gap-x-3 gap-y-2 flex-wrap px-3 py-2.5">
        <h3 className="m-0 flex-1 min-w-[180px] text-[13px] font-normal">
          <Tooltip
            content={<span className="font-mono">{p.path}</span>}
            portal
            placement="bottom-start"
            className="whitespace-normal! break-all w-max max-w-[480px]"
            anchorClassName="flex! w-full"
          >
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={bodyId}
              aria-labelledby={nameId}
              onClick={toggle}
              className="max-w-full min-w-0 flex items-center gap-2 h-7 touch:min-h-11 px-1 -mx-1 border-0 rounded-md bg-transparent text-left text-ink hover:bg-raised"
            >
              <Icon
                name={expanded ? 'chevron-down' : 'chevron-right'}
                size={14}
                className="shrink-0 text-ink-3"
              />
              <span id={nameId} className="font-semibold shrink-0 max-w-[60%] truncate">
                {p.name}
              </span>
              <span className="font-mono text-[11.5px] text-ink-3 truncate min-w-0">{p.path}</span>
            </button>
          </Tooltip>
        </h3>
        <div className="ml-auto flex items-center gap-x-3 gap-y-1.5 flex-wrap">
          {(chips.length > 0 || dirty) && (
            <ul
              aria-label={`Summary of ${p.name}`}
              className="m-0 p-0 list-none flex items-center gap-1.5 touch:gap-y-[22px] touch:py-[5px] flex-wrap"
            >
              {dirty && (
                <li>
                  <span className={cn(chipCls, 'border-warn-line bg-warn-bg-2 text-warn font-semibold')}>
                    Unsaved changes
                  </span>
                </li>
              )}
              {chips.map((c) => (
                <li key={c.label}>
                  <button
                    type="button"
                    onClick={() => reveal(c.target)}
                    className={cn(
                      chipCls,
                      // 22px to look at, 44px for a finger; the list leaves that room between its lines.
                      'touch:relative touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-[11px]',
                      c.warn
                        ? 'border-warn-line bg-warn-bg-2 text-warn'
                        : 'border-line-3 bg-panel text-ink-2 hover:text-ink hover:border-line-hover',
                    )}
                  >
                    {c.warn && <Icon name="warning" size={12} className="mr-1 shrink-0" />}
                    {c.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <label className="flex items-center gap-2 touch:min-h-11 cursor-pointer text-[12.5px] text-ink-2">
            <input
              type="checkbox"
              className="accent-accent"
              aria-describedby={nameId}
              checked={p.trusted}
              onChange={(e) => onTrust(e.target.checked)}
            />
            Trusted
          </label>
        </div>
      </div>
      {!p.trusted && (
        <Rd className="block px-3 pb-2.5 -mt-1">Trust this project to set checks and landing.</Rd>
      )}
      <div id={bodyId} hidden={!expanded} className="border-t border-line-6 px-3.5 pb-3.5">
        {/* Only in an open panel: it reads the project's boards. It holds no edits, so closing the panel loses nothing. */}
        {expanded && !listHidden && <ProjectSetupList project={p} settings={settings} checks={checks} onReveal={reveal} onHide={hideSetupList} />}
        {errors.length > 0 && (
          <div id={errorsId} tabIndex={-1} className="pt-3 flex flex-col gap-1 outline-none scroll-mt-4">
            {errors.map((e) => (
              <Rd key={e.file} className="text-warn">
                <span className="font-mono">{e.file}</span>: {e.message}
              </Rd>
            ))}
          </div>
        )}
        {!p.trusted && <ProjectSetupCommandField project={p} checks={checks} onDirtyChange={setSetupDirty} />}
        {p.trusted && (
          <>
            <div id={settingsAnchorId('checks', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
              <ProjectChecksEditor project={p} checks={checks} onDirtyChange={setChecksDirty} />
              {settings && <ProjectGateBatch project={p} settings={settings} />}
            </div>
            <ProjectSetupCommandField project={p} checks={checks} onDirtyChange={setSetupDirty} />
            {settings && (
              <section aria-labelledby={autopilotId}>
                <GroupHeading id={autopilotId}>Autopilot</GroupHeading>
                <ProjectAutopilotModels project={p} settings={settings} />
                <ProjectAutopilotExtensions project={p} settings={settings} />
              </section>
            )}
            {settings && (
              <section aria-labelledby={landingId}>
                <GroupHeading id={landingId}>Landing</GroupHeading>
                <div
                  id={settingsAnchorId('landing', p.id)}
                  tabIndex={-1}
                  className="outline-none scroll-mt-4"
                >
                  <ProjectLanding project={p} settings={settings} checks={checks} onRulesUnreadable={setRulesUnreadable} />
                </div>
                <div
                  id={settingsAnchorId('keep-both', p.id)}
                  tabIndex={-1}
                  className="outline-none scroll-mt-4"
                >
                  <ProjectKeepBoth project={p} settings={settings} />
                </div>
              </section>
            )}
            <section aria-labelledby={designId} data-testid={`design-rules-${p.id}`}>
              <GroupHeading id={designId}>Designs</GroupHeading>
              <ProjectDesignRules project={p} />
            </section>
          </>
        )}
        <section aria-labelledby={branchesId}>
          <GroupHeading id={branchesId}>Branches and worktrees</GroupHeading>
          {/* Not gated on trust in main: an untrusted project keeps the switch here, with its agent branches. */}
          {!p.trusted && settings && (
            <div id={settingsAnchorId('keep-both', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
              <ProjectKeepBoth project={p} settings={settings} />
            </div>
          )}
          {p.trusted && settings && <ProjectReadyWorktrees project={p} settings={settings} />}
          <div id={settingsAnchorId('leftovers', p.id)} tabIndex={-1} className="outline-none scroll-mt-4">
            <ProjectLeftovers project={p} />
          </div>
        </section>
      </div>
    </section>
  );
}
