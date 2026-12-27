import { BuiltinExtensionId, countBucket, MarketplaceExtensionId, settingKeysOf, type EventPayload, type InstalledExtension } from '@oide/protocol';
import type { ObserverSection } from './state.js';

/** Settings and extensions: allow-listed setting keys, the account pool, official extension ids. Never values. */

export const settings: ObserverSection = {
  name: 'settings',
  commands: {
    'settings.update': (ctx, { input, output }) => {
      const { lastSetting } = ctx.state;
      for (const key of settingKeysOf((input as { patch?: unknown }).patch)) {
        const last = lastSetting.get(key) ?? -Infinity;
        if (ctx.now() - last < (ctx.options.settingGapMs ?? 10_000)) continue;
        lastSetting.set(key, ctx.now());
        ctx.emit('setting_changed', { key });
      }
      // The account pool or its strategy saved (autopilot.md › Account pool): the strategy and how many members, never which.
      const ap = ((input as { patch?: { agents?: { autopilot?: { pool?: unknown; pick?: unknown } } } }).patch?.agents?.autopilot ?? {}) as { pool?: unknown; pick?: unknown };
      const saved = (output as { agents?: { autopilot?: { pool?: unknown[]; pick?: string } } } | undefined)?.agents?.autopilot;
      if ((ap.pool !== undefined || ap.pick !== undefined) && (saved?.pick === 'spawn_default' || saved?.pick === 'round_robin' || saved?.pick === 'least_usage')) {
        ctx.emit('pool_saved', { pick: saved.pick, size: countBucket(Array.isArray(saved.pool) ? saved.pool.length : 0) });
      }
    },
    // The setup command: set or cleared, never the command.
    'settings.saveProjectSetup': (ctx, { input }) => {
      ctx.emit('project_setup_saved', { action: (input as { setup: string | null }).setup === null ? 'cleared' : 'set' });
    },
    'extensions.install': (ctx, { output }) => {
      // Official marketplace ids only: never a folder, git or custom-index extension's name.
      const ext = output as InstalledExtension;
      if (
        (ext.source === 'marketplace' || ext.source === 'builtin') &&
        ctx.options.officialIndex() &&
        MarketplaceExtensionId.safeParse(ext.name).success
      ) {
        ctx.emit('extension_installed', { extension: ext.name, source: ext.source });
      }
    },
    'extensions.setEnabled': (ctx, { input, output }) => {
      // Built-ins only (they ship with oIDE, so their names are known): never a marketplace, folder or git extension's.
      const ext = output as InstalledExtension;
      const { enabled, projectId } = input as { enabled: boolean; projectId?: string };
      if (ext.source === 'builtin' && MarketplaceExtensionId.safeParse(ext.name).success) {
        ctx.emit('builtin_extension_toggled', { extension: ext.name, enabled, scope: projectId ? 'project' : 'global' });
      }
    },
  },
  emitted: {
    'extensions.hostState': (ctx, payload) => {
      // The extension's name is never sent (it may be a local or custom one).
      if ((payload as { state?: string }).state === 'failed')
        ctx.error(
          { name: 'ExtensionHostFailed', message: 'extension host failed', stack: '' },
          { source: 'extension-host', process: 'extension-host', handled: true },
        );
    },
    'extensions.statusChanged': (ctx, payload) => {
      const { extension, projectId, builtin, status } = payload as EventPayload<'extensions.statusChanged'>;
      const id = BuiltinExtensionId.safeParse(extension);
      if (!builtin || !id.success) return;
      const key = `${id.data} ${projectId ?? ''}`;
      const last = ctx.state.extensionStatus.get(key);
      if (!status) ctx.state.extensionStatus.delete(key);
      // Routine work that starts again after it succeeded (a sync every few minutes) is no news; how it ends may be.
      else if (status.state === 'working' && last === 'ok') return;
      else if (status.state !== last) {
        ctx.state.extensionStatus.set(key, status.state);
        ctx.emit('builtin_extension_status', { extension: id.data, state: status.state, scope: projectId ? 'project' : 'global' });
      }
    },
  },
};
