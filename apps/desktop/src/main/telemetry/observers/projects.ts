import type { CommandName } from '@oide/protocol';
import type { CommandHandler, FailureHandler, ObserverSection } from './state.js';

/** Projects: how one was added (or why it could not be) and how one was removed. Never paths, URLs or names. */

const PROJECT_METHOD = {
  'projects.open': 'open',
  'projects.initFolder': 'init',
  'projects.create': 'create',
  'projects.clone': 'clone',
} as const satisfies Partial<Record<CommandName, string>>;

type AddCommand = keyof typeof PROJECT_METHOD;

const ADD_FAILED_REASONS = ['not_a_repo', 'git_missing', 'auth', 'not_found', 'network', 'exists', 'no_identity', 'forbidden_path'] as const;

// New project: how it came in only (never the path, URL or name). A cancelled clone or picker is null.
const added: CommandHandler = (ctx, { name, input, output }) => {
  if (!output) return;
  const method = PROJECT_METHOD[name as AddCommand];
  const source = (input as { source?: unknown }).source;
  ctx.emit('project_added', { method, ...(name === 'projects.clone' ? { source: source === 'github' ? 'github' : 'url' } : {}) });
};

const addFailed: FailureHandler = (ctx, name, failure) => {
  const reason =
    failure.reason && (ADD_FAILED_REASONS as readonly string[]).includes(failure.reason)
      ? (failure.reason as (typeof ADD_FAILED_REASONS)[number])
      : 'other';
  ctx.emit('project_add_failed', { method: PROJECT_METHOD[name as AddCommand], reason });
};

export const projects: ObserverSection = {
  name: 'projects',
  commands: {
    'projects.open': added,
    'projects.initFolder': added,
    'projects.create': added,
    'projects.clone': added,
    // Remove / Remove & delete: which one and whether the folder went to the trash (never the path or name).
    'projects.remove': (ctx) => {
      ctx.emit('project_removed', { delete_files: false, deleted: false });
    },
    'projects.delete': (ctx, { output }) => {
      ctx.emit('project_removed', { delete_files: true, deleted: (output as { deleted: boolean }).deleted });
    },
  },
  failures: {
    'projects.open': addFailed,
    'projects.initFolder': addFailed,
    'projects.create': addFailed,
    'projects.clone': addFailed,
  },
};
