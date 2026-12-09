import { z } from 'zod';

/**
 * Built-in keyboard shortcuts: action id → combos (`Mod` = Cmd on macOS, Ctrl elsewhere). The
 * renderer keymap starts from these (users rebind them in Settings › Keys, saved as
 * `settings.keybindings`); main reads them too, so the macOS menu bar shows the same keys.
 */
export const DEFAULT_KEYBINDINGS: Readonly<Record<string, readonly string[]>> = {
  'agent.next': ['J'],
  'agent.prev': ['K'],
  'agent.nextNeedsYou': ['N'],
  'permission.allow': ['Y'],
  'permission.deny': ['D'],
  'view.back': ['Escape'],
  'commandBar.open': ['Mod+K'],
  'composer.send': ['Mod+Enter'],
  'agent.cycleMode': ['Shift+Tab'],
  'nav.back': ['Alt+ArrowLeft'],
  'nav.forward': ['Alt+ArrowRight'],
  'app.newWindow': ['Mod+Shift+N'],
  'files.search': ['Mod+Shift+F'],
  // As in VS Code: Ctrl+` on every platform (Cmd+` cycles windows on macOS).
  'files.terminal': ['Ctrl+`'],
  'files.togglePreview': ['Mod+Shift+V'],
  // Review screen; also defined where the screen is, so they are listed before it has been opened.
  'review.nextFile': ['J'],
  'review.prevFile': ['K'],
  'review.nextHunk': [']'],
  'review.prevHunk': ['['],
  // Focus only; left to text fields, Monaco and terminals (they have their own find).
  'focus.find': ['Mod+F'],
  // Artifacts › open view: the Agent panel's History (the artifact's conversations).
  'artifacts.agentHistory': ['Mod+Shift+H'],
  // The Agent panel's conversation switcher (an artifact has several live conversations at once).
  'artifacts.agentPrevConversation': ['Mod+Alt+ArrowLeft'],
  'artifacts.agentNextConversation': ['Mod+Alt+ArrowRight'],
  // A design's Preview toolbar: the Select and Comment tools (Esc leaves either).
  'artifacts.selectTool': ['V'],
  'artifacts.commentTool': ['C'],
  // A design's Preview: show or hide the Layers panel (as in Figma).
  'artifacts.layers': ['Alt+1'],
  // A design's Preview: the Insert tools (as in Figma: F a frame, T a text).
  'artifacts.insertFrame': ['F'],
  'artifacts.insertText': ['T'],
  // A design's Preview and Compare › Visual: the Size (0 Fit, 1 Desktop, 2 Tablet, 3 Mobile, 4 Custom) and Landscape.
  'artifacts.sizeFit': ['0'],
  'artifacts.sizeDesktop': ['1'],
  'artifacts.sizeTablet': ['2'],
  'artifacts.sizeMobile': ['3'],
  'artifacts.sizeCustom': ['4'],
  'artifacts.sizeLandscape': ['Shift+R'],
  // An artifact's History and Compare: step to the older / newer version (Compare moves both sides),
  // swap Compare's From and To, and hold to show only the From version in a stacked Visual compare.
  'artifacts.olderVersion': [','],
  'artifacts.newerVersion': ['.'],
  'artifacts.compareSwap': ['X'],
  'artifacts.compareFlip': ['H'],
  // Wall: focus the search box. App-wide: show the shortcuts overlay (`?` needs Shift on a US keyboard; the keymap ignores Shift for symbol keys).
  'wall.search': ['/'],
  // An open board: focus Search cards (the Wall's "/" is the same key on another screen).
  'board.search': ['/'],
  'shortcuts.show': ['?'],
};

/**
 * Items of the native macOS menu bar that run something in the window (docs/wiki/pages/app-menu.md).
 * Main sends `menu.run` with one of these to the window the user used last; the renderer maps it
 * to a command or a keymap action (renderer `lib/appMenu.ts`). Also the `item` of the
 * `app_menu_used` telemetry event, together with the items main handles itself.
 */
export const APP_MENU_WINDOW_ITEMS = [
  'settings',
  'checkForUpdates',
  'newAgent',
  'openProject',
  'cloneProject',
  'newRepository',
  'findInFiles',
  'commandBar',
  'goAgents',
  'goArtifacts',
  'goFiles',
  'goSourceControl',
  'goMarketplace',
  'goUsage',
  'back',
  'forward',
  'toggleTerminal',
  'jumpToSession',
  'nextAgent',
  'prevAgent',
  'nextNeedsYou',
  'showArchived',
  'keyboardShortcuts',
] as const;
export const AppMenuWindowItem = z.enum(APP_MENU_WINDOW_ITEMS);
export type AppMenuWindowItem = z.infer<typeof AppMenuWindowItem>;

/** Items main runs itself (no window involved). */
export const APP_MENU_MAIN_ITEMS = ['newWindow', 'documentation', 'reportIssue', 'logsFolder'] as const;

export const APP_MENU_ITEMS = [...APP_MENU_WINDOW_ITEMS, ...APP_MENU_MAIN_ITEMS] as const;
export const AppMenuItem = z.enum(APP_MENU_ITEMS);
export type AppMenuItem = z.infer<typeof AppMenuItem>;
