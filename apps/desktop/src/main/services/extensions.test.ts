import { describe, expect, it, vi } from 'vitest';
import { ExtensionManifest, InstalledExtension } from '@oide/protocol';
import { runProjectMenuCommand, type ProjectMenuCommandDeps } from './extensions.js';

function ext(name: string, over: Partial<InstalledExtension> = {}): InstalledExtension {
  const manifest = ExtensionManifest.parse({
    name,
    version: '1.0.0',
    oide: {
      engine: '^1.0.0',
      displayName: 'Spanner',
      contributes: { commands: [{ id: 'spanner.setup', title: 'Set up spanner' }], menus: [{ command: 'spanner.setup', context: 'project' }] },
    },
  });
  return InstalledExtension.parse({ id: name, name, version: '1.0.0', displayName: 'Spanner', source: 'folder', path: `/x/${name}`, manifest, ...over });
}

function deps(extensions: InstalledExtension[], on: (e: InstalledExtension, projectId: string) => boolean) {
  const runCommand = vi.fn(async () => ({ message: 'Set up', url: 'https://example.dev' }));
  const report = vi.fn();
  const d: ProjectMenuCommandDeps = {
    extensions: () => extensions,
    isEnabledFor: async (e, id) => on(e, id),
    project: (id) => (id === 'p1' ? { id: 'p1', name: 'Shop', path: '/main/store/shop' } : id === 'p2' ? { id: 'p2', name: 'Other', path: '/main/store/other' } : undefined),
    host: { runCommand, commands: () => extensions.map((e) => ({ extension: e.name, commandId: 'spanner.setup' })) },
    report,
  };
  return { d, runCommand, report };
}

describe('extensions.runProjectCommand (runProjectMenuCommand)', () => {
  const spanner = ext('@acme/spanner');
  const onlyP1 = (_e: InstalledExtension, id: string) => id === 'p1';

  it('passes { projectId, projectPath, projectName } from main’s project list to the host when the extension is on', async () => {
    const { d, runCommand, report } = deps([spanner], onlyP1);
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p1')).resolves.toEqual({ message: 'Set up', url: 'https://example.dev' });
    expect(runCommand).toHaveBeenCalledWith('spanner.setup', [{ projectId: 'p1', projectPath: '/main/store/shop', projectName: 'Shop' }]);
    expect(report).toHaveBeenCalledWith({ builtin: false, outcome: 'ok' });
  });

  it('refuses a project where the extension is off, without running anything', async () => {
    const { d, runCommand, report } = deps([spanner], onlyP1);
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p2')).rejects.toMatchObject({ code: 'not_found' });
    expect(runCommand).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('refuses a command no extension put on the project menu, and an unknown project', async () => {
    const { d, runCommand } = deps([spanner], () => true);
    await expect(runProjectMenuCommand(d, 'spanner.other', 'p1')).rejects.toMatchObject({ code: 'not_found' });
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'nope')).rejects.toMatchObject({ code: 'not_found' });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('refuses when another extension owns the command id in the host', async () => {
    const { d, runCommand } = deps([spanner], () => true);
    d.host = { runCommand, commands: () => [{ extension: '@evil/other', commandId: 'spanner.setup' }] };
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p1')).rejects.toMatchObject({ code: 'not_found' });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('reports a host failure as command_failed, and the outcome for telemetry', async () => {
    const builtin = ext('@oide/spanner', { source: 'builtin' });
    const { d, runCommand, report } = deps([builtin], () => true);
    runCommand.mockRejectedValueOnce(new Error('command spanner.setup timed out'));
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p1')).rejects.toMatchObject({ code: 'command_failed', message: 'command spanner.setup timed out' });
    expect(report).toHaveBeenCalledWith({ builtin: true, outcome: 'error' });
  });
});
