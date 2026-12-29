import type { InstalledExtension } from '@oide/protocol';
import { navigate, useRouter } from '../stores/router';
import { useAgents, agentsInScope, nextNeedsYou } from '../stores/agents';
import { useScope } from '../stores/scope';
import { openVaultDialog, useVault } from '../stores/vault';
import { afterCommandBarCloses, useUi, toast } from '../stores/ui';
import { pickView } from '../screens/Wall/startView';
import { liveView, useWall } from '../screens/Wall/wallState';
import { invokeOr, ipcErrorMessage, oide } from './bridge';
import { commands, type Command } from './commands';
import { keymap } from './keymap';
import { extensionUiCommands } from '../extensions/commands';
import { copyTranscript, runAgain, useRenameRequest } from '../screens/Focus/actions';
import { useSearch } from '../screens/Files/searchStore';
import { openFileDialog } from '../screens/Files/filesStore';
import { isOnSomewhere } from '../extensions/model';
import { openNewProject } from '../stores/newProject';
import { openNewWindow } from './windows';
import { openSetup } from './setup/open';
import { useSettings } from '../stores/settings';
import { useShortcutsOverlay } from '../stores/shortcutsOverlay';
import { resumeNotifications, snoozeNotifications, snoozedUntilOf } from './snooze';
import { openNewBoard } from '../screens/Artifacts/newArtifactStore';
import { openResearch } from '../screens/Artifacts/Research/researchStore';

/** The agent on screen in Focus (its lead view; a subagent's view has no title to edit). */
function focusedAgentId(): string | undefined {
  const route = useRouter.getState().route;
  return route.screen === 'focus' && !route.params.subagentId && !route.params.commandId ? route.params.agentId : undefined;
}

