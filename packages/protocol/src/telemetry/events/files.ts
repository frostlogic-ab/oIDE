import { z } from 'zod';
import { ScriptRunner } from '../../scripts.js';
import { CountBucket } from '../buckets.js';
import { SmallCount, def } from '../define.js';

/** Files: search, viewers and editors, managed files, scripts and language servers. */
export const FILE_EVENTS = {
  file_search_used: def({
    from: 'main',
    question:
      'Is Files search used (quick open by name, content search, replace), and does it find anything?',
    props: z.object({
      kind: z.enum(['name', 'content', 'replace']),
      results: CountBucket,
      queries: SmallCount,
      regex: z.boolean().optional(),
      engine: z.enum(['git-grep', 'scan', 'mixed']).optional(),
    }),
  }),
  files_markdown_view: def({
    from: 'renderer',
    question: 'Do people read Markdown files in the Files preview or switch to editing them beside it, and with the button or the shortcut?',
    props: z.object({
      view: z.enum(['preview', 'edit']),
      via: z.enum(['button', 'shortcut']),
      /** Which kind of previewed file (absent before SVG previews existed: Markdown). */
      file: z.enum(['markdown', 'svg']).optional(),
    }),
  }),
  files_image_opened: def({
    from: 'renderer',
    question: 'Do people open images in the Files viewer, and which formats?',
    props: z.object({ format: z.enum(['png', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg']) }),
  }),
  files_image_edited: def({
    from: 'renderer',
    question: 'Are the Files image tools used (crop, resize, convert, optimize for web), to which format, and do people save a copy or replace the original?',
    props: z.object({
      source: z.enum(['raster', 'svg']),
      format: z.enum(['png', 'jpeg', 'webp', 'ico']),
      cropped: z.boolean(),
      resized: z.boolean(),
      converted: z.boolean(),
      optimized: z.boolean(),
      target: z.enum(['copy', 'replace']),
    }),
  }),
  files_diff_view: def({
    from: 'renderer',
    question: 'When a changed file opens on its changes in Files, do people read them unified, side by side, or switch to the plain editor?',
    props: z.object({ view: z.enum(['off', 'unified', 'split']) }),
  }),
  files_opened_from_outside: def({
    from: 'main',
    question: 'Do people open files in oIDE from the file manager or Files › Open file…, which kinds, and are they inside a project or loose files?',
    props: z.object({ source: z.enum(['shell', 'dialog']), kind: z.enum(['javascript', 'typescript', 'html', 'css', 'markdown', 'other']), in_project: z.boolean() }),
  }),
  files_dependency_upgrade: def({
    from: 'renderer',
    question: 'Do people use the newer-version hints in package.json to start an upgrade agent, and for which size of upgrade?',
    props: z.object({
      /** How far the latest version is ahead of the one package.json asks for. */
      bump: z.enum(['major', 'minor', 'patch', 'prerelease']),
      via: z.enum(['click', 'menu']),
    }),
  }),
  files_problem_fix: def({
    from: 'renderer',
    question: 'Do people hand language-server problems to an agent ("Fix with an agent"), from where, one problem or a whole file, and how severe are they?',
    props: z.object({
      /** row: a Problems row; all: the Problems header; editor / editor_all: the editor's quick fix (the problems under the cursor, or the whole file). */
      via: z.enum(['row', 'all', 'editor', 'editor_all']),
      /** The most severe problem handed over. */
      severity: z.enum(['error', 'warning', 'info', 'hint']),
      problems: CountBucket,
    }),
  }),
  file_managed: def({
    from: 'main',
    question: 'Do people manage files from the Files tree (new, rename, copy, move, delete), and which actions?',
    props: z.object({
      action: z.enum(['create_file', 'create_folder', 'rename', 'copy', 'move', 'delete']),
      /** The copy or move went to another checkout (main ↔ an agent worktree). */
      crossCheckout: z.boolean().optional(),
    }),
  }),
  script_run: def({
    from: 'main',
    question: 'Do people run project scripts from Files › Run, and for which kinds of project (npm, pnpm, make, cargo…)?',
    props: z.object({
      /** The tool that runs it, from a fixed list (never the script name or its command). */
      runner: ScriptRunner,
    }),
  }),
  language_server_started: def({
    from: 'main',
    question: 'Do the Files editor language servers start for people, for which languages, and how often is the server simply not installed?',
    props: z.object({
      /** The built-in Languages extension's language, from a fixed list; any other extension's is `other`. */
      language: z.enum(['typescript', 'python', 'rust', 'go', 'c_cpp', 'css', 'html', 'json', 'yaml', 'shell', 'other']),
      outcome: z.enum(['running', 'not_installed', 'failed']),
    }),
  }),
  language_server_install: def({
    from: 'renderer',
    question: "When a language server is not installed, do people let oIDE install it (from the prompt or the server menu), or say Don't ask again?",
    props: z.object({ choice: z.enum(['install', 'declined']), via: z.enum(['prompt', 'menu']) }),
  }),
} as const;
