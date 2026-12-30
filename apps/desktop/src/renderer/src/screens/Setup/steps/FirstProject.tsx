import { useState } from 'react';
import type { Project } from '@oide/protocol';
import { Button, Icon, SectionLabel } from '@oide/ui';
import { NewProjectWays } from '../../../components/NewProjectWays';
import { openProjectSettings } from '../../../lib/projectSettings';
import { lastUsedProject } from '../../../lib/setup/lastUsedProject';
import { PROJECT_PARTS } from '../../../lib/setup/projectParts';
import { useAgents } from '../../../stores/agents';
import { useCloning } from '../../../stores/cloning';
import type { NewProjectTab } from '../../../stores/newProject';
import { useProjects } from '../../../stores/projects';
import { useSettings } from '../../../stores/settings';
import { useProjectChecks } from '../../Review/ProjectChecks';
import { useProjectParts } from '../../Settings/useProjectParts';
import { StepIntro } from '../StepIntro';

/** What the project's own settings ask for next, so that nobody meets the words there first. */
const NEXT = [
  ['Checks', 'Commands oIDE runs on an agent’s work before you see it, such as your tests and lint. Work that fails goes back to the agent. oIDE looks for them in your project, and you accept them once.'],
  ['Dependencies', 'How a fresh worktree installs what it needs. Taken from your lockfile when there is one.'],
  ['How work lands', 'By hand, as a pull request, or merged into main.'],
  ['A board', 'Autopilot starts an agent for each card you approve on it.'],
] as const;

/** Step 6 of setup: open, clone or create the first project, then on to its settings. */
export default function FirstProject() {
  const projects = useProjects((s) => s.list);
  const loaded = useProjects((s) => s.loaded);
  const lastId = useAgents((s) => lastUsedProject(projects, Object.values(s.byId))?.id);
  const project = projects.find((p) => p.id === lastId);
  // A clone that still runs from an earlier visit is on its own tab.
  const [tab, setTab] = useState<NewProjectTab>(() => (useCloning.getState().running ? 'clone' : 'open'));
  const [busy, setBusy] = useState(false);
  return (
    <>
      <StepIntro title="Add your first project">A project is a git repository. Every agent you spawn in it gets its own worktree and branch.</StepIntro>
      {/* Main lists the new project before its command answers: the ways stay until then, as they go on to its settings. */}
      {project && !busy ? (
        <ProjectCard key={project.id} project={project} />
      ) : (
        (loaded || busy) && (
          <section aria-label="Add a project" className="mt-5 rounded-[10px] border border-line-2 bg-card">
            <NewProjectWays
              tab={tab}
              onTab={setTab}
              busy={busy}
              setBusy={setBusy}
              tabsClassName="px-3 gap-1 phone:px-1 phone:gap-0 phone:justify-between"
              tabClassName="h-10! px-2.5! text-[12.5px]!"
              panelClassName="px-4 py-3.5"
            />
          </section>
        )
      )}
      <SectionLabel as="h2" className="mt-6">
        Next, in the project’s own settings
      </SectionLabel>
      <dl className="m-0 mt-1">
        {NEXT.map(([term, text]) => (
          <div key={term} className="flex gap-2.5 phone:flex-col phone:gap-1 py-2.5 border-t border-line-6 first:border-t-0">
            <dt className="w-32 shrink-0 text-[13px] font-semibold phone:w-auto">{term}</dt>
            <dd className="m-0 flex-1 min-w-0 text-[12.5px] leading-[1.45] text-ink-3">{text}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** The project there is, and how far its setup list got. */
function ProjectCard({ project: p }: { project: Project }) {
  const settings = useSettings((s) => s.settings);
  const checks = useProjectChecks(p.id, p.trusted);
  const { done, all, reading } = useProjectParts(p, settings, checks);
  return (
    <section aria-label={p.name} className="mt-5 flex items-center gap-3 phone:flex-wrap px-4 py-3.5 rounded-[10px] border border-line-2 bg-card text-[13px]">
      <Icon name="folder" size={18} className="shrink-0 text-ok" />
      <span className="flex-1 min-w-0 flex flex-col gap-1">
        <span className="font-semibold wrap-anywhere">{p.name}</span>
        <span role="status" className="text-[12.5px] leading-[1.45] text-ink-3">
          {reading ? 'Reading its settings…' : `${done} of ${PROJECT_PARTS.length} parts set up`}
        </span>
      </span>
      {!reading &&
        (all ? (
          <Button size={32} onClick={() => openProjectSettings(p.id, 'project', 'setup')}>
            Open its settings
          </Button>
        ) : (
          <Button size={32} onClick={() => openProjectSettings(p.id, 'project-setup', 'setup')}>
            Go on setting it up
          </Button>
        ))}
    </section>
  );
}
