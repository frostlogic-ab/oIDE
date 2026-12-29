import type { Project, Settings } from '@oide/protocol';
import { PROJECT_PARTS, projectParts, projectPartsDone } from '../../lib/setup/projectParts';
import { useQueueBoards } from '../Autopilot/ProjectSettings';
import type { ProjectChecksState } from './ProjectChecksEditor';

/** The five parts of a project as they are now, for its setup list and for setup's First project step. */
export function useProjectParts(project: Project, settings: Settings | null, checks: ProjectChecksState) {
  const { boards, error: boardsError } = useQueueBoards(project.id);
  const parts = projectParts({ project, checks: checks.info, settings, queueBoards: boardsError ? undefined : boards });
  const done = projectPartsDone(parts);
  return {
    parts,
    done,
    all: done === PROJECT_PARTS.length,
    /** A part is still being read, so the count is not known yet. One that can't be read counts as not done. */
    reading: PROJECT_PARTS.some((k) => parts[k] === undefined) && !checks.error && !boardsError,
    board: boards?.[0],
    boardsError,
  };
}
