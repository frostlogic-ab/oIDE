import { DEFAULT_ACCOUNT, type CliInfo } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

const OK = { ok: true as const };

/** projects.* and scope.* */
export function registerProjectHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  router.register('projects.list', () => s.projects.list());
  // No path: native folder picker. First open asks for trust with a native dialog (see security.md).
  router.register('projects.open', ({ path }) => s.projects.open(path));
  // A project oIDE stops watching (removed, deleted, untrusted): auto-merge it asked for there is turned off (ADR 0038).
  const autoMergeOff = (projectId: string) => s.git.autoMergeOffForProject(projectId).catch((err: unknown) => ctx.log.warn('auto-merge: turning off for a project no longer watched failed', (err as Error).message));
  router.register('projects.remove', async ({ projectId }) => {
    s.projects.require(projectId);
    await autoMergeOff(projectId);
    await s.projects.remove(projectId);
    return OK;
  });
  router.register('projects.delete', async ({ projectId, confirmName }) => {
    if (s.projects.require(projectId).name === confirmName) await autoMergeOff(projectId);
    return s.projects.delete(projectId, confirmName);
  });
  router.register('projects.trust', async ({ projectId, trusted, ask }) => {
    const p = await s.projects.trust(projectId, trusted, { ask });
    if (!trusted) await autoMergeOff(projectId);
    return p;
  });
  // New project: picked folders only (SEC-08); clones ask for trust, new repositories are trusted.
  router.register('projects.initFolder', ({ path, commitFiles }) => s.projects.initFolder(path, commitFiles));
  router.register('projects.create', ({ parent, name, readme }) => s.projects.create(parent, name, readme));
  router.register('projects.clone', ({ url, parent, name }) => s.projects.clone(url, parent, name));
  router.register('projects.cancelClone', () => {
    s.projects.cancelClone();
    return OK;
  });
  router.register('projects.githubRepos', () => s.projects.githubRepos());

  router.register('scope.get', () => s.store.ui.scope());
  // Each window keeps its own scope (docs/wiki/pages/windows.md): the last choice is saved, so new
  // windows and the next launch start on it, but it is not pushed into the other open windows.
  router.register('scope.set', ({ scope }) => {
    if (scope !== 'all' && !s.projects.get(scope)) throw new IpcError(`Unknown project ${scope}`, 'not_found');
    return s.store.ui.setScope(scope);
  });
}

/** cli.* */
export function registerCliHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  router.register('cli.detect', () => s.cli.detect());
  // Sign-in only through Anthropic's own flow: a terminal running the user's `claude`.
  // Opening it clears an old "not signed in" of the CLI's own sign-in, which is also the default account's.
  const claudeSignIn = async (size: { cols?: number | undefined; rows?: number | undefined } | undefined) => {
    s.cli.signInStarted();
    s.accounts.signInStarted(DEFAULT_ACCOUNT);
    return s.platform.terminals.create({ cwd: ctx.userDataDir, command: signInCommand(await s.cli.ensure(), ctx.platform), cols: size?.cols, rows: size?.rows });
  };
  router.register('cli.openSignIn', claudeSignIn);
  // Any agent CLI (ADR 0030). `refresh` re-runs detection (Settings › Check again).
  // Without `refresh`: the current state, which includes the sign-in learned from agents since detection.
  router.register('providers.detect', async ({ provider, refresh }) => {
    const svc = provider === 'antigravity' ? s.agy : provider === 'codex' ? s.codex : s.cli;
    // A refresh is the user checking again (after signing in, say): Claude Code's and agy's "not signed in" is
    // re-learned from agents, Codex's from `codex login status`. Claude Code's own sign-in is also the default account's.
    if (refresh) {
      if (provider === 'claude') s.accounts.signInStarted(DEFAULT_ACCOUNT);
      return svc.recheck();
    }
    await svc.ensure();
    return svc.current();
  });
  // Sign-in only through the vendor's own flow: a terminal running the user's `agy` (Google sign-in on
  // its first run), `codex login` (ChatGPT sign-in in the browser) or `claude`. oIDE never signs in for a CLI and
  // never reads its credentials.
  router.register('providers.openSignIn', async ({ provider, cols, rows }) => {
    if (provider === 'claude') return claudeSignIn({ cols, rows });
    const command =
      provider === 'antigravity'
        ? signInCommand(await s.agy.ensure(), ctx.platform, 'agy')
        : `${signInCommand(await s.codex.ensure(), ctx.platform, 'codex')} login`;
    return s.platform.terminals.create({ cwd: ctx.userDataDir, command, cols, rows });
  });
}

/**
 * The user's agent CLI (`claude`, or `agy` for Antigravity), quoted for their shell (PowerShell on
 * Windows, a POSIX shell elsewhere); no other input. Run bare, it starts the CLI's own sign-in.
 */
export function signInCommand(info: CliInfo, platform: NodeJS.Platform, bare = 'claude'): string {
  const p = info.found && info.path && !/\.(mjs|cjs|js)$/i.test(info.path) ? info.path : undefined;
  return !p ? bare : platform === 'win32' ? `& '${p.replace(/'/g, "''")}'` : `'${p.replace(/'/g, `'\\''`)}'`;
}

/** accounts.* (ADR 0021): Claude Code accounts, each its own CLAUDE_CONFIG_DIR. */
export function registerAccountHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  router.register('accounts.add', ({ label }) => s.accounts.add(label));
  router.register('accounts.rename', ({ id, label }) => {
    s.accounts.rename(id, label);
    return OK;
  });
  router.register('accounts.remove', ({ id }) => {
    s.accounts.remove(id);
    return OK;
  });
  // Same flow as cli.openSignIn, with the account's CLAUDE_CONFIG_DIR. oIDE never reads what the
  // CLI writes in that folder.
  router.register('accounts.openSignIn', async ({ id, cols, rows }) => {
    const env = s.accounts.signInEnv(id);
    // A sign-in clears an old "not signed in" (Autopilot holds on it, ADR 0039).
    s.accounts.signInStarted(id);
    if (id === DEFAULT_ACCOUNT) s.cli.signInStarted();
    return s.platform.terminals.create({ cwd: ctx.userDataDir, command: signInCommand(await s.cli.ensure(), ctx.platform), cols, rows, env });
  });
  router.register('accounts.usage', () => s.accounts.snapshot());
}
