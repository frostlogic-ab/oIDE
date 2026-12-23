import { ORCHESTRATOR_GUIDE_TOOLS } from '@oide/protocol';

/**
 * The orchestrator's knowledge tools (ADR 0059, wiki orchestrator.md › The feature map and project status):
 * `oide_guide` (oIDE's feature map, worked examples and user guide) and `project_status` (one project's live state).
 * Read-only, offered only to the orchestrator; main answers both. Definitions live here; server.ts lists and routes them.
 */

const { guide, status } = ORCHESTRATOR_GUIDE_TOOLS;

/** Told to any agent but the orchestrator that calls one of these tools. */
export const ORCHESTRATOR_GUIDE_ONLY = `${guide} and ${status} are only for oIDE's orchestrator.`;

export const ORCHESTRATOR_GUIDE_TOOL_DEFS = [
  {
    name: guide,
    description: `What oIDE can do and when to use it. With no argument: the feature index (each feature's id and one line). With feature: that feature's file in full: what it is best for, when not to use it, what it needs, produces, feeds and costs, and the commands and tools that drive it; "examples" gives worked examples, which are not scripts. With search: the best matching sections of the feature map and of oIDE's user guide, to answer the person's "how does … work?" in plain words. Read-only.`,
    inputSchema: {
      type: 'object',
      properties: {
        feature: { type: 'string', description: 'A feature id from the index (e.g. "design", "autopilot"), or "examples".' },
        search: { type: 'string', description: 'Words that must all occur in a section, e.g. "gate reviewer".' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: status,
    description: `Where a project is, read live now: its artifacts by kind and folder, its boards with card counts per role and the designs each was planned from, git (repo, remote, gh signed in), each Autopilot readiness station's state per board, whether Autopilot is on, the Autopilot line over the last 7 days when it ran (runs, merged, median lead time, the stage with the most time, send-backs by step, live agents per stage), and the live agents and those that need the person. With no id: the projects open in oIDE, and the only one in full. Read-only.`,
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'A project id (from this tool with no argument, or oide_invoke projects.list).' },
        artifactId: { type: 'string', description: 'An artifact id: the status of its project, and where the artifact sits.' },
      },
    },
    annotations: { readOnlyHint: true },
  },
] as const;