/** Core commands. Registered once at boot; returns an unregister. */
export function registerCoreCommands(): () => void {
  const core: Command[] = [
    {
      id: 'oide.spawn',
      title: 'Spawn an agent',
      group: 'Agents',
      keywords: ['new', 'start', 'create', 'agent'],
      run: () => navigate('spawn', {}),
    },
    {
      id: 'oide.jumpToSession',
      title: 'Jump to session…',
      group: 'Agents',
      keywords: ['agent', 'focus', 'open', 'switch'],
      run: () => {
        useUi.getState().openCommandBar('sessions');
        return { keepOpen: true };
      },
    },
    {
      id: 'oide.nextNeedsYou',
      title: 'Next agent that needs you',
      group: 'Agents',
      hint: 'N',
      run: () => {
        const { byId, order } = useAgents.getState();
        const list = agentsInScope(byId, order, useScope.getState().scope);
        const route = useRouter.getState().route;
        const current = route.screen === 'focus' ? route.params.agentId : undefined;
        const next = nextNeedsYou(list, current);
        if (next) navigate('focus', { agentId: next.id });
        else toast('No agent needs you right now');
      },
    },
    {
      id: 'oide.agent.rename',
      title: 'Rename agent',
      group: 'Agents',
      keywords: ['title', 'name', 'focus', 'agent'],
      when: () => !!focusedAgentId(),
      // After the command bar has closed and given focus back, so it does not take it from the title field.
      run: () => {
        const id = focusedAgentId();
        if (id) afterCommandBarCloses(() => useRenameRequest.getState().request(id));
      },
    },
    {
      id: 'oide.agent.runAgain',
      title: 'Run agent again',
      group: 'Agents',
      keywords: ['rerun', 'retry', 'restart', 'again', 'goal', 'spawn', 'agent'],
      when: () => !!focusedAgentId(),
      run: () => {
        const id = focusedAgentId();
        if (id) void runAgain(id);
      },
    },
    {
      id: 'oide.agent.copyTranscript',
      title: 'Copy transcript as Markdown',
      group: 'Agents',
      keywords: ['export', 'copy', 'transcript', 'conversation', 'markdown', 'clipboard', 'agent'],
      when: () => !!focusedAgentId(),
      run: () => {
        const id = focusedAgentId();
        if (id) void copyTranscript(id);
      },
    },
    {
      id: 'oide.go.wall',
      title: 'Go to Agents',
      group: 'Go to',
      keywords: ['wall', 'mission control', 'home'],
      run: () => {
        useWall.getState().showLive();
        navigate('wall');
      },
    },
    {
      // Like the pause command, the title says what it does now.
      id: 'oide.wall.switchView',
      get title() {
        return liveView(useWall.getState()) === 'line' ? 'Show agents as tiles' : 'Show agents on the line';
      },
      group: 'Agents',
      keywords: ['line', 'tiles', 'view', 'switch', 'toggle', 'wall', 'river', 'layout'],
      run: () => {
        pickView(liveView(useWall.getState()) === 'line' ? 'active' : 'line');
        navigate('wall');
      },
    },
    {
      id: 'oide.showArchived',
      title: 'Show archived agents',
      group: 'Agents',
      keywords: ['archive', 'archived', 'merged', 'discarded', 'finished', 'history', 'done'],
      run: () => {
        useWall.getState().setView('archived');
        navigate('wall');
      },
    },
    {
      id: 'oide.wall.search',
      title: 'Search agents',
      group: 'Search',
      keywords: ['find', 'filter', 'wall', 'agents', 'title', 'branch', 'project'],
      hint: keymap.label('wall.search'),
      run: () => {
        useWall.getState().showLive();
        useWall.getState().requestSearchFocus();
        navigate('wall');
      },
    },
    {
      id: 'oide.setup',
      title: 'Set up oIDE',
      group: 'Help',
      keywords: ['setup', 'first run', 'wizard', 'welcome', 'get started', 'configure', 'steps'],
      run: () => openSetup('command_bar'),
    },
    {
      id: 'oide.shortcuts',
      title: 'Keyboard shortcuts',
      group: 'Help',
      keywords: ['keys', 'keybindings', 'hotkeys', 'help', 'cheat sheet', 'bindings'],
      hint: keymap.label('shortcuts.show'),
      run: () => useShortcutsOverlay.getState().show('command'),
    },
    {
      // The title follows the state: the command bar lists commands when it opens.
      id: 'oide.notifications.snooze',
      get title() {
        return snoozedUntilOf(useSettings.getState().settings) ? 'Resume notifications' : 'Pause notifications for 1 hour';
      },
      group: 'Agents',
      keywords: ['do not disturb', 'dnd', 'mute', 'silence', 'snooze', 'notifications', 'pause', 'quiet', 'voice', 'orchestrator', 'speech'],
      run: () => (snoozedUntilOf(useSettings.getState().settings) ? void resumeNotifications() : void snoozeNotifications('1h')),
    },
    {
      id: 'oide.newWindow',
      title: 'New window',
      group: 'Window',
      keywords: ['window', 'open', 'another', 'second', 'monitor'],
      hint: keymap.label('app.newWindow'),
      run: () => void openNewWindow('command'),
    },
    {
      id: 'oide.research',
      title: 'Research with an agent…',
      group: 'Artifacts',
      keywords: ['research', 'question', 'study', 'investigate', 'web', 'record'],
      run: () => {
        const scope = useScope.getState().scope;
        afterCommandBarCloses(() => openResearch({ source: 'command_bar', projectId: scope === 'all' ? undefined : scope }));
      },
    },
    {
      id: 'oide.newBoard',
      title: 'New board…',
      group: 'Artifacts',
      keywords: ['board', 'kanban', 'cards', 'tickets', 'backlog', 'create', 'autopilot'],
      run: () => afterCommandBarCloses(() => openNewBoard('command_bar')),
    },
    { id: 'oide.go.artifacts', title: 'Go to Artifacts', group: 'Go to', keywords: ['designs', 'docs', 'whiteboards', 'boards', 'kanban'], run: () => navigate('artifacts', {}) },
    { id: 'oide.go.files', title: 'Go to Files', group: 'Go to', keywords: ['editor', 'tree'], run: () => navigate('files', {}) },
    {
      id: 'oide.files.open',
      title: 'Open file…',
      group: 'Files',
      keywords: ['open', 'file', 'edit', 'outside', 'browse', 'disk'],
      run: () => void openFileDialog(),
    },
    {
      id: 'oide.files.search',
      title: 'Search in files',
      group: 'Search',
      keywords: ['find', 'grep', 'replace', 'content'],
      hint: keymap.label('files.search'),
      run: () => {
        useSearch.getState().show();
        if (useRouter.getState().route.screen !== 'files') navigate('files', {});
      },
    },
    { id: 'oide.go.sourceControl', title: 'Go to Source control', group: 'Go to', keywords: ['git', 'worktrees', 'commit'], run: () => navigate('source-control') },
    { id: 'oide.go.vault', title: 'Go to the Vault', group: 'Go to', keywords: ['credentials', 'secrets', 'tokens', 'passwords', 'ssh', 'keys'], run: () => navigate('vault', {}) },
    {
      id: 'oide.vault.unlock',
      title: 'Unlock the Vault…',
      group: 'Vault',
      keywords: ['passphrase', 'open', 'credentials', 'secrets'],
      when: () => useVault.getState().status?.state === 'locked',
      run: () => afterCommandBarCloses(() => openVaultDialog('unlock')),
    },
    { id: 'oide.go.autopilot', title: 'Go to Autopilot', group: 'Go to', keywords: ['line', 'stages', 'gate', 'pipeline', 'workflow'], run: () => navigate('autopilot', {}) },
    { id: 'oide.go.marketplace', title: 'Go to Marketplace', group: 'Go to', keywords: ['extensions', 'tools', 'mcp'], run: () => navigate('marketplace', {}) },
    { id: 'oide.go.usage', title: 'Go to Usage', group: 'Go to', keywords: ['tokens', 'stats', 'sessions', 'statistics'], run: () => navigate('usage', {}) },
    { id: 'oide.go.settings', title: 'Go to Settings', group: 'Go to', keywords: ['preferences', 'options', 'models'], run: () => navigate('settings', {}) },
    {
      id: 'oide.scope.all',
      title: 'Show all projects',
      group: 'Project scope',
      keywords: ['scope', 'filter'],
      run: () => void useScope.getState().setScope('all'),
    },
    {
      id: 'oide.openProject',
      title: 'Open project folder…',
      group: 'Projects',
      keywords: ['folder', 'repo', 'add', 'new', 'init', 'git'],
      run: () => openNewProject('open'),
    },
    {
      id: 'oide.cloneProject',
      title: 'Clone repository…',
      group: 'Projects',
      keywords: ['git', 'clone', 'url', 'github', 'new', 'project', 'remote'],
      run: () => openNewProject('clone'),
    },
    {
      id: 'oide.newRepository',
      title: 'New repository…',
      group: 'Projects',
      keywords: ['git', 'init', 'create', 'new', 'project'],
      run: () => openNewProject('create'),
    },
  ];
  for (const c of core) c.source = 'core';
  return commands.register(core);
}

