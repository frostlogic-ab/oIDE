import { resolve } from 'node:path';
import { pathKey } from '@oide/git';
import type { MainContext } from '../context.js';
import { IpcError, type InvokeMeta, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

const OK = { ok: true as const };

/** A path counts as user-picked only when the native dialog returned it in this session. */
export function wasPicked(s: Services, p: string): boolean {
  return s.picked.has(pathKey(resolve(p)));
}

/** extensions.* and custom.* */
export function registerExtensionHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  const x = s.extensions;
  router.register('extensions.installed', () => x.installed());
  router.register('extensions.enabledFor', ({ projectId }) => x.enabledFor(projectId));
  router.register('extensions.index', ({ refresh }) => x.index(refresh));
  router.register('extensions.install', ({ name, version }) => x.install(name, version));
  router.register('extensions.uninstall', async ({ id }) => {
    await x.uninstall(id);
    return OK;
  });
  router.register('extensions.setEnabled', ({ id, projectId, enabled }) => x.setEnabled(id, enabled, projectId));
  // Folder extensions run unreviewed host code: only folders the user picked in the native dialog.
  router.register('extensions.addFromFolder', async ({ path, devMode }) => {
    let dir = path;
    if (dir) {
      if (!wasPicked(s, dir)) throw new IpcError('Pick the extension folder with the folder dialog first.', 'forbidden_path');
    } else {
      dir = (await s.platform.pickFolder('Add an extension from a folder')) ?? undefined;
      if (!dir) return null;
    }
    return x.addFromFolder(dir, devMode);
  });
  router.register('extensions.setToolEnabled', ({ id, tool, server, enabled }) => x.setToolEnabled(id, tool, enabled, server));
  router.register('extensions.addFromGit', ({ url }) => x.addFromGit(url));
  router.register('extensions.runCommand', ({ commandId, args }) => x.runCommand(commandId, args));
  router.register('extensions.updates', () => x.updates());
  router.register('extensions.update', ({ id, consent }) => x.update(id, consent));
  // Extension UI: panels and artifact viewers (sandboxed oide-ext:// iframes), settings fields, deploy targets.
  router.register('extensions.uiUrl', ({ extension, kind, id }) => x.uiUrl(extension, kind, id));
  router.register('extensions.panelMessage', async ({ extension, panelId, data }) => {
    await x.panelMessage(extension, panelId, data);
    return OK;
  });
  router.register('extensions.settings', ({ id }) => x.settingsFor(id));
  router.register('extensions.setSetting', async ({ id, key, value }) => {
    await x.setSetting(id, key, value);
    return OK;
  });
  router.register('extensions.runDeployTarget', ({ extension, targetId, agentId }) => x.runDeployTarget(extension, targetId, agentId));
  // Projects sidebar right-click menu. Telemetry: built in or not, ok or error; never the extension or command id.
  router.register('extensions.runProjectCommand', ({ commandId, projectId }) =>
    x.runProjectCommand(commandId, projectId, (r) => void ctx.telemetry?.service.track('extension_project_command_run', r)),
  );
  router.register('extensions.projectStates', () => x.projectStates());
  router.register('extensions.statuses', () => x.statuses.list());
  router.register('extensions.runStatusAction', ({ extension, projectId, command }) => x.statuses.runAction(extension, projectId, command));

  const c = x.custom;
  /**
   * Before a sign-in, or a token or variable that is entered, for this server (none: a new one) goes to the Vault: it must be
   * unlocked, and only the person puts something in it, on a server with the tab's proof (as `settings.saveCustomModel`).
   */
  const requireForToken = async (meta: InvokeMeta, serverId?: string): Promise<void> => {
    if (!(serverId === undefined ? s.mcpTokens.savesTo() === 'vault' : s.mcpTokens.savesToVaultFor(serverId))) return;
    s.vaultPerson.requireSecure(meta);
    if (s.vault.status().state !== 'unlocked') throw new IpcError('The tokens of MCP servers are kept in the Vault. Unlock the Vault first, then try again.', 'locked');
    await s.vaultPerson.requirePerson(meta, 'approve');
  };
  router.register('custom.tokens', () => ({
    place: s.mcpTokens.savesTo() === 'vault' ? ('vault' as const) : ('keychain' as const),
    inVault: s.store.customServers.list().filter((server) => s.mcpTokens.has(server.id)).map((server) => server.id),
  }));
  router.register('custom.list', () => c.list());
  router.register('custom.probeUrl', ({ url }) => c.probeUrl(url));
  router.register('custom.probeCommand', ({ command, args, env }) => c.probeCommand(command, args, env));
  router.register('custom.scanImports', () => c.scanImports());
  router.register('custom.importSelected', ({ items, savedTo, projects, allProjects }, meta) => c.importSelected(items, { savedTo, projects, allProjects, beforeSecrets: () => requireForToken(meta) }));
  router.register('custom.setHeaderToken', async ({ id, url, header, token }, meta) => {
    await requireForToken(meta, id);
    await c.setHeaderToken(id, header, token, url);
    return OK;
  });
  // Env values go to the keychain store or the Vault; the record keeps only their names. Read per agent launch.
  router.register('custom.save', async ({ server, secrets }, meta) => {
    if (Object.keys(secrets).length) await requireForToken(meta, server.id);
    return c.save(server, secrets);
  });
  router.register('custom.remove', async ({ id }) => {
    await c.remove(id);
    return OK;
  });
  router.register('custom.authorize', async ({ id, url, clientId }, meta) => {
    await requireForToken(meta, id);
    return c.authorize(id, { url, ...(clientId ? { clientId } : {}) });
  });
}
