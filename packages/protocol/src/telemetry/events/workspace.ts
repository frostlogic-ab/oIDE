import { z } from 'zod';
import { TIP_IDS, TipId } from '../../settings.js';
import { CountBucket } from '../buckets.js';
import { BUILTIN_COMMAND_IDS, CONTEXT_MENU_SURFACES } from '../values.js';
import { def } from '../define.js';

/** The workspace: projects, the Wall, Focus, notifications, shortcuts, tips and the command palette. */
export const WORKSPACE_EVENTS = {
  project_added: def({
    from: 'main',
    question:
      'How do people start projects (open a repo, initialise git in a folder, clone from a URL or their GitHub list, create a new repository)?',
    props: z.object({
      method: z.enum(['open', 'init', 'clone', 'create']),
      /** Clones only: typed or pasted URL, or picked from the GitHub list. */
      source: z.enum(['url', 'github']).optional(),
    }),
  }),
  project_removed: def({
    from: 'main',
    question:
      'Do people remove projects from oIDE only, or remove and delete the folder too (Projects sidebar › right click), and does moving the folder to the trash go through?',
    props: z.object({ delete_files: z.boolean(), deleted: z.boolean() }),
  }),
  project_add_failed: def({
    from: 'main',
    question: 'Why do new projects fail (not a repo, git not installed, sign-in, not found, network, folder exists, no git identity), so the dialog can explain it?',
    props: z.object({
      method: z.enum(['open', 'init', 'clone', 'create']),
      reason: z.enum(['not_a_repo', 'git_missing', 'auth', 'not_found', 'network', 'exists', 'no_identity', 'forbidden_path', 'other']),
    }),
  }),
  wall_promo_clicked: def({
    from: 'renderer',
    question: "Do people act on the Wall's rotating promo card (oIDE's own: Marketplace, Product Hunt, Discord), and on which one?",
    props: z.object({ promo: z.enum(['marketplace', 'product_hunt', 'discord']) }),
  }),
  focus_transcript_copied: def({
    from: 'renderer',
    question: 'Do people copy an agent transcript out as Markdown, and how long are those transcripts?',
    props: z.object({ events: CountBucket, archived: z.boolean() }),
  }),
  focus_transcript_find: def({
    from: 'renderer',
    question: 'Is Find in transcript used in Focus, and does it find anything?',
    props: z.object({ results: CountBucket }),
  }),
  focus_ask_answered: def({
    from: 'renderer',
    question: 'Do people answer every agent that asks the same from Focus, resume after an error and merge from the card above the message field, and how many agents does one Allow for all cover?',
    props: z.object({ ask: z.enum(['allow-all', 'resume', 'merge']), agents: CountBucket }),
  }),
  focus_next_needs_you: def({
    from: 'renderer',
    question: 'Do people go from one agent that needs them to the next inside Focus, with the button or the key, and is the next one the same kind of need?',
    props: z.object({ via: z.enum(['button', 'key']), same_kind: z.boolean() }),
  }),
  focus_worktree_action: def({
    from: 'renderer',
    question: "Which of the Focus header's worktree actions are used (copy branch, copy path, reveal folder, open in Files)?",
    props: z.object({ action: z.enum(['copy-branch', 'copy-path', 'reveal', 'open-files']) }),
  }),
  wall_search_used: def({
    from: 'renderer',
    question: 'Do people search the Wall to find an agent, and how many tiles match?',
    props: z.object({ results: CountBucket, agents: CountBucket }),
  }),
  wall_view_changed: def({
    from: 'renderer',
    question: 'Which view of the Agents screen do people pick (the Line, the tiles or Archived), and do they stay on the Line or go back to the tiles?',
    props: z.object({ view: z.enum(['line', 'tiles', 'archived']) }),
  }),
  wall_line_chip_pinned: def({
    from: 'renderer',
    question: 'Do people pin a status chip on the river of the Line to see which agents it counts, and which status do they look for?',
    props: z.object({ chip: z.enum(['running', 'failing', 'failed', 'vault', 'permission', 'question', 'stopped', 'limit', 'ended', 'unchecked', 'checks', 'review', 'ci', 'conflicts', 'fixing', 'person', 'unverified']) }),
  }),
  wall_line_answered: def({
    from: 'renderer',
    question: 'Do people answer several agents at once with the cards under the Line, for which kind of wait (finished work they merge there or open in Review included), how many agents does one click cover, and do they use Deny there as well as Allow?',
    props: z.object({
      /** `vault`: Unlock on the card of the locked Vault. `vault-request`: Answer on the card of an entry. */
      card: z.enum(['permission', 'question', 'stopped', 'limit', 'merge', 'review', 'vault', 'vault-request']),
      agents: CountBucket,
      /** Only for `permission`. */
      answer: z.enum(['allow', 'deny']).optional(),
    }),
  }),
  wall_line_rest_shown: def({
    from: 'renderer',
    question: 'Do more answers wait than the cards under the Line show, or agents that no card can answer, and do people then go and look at them?',
    props: z.object({ what: z.enum(['cards', 'rows']), count: CountBucket }),
  }),
  wall_limit_opened: def({
    from: 'renderer',
    question: 'When agents wait in the queue, do people go to the limit on how many run at once, and from the Line or from a tile?',
    props: z.object({ from: z.enum(['line', 'tiles']) }),
  }),
  notifications_snoozed: def({
    from: 'renderer',
    question: 'Do people use Do not disturb for agent notifications, and for how long?',
    props: z.object({ duration: z.enum(['1h', '4h', 'tomorrow', 'off']) }),
  }),
  shortcuts_overlay_opened: def({
    from: 'renderer',
    question: 'Do people open the keyboard shortcuts overlay, and with the ? key or the command bar?',
    props: z.object({ via: z.enum(['key', 'command']) }),
  }),
  context_menu_opened: def({
    from: 'renderer',
    question: 'Do people use right-click menus, on which surfaces, and do they open them with the pointer, a long press or the keyboard (Menu key, Shift+F10)?',
    props: z.object({ surface: z.enum(CONTEXT_MENU_SURFACES), via: z.enum(['pointer', 'touch', 'key']) }),
  }),
  terminal_bar_used: def({
    from: 'renderer',
    question: 'By touch, which keys and buttons of the terminal key bar do people use, and how often must a box stand in for the clipboard (a page without HTTPS)?',
    props: z.object({
      /** The button, never what was typed, copied or pasted. `open_link`: a tap on a link in the terminal. */
      action: z.enum(['esc', 'tab', 'ctrl', 'up', 'down', 'left', 'right', 'enter', 'interrupt', 'copy', 'paste', 'copy_link', 'open_link']),
      /** Copy and paste: the browser gave direct access to the clipboard. */
      direct: z.boolean().optional(),
    }),
  }),
  spawn_dock_used: def({
    from: 'renderer',
    question: 'Do people minimize the Spawn dialog to the status bar dock while writing a goal, and do they come back to the draft or discard it?',
    props: z.object({ action: z.enum(['minimize', 'restore', 'discard']) }),
  }),
  tip_closed: def({
    from: 'renderer',
    question:
      'Do the one-time teaching tips work: do people read and close them, act on what they point at, or does the thing go away first?',
    props: z.object({ tip: TipId, how: z.enum(['dismissed', 'acted', 'gone']) }),
  }),
  tips_reset: def({
    from: 'renderer',
    question: 'Do people ask to see the one-time teaching tips again (Settings › Appearance › Show tips again), and after seeing how many?',
    props: z.object({ seen: z.number().int().min(0).max(TIP_IDS.length) }),
  }),
  command_palette_used: def({
    from: 'renderer',
    question: 'Which built-in command bar commands are used?',
    props: z.object({ command: z.enum(BUILTIN_COMMAND_IDS) }),
  }),
} as const;