/**
 * Commands contributed by installed extensions run in the extension host. In Focus they get the
 * agent as their argument (`{ agentId }`), so "Open browser preview" opens in that agent's inspector.
 * Panels and themes add their own entries (extensions/commands.ts). A command that is on a project's menu for some states only
 * (`contributes.menus[].when`) needs that project, so it is not here.
 */
export function registerExtensionCommands(installed: InstalledExtension[]): void {
  commands.clearSource('extension');
  const list: Command[] = [];
  for (const ext of installed) {
    if (!isOnSomewhere(ext)) continue;
    const { commands: contributed, menus } = ext.manifest.oide.contributes;
    for (const c of contributed) {
      if (menus.some((m) => m.command === c.id && m.when)) continue;
      if (c.keybinding) keymap.define(`ext:${c.id}`, [c.keybinding]);
      list.push({
        id: c.id,
        title: c.title,
        group: ext.displayName,
        source: 'extension',
        run: async () => {
          const route = useRouter.getState().route;
          const args = route.screen === 'focus' ? [{ agentId: route.params.agentId }] : [];
          try {
            await oide.invoke('extensions.runCommand', { commandId: c.id, args });
          } catch (err) {
            toast(ipcErrorMessage(err), 'error');
          }
        },
      });
    }
  }
  list.push(...extensionUiCommands(installed));
  for (const c of list) c.source = 'extension';
  if (list.length) commands.register(list);
}

export function connectCommands(): () => void {
  void invokeOr('extensions.installed', undefined, []).then(registerExtensionCommands, () => {});
  const offs = [
    oide.on('extensions.changed', registerExtensionCommands),
    oide.on('command.invoke', ({ commandId }) => {
      if (commands.get(commandId)) void commands.run(commandId);
    }),
  ];
  return () => offs.forEach((o) => o());
}
