import type { CommandOutput, Project, Settings } from '@oide/protocol';

/**
 * The five parts a project needs before Autopilot can work in it (wiki setup.md › A project's five parts), in the order
 * its setup list shows them. The same ids as the telemetry event `project_setup_part`.
 */
export const PROJECT_PARTS = ['trust', 'dependencies', 'checks', 'landing', 'board'] as const;
export type ProjectPart = (typeof PROJECT_PARTS)[number];

export interface ProjectPartsInput {
  project: Pick<Project, 'id' | 'trusted'>;
  /** `checks.forProject`; null while it is read, or when it can't be. */
  checks: Pick<CommandOutput<'checks.forProject'>, 'trusted' | 'checks' | 'accepted' | 'setup'> | null;
  settings: { agents: { landing: Pick<Settings['agents']['landing'], 'mode'> } } | null;
  /** The project's boards that have a queue; undefined while they are read, or when they can't be. */
  queueBoards: readonly unknown[] | undefined;
}

/** Whether each part is done; undefined while what it is read from is not known. */
export type ProjectParts = Record<ProjectPart, boolean | undefined>;

/** Reads the real settings, so a part done anywhere else is done here too. */
export function projectParts({ project, checks, settings, queueBoards }: ProjectPartsInput): ProjectParts {
  // Just trusted: the answer from before says nothing about its commands yet.
  const info = checks?.trusted ? checks : null;
  const setup = info?.setup;
  return {
    trust: project.trusted,
    // Without a lockfile and a command, new worktrees start without dependencies. Turning the install off is a choice.
    dependencies: !project.trusted ? false : setup && !(setup.kind === 'none' && setup.reason === 'no-lockfile'),
    // An empty list counts as accepted in main: nothing is declared, so it is not done.
    checks: !project.trusted ? false : info ? info.checks.length > 0 && info.accepted : undefined,
    // Keep Manual saves `manual`: a choice differs from the default.
    landing: settings ? settings.agents.landing.mode[project.id] !== undefined : undefined,
    board: queueBoards && queueBoards.length > 0,
  };
}

/** How many of the five are done. */
export const projectPartsDone = (parts: ProjectParts): number => PROJECT_PARTS.filter((p) => parts[p]).length;
