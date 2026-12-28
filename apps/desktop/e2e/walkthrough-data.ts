import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import type { BoardOp } from '@oide/protocol';
import { gitIn, invoker, type Invoke } from './autopilot-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * A profile as somebody has who works in oIDE every day, for e2e/phone-walkthrough.spec.ts: five projects with long names,
 * an agent in every state, a board with 40 cards, artifacts of each kind in folders. The web server is the built one, the
 * CLI tools/fake-claude (its `script` scenario says and asks what `SCRIPT` has), `gh` a stand-in.
 */

export const SHOP = 'storefront-checkout-and-payments-service';
export const BILLING = 'billing-and-invoices-for-every-region';
export const DOCS = 'docs-site-with-a-name-that-is-longer-than-the-screen';
export const WAREHOUSE = 'warehouse';
/** Not opened: the task "open a project" opens it. */
export const MOBILE = 'mobile-app-for-couriers';

export const BOARD = 'Everything the storefront needs before the spring launch';
export const DOC = 'Release notes for the spring launch of the storefront';
export const DESIGN = 'Pricing page';
export const WHITEBOARD = 'How a payment travels';
export const RESEARCH = 'Which payment methods people expect';
export const READY_CARD = 'Export the usage table as a file people can open in a spreadsheet';

export const COMMAND = Array.from({ length: 30 }, (_, i) => `pnpm --filter @storefront/checkout exec vitest run src/step-${i + 1}.test.ts`).join(' &&\n');
export const QUESTION = 'Which payment methods should the first version of the checkout have?';
const OPTIONS = [
  { label: 'Cards only', description: 'The smallest change, with the provider we already use' },
  { label: 'Cards and invoices', description: 'Invoices need a credit check, which adds a step to the checkout' },
  { label: 'Everything', description: 'Cards, invoices, wallets and direct debit' },
];
const FILE = 'packages/checkout-and-payments/src/providers/very-long-folder-name/a-file-with-a-long-name.test.ts';
const WIDE = [
  'The **checkout** now reads the new header. Three things are worth a look:',
  '',
  '- the retry waits longer after each failure',
  `- \`${FILE}\` has the new cases`,
  '- the old header still works',
  '',
  '| File | What changed | Tests | Owner |',
  '| --- | --- | --- | --- |',
  `| \`${FILE}\` | Reads the new header and keeps the old one | Passed | Payments team |`,
  '| README.md | A line on the header | None | Docs |',
  '',
  '```ts',
  `import { readHeader, writeHeader, type HeaderOptions } from '../../../${FILE}';`,
  '```',
].join('\n');
const PLAN = ['# Plan', '', 'Add the parser first.', '', ...Array.from({ length: 14 }, (_, i) => `${i + 1}. Step ${i + 1}: move one more reader to the new header and run its tests`), '', 'Ship it behind a setting.'].join('\n');

const ask = (question: string) => ({ tool: 'AskUserQuestion', input: { questions: [{ question, header: 'Payments', multiSelect: false, options: OPTIONS }] } });
const SCRIPT = {
  turns: [
    { has: 'run the long one', calls: [{ tool: 'Bash', input: { command: COMMAND, description: 'Run the tests of every step' } }], say: 'All of them pass.' },
    { has: 'run the short one', calls: [{ tool: 'Bash', input: { command: 'rm -rf drafts', description: 'Delete the drafts' } }], say: 'The drafts are gone.' },
    { has: 'ask me', calls: [ask(QUESTION)], say: 'Then I start with those.' },
    { has: 'make it wide', say: WIDE },
    { has: 'plan it', calls: [{ tool: 'ExitPlanMode', input: { plan: PLAN } }], say: 'Thanks for the comments.' },
    // The task "start an agent": it asks for a permission, then a question.
    { has: 'Remember the cards people saved', calls: [{ tool: 'Bash', input: { command: 'npx prettier --check src', description: 'Check the format' } }, ask('Where should people find their saved cards?')], say: 'I put them under the total.' },
    { has: 'finish it', say: 'Done.' },
  ],
  otherwise: 'Noted. Shall I look at the pages in the archive too?',
};

const DOC_TEXT = `# Release notes

What changed in this release, for the people who use it.

## Checkout

| Setting | Default | What it does when it is on | Since version | Who can change it |
| --- | --- | --- | --- | --- |
| \`checkout.maxRetries\` | 3 | Limits how often a payment is tried again | 1.0.0 | Administrators |
| \`checkout.keepCards\` | off | Keeps the cards a person saved | 1.9.0 | Administrators |

- [x] Cards
- [ ] Invoices

## Code

\`\`\`ts
export const aLongLineOfCodeThatDoesNotFitOnAPhone = (settings: Settings) => settings.checkout.maxRetries ?? DEFAULT_MAX_RETRIES;
\`\`\`

## What comes next

${'Invoices follow in the next release, with a credit check before the last step. '.repeat(20)}
`;
const html = (title: string, colour: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px sans-serif;background:${colour};color:#fff}main{padding:24px}section{padding:16px;margin:16px 0;background:#0003;border-radius:12px}button{padding:12px 20px}</style></head><body><main><h1>${title}</h1><p>Three plans for every team.</p>${['Starter', 'Team', 'Company'].map((p) => `<section><h2>${p}</h2><p>For ${p.toLowerCase()} use, billed every month.</p><button>Choose ${p}</button></section>`).join('')}</main></body></html>`;

const CARD_BODY = `## Why

People copy the numbers of the usage screen by hand.

## What to build

- A button beside the range that saves the table as a file.
- The file has the same columns, in the same order.

## Acceptance criteria

- [ ] The file opens in a spreadsheet.
- [ ] Every row of the table is in it.`;

export type WalkAgent = { id: string; title: string; status: string; projectId: string; worktreePath?: string; pendingPermission?: { requestId: string } };

export interface Walk extends LaunchedWebApp {
  invoke: Invoke;
  root: string;
  projects: Record<string, { id: string; name: string }>;
  artifacts: Record<string, string>;
  /** Runs a command that may ask the person in a dialog of the page first, and says yes. */
  confirmed(command: string, input: unknown): Promise<unknown>;
  spawn(project: string, title: string, goal: string, until: string | null, over?: Record<string, unknown>): Promise<string>;
  agents(): Promise<WalkAgent[]>;
}

function repo(root: string, name: string, files: Record<string, string> = {}): string {
  const dir = join(root, name);
  const origin = join(root, 'remotes', `${name}.git`);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const git = gitIn(dir);
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  const all: Record<string, string> = {
    'README.md': `# ${name}\n\nThe service that takes the money.\n`,
    '.oide/permissions.json': JSON.stringify({ version: 1, allow: ['Bash(npm test)', 'Bash(git add:*)'] }),
    'src/checkout/cart.ts': "export const total = (prices: number[]) => prices.reduce((sum, price) => sum + price, 0); // the sum of every price in the cart, before discounts\nexport const country = 'SE';\n",
    'src/checkout/vat.ts': 'export const vat = 0.25;\n',
    'src/pages/index.ts': "export { total } from '../checkout/cart.js';\n",
    'broken.json': '{ "a": 1,, }\n',
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('remote', 'add', 'origin', origin);
  return dir;
}

/** `gh`: signed in, a list of repositories to clone, and `pr create` that answers with an address. */
function fakeGh(root: string): string {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const repos = Array.from({ length: 12 }, (_, i) => ({
    nameWithOwner: `octo/${i ? `service-${i}` : 'a-repository-with-quite-a-long-name-of-its-own'}`,
    description: i ? `Service number ${i}` : 'Its description is long too, and says what the repository is for in one sentence',
    isPrivate: i % 3 === 0,
    url: `https://github.example.invalid/octo/${i}`,
    sshUrl: `git@github.example.invalid:octo/${i}.git`,
  }));
  writeFileSync(join(root, 'repos.json'), JSON.stringify(repos));
  const gh = join(bin, 'gh');
  writeFileSync(
    gh,
    `#!/usr/bin/env node
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const [a, b] = process.argv.slice(2);
const made = ${JSON.stringify(join(root, 'pr'))};
const url = 'https://github.example.invalid/acme/app/pull/7';
if (a === '--version') console.log('gh version 2.60.0 (fake)');
else if (a === 'auth') process.exit(0);
else if (a === 'config') console.log('https');
else if (a === 'repo') console.log(readFileSync(${JSON.stringify(join(root, 'repos.json'))}, 'utf8'));
else if (a === 'pr' && b === 'create') { writeFileSync(made, ''); console.log(url); }
else if (a === 'pr' && b === 'view' && existsSync(made)) console.log(JSON.stringify({ state: 'OPEN', number: 7, url, isDraft: false, mergeCommit: null, statusCheckRollup: [], mergeable: 'MERGEABLE', baseRefName: 'main' }));
else { console.error('no pull requests found'); process.exit(1); }
`,
  );
  chmodSync(gh, 0o755);
  return bin;
}

export async function launchWalk({ env = {}, browserArgs = [] }: { env?: Record<string, string>; browserArgs?: string[] } = {}): Promise<Walk> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-walk-')));
  const checks = {
    version: 1,
    checks: [
      { id: 'unit', name: 'Unit and component tests of the checkout', command: `node -e "for (let i = 1; i <= 60; i++) console.log('test ' + i + ' ' + 'x'.repeat(120))"`, timeoutSec: 60 },
      { id: 'fixed', name: 'fixed.txt exists', command: `node -e "const fs = require('fs'); process.exit(!fs.existsSync('feature.txt') || fs.existsSync('fixed.txt') ? 0 : 1)"`, timeoutSec: 60 },
    ],
  };
  const shop = repo(root, SHOP, { '.oide/checks.json': JSON.stringify(checks, null, 2), 'package.json': '{ "name": "storefront", "scripts": { "test": "vitest run", "lint": "eslint ." } }\n' });
  const billing = repo(root, BILLING);
  const docs = repo(root, DOCS);
  repo(root, WAREHOUSE);
  repo(root, MOBILE);
  // The storefront is one commit behind its origin; the docs have diverged; billing has work nobody committed.
  const s = gitIn(shop);
  s('commit', '-q', '--allow-empty', '-m', 'a commit from someone else');
  s('push', '-q', '-u', 'origin', 'main');
  s('reset', '-q', '--hard', 'HEAD~1');
  const d = gitIn(docs);
  d('commit', '-q', '--allow-empty', '-m', 'theirs');
  d('push', '-q', '-u', 'origin', 'main');
  d('reset', '-q', '--hard', 'HEAD~1');
  writeFileSync(join(docs, 'ours.md'), 'ours\n');
  d('add', '-A');
  d('commit', '-q', '-m', 'ours');
  gitIn(billing)('push', '-q', '-u', 'origin', 'main');
  gitIn(billing)('branch', 'try/a-branch-with-a-name-that-is-long-enough-to-need-two-lines');
  writeFileSync(join(billing, 'README.md'), '# billing\n\nEdited on main, and not committed.\n');
  writeFileSync(join(billing, 'src', 'checkout', 'a-new-file-with-a-long-name-nobody-committed-yet.ts'), 'export {};\n');
  const script = join(root, 'script.json');
  writeFileSync(script, JSON.stringify(SCRIPT));

  const ctx = await launchWebApp(
    { OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root, PATH: `${fakeGh(root)}${delimiter}${process.env.PATH ?? ''}`, ...env },
    { phone: true, deviceScaleFactor: 1, browserArgs },
  );
  // Later pages of the same app too (a restart, a reload).
  const invoke: Invoke = (command, input) => invoker(ctx.page)(command, input);
  const confirmed = async (command: string, input: unknown) => {
    let over = false;
    const done = invoke(command, input).finally(() => (over = true));
    done.catch(() => undefined);
    const yes = ctx.page.getByRole('dialog').getByRole('button').last();
    while (!over) {
      if (await yes.isVisible()) await yes.tap({ timeout: 1000 }).catch(() => undefined);
      else await ctx.page.waitForTimeout(50);
    }
    return done;
  };
  const agents = async () => (await invoke('agents.list', undefined)) as WalkAgent[];
  const walk: Walk = Object.assign(ctx, {
    invoke,
    root,
    projects: {},
    artifacts: {},
    confirmed,
    agents,
    spawn: async (project: string, title: string, goal: string, until: string | null, over: Record<string, unknown> = {}) => {
      const [agent] = (await invoke('agents.spawn', { projectId: walk.projects[project]!.id, title, goal, mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } }, ...over })) as WalkAgent[];
      if (until) await expect.poll(async () => (await agents()).find((a) => a.id === agent!.id)?.status, { message: title, timeout: 15_000 }).toBe(until);
      return agent!.id;
    },
  });
  ctx.page.setDefaultTimeout(10_000);
  await confirmed('settings.update', { patch: { claude: { defaultMode: 'default', extraFlags: `--fake-scenario script --fake-script ${script}`.split('\\').join('/') } } });
  const close = ctx.close.bind(ctx);
  walk.close = async () => {
    await close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  };
  return walk;
}

/** Opens a project through the folder picker and trusts it, as a person does. */
export async function openProject(walk: Walk, name: string): Promise<void> {
  const { page } = walk;
  const opened = walk.invoke('projects.open', {});
  await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name, exact: true }).tap();
  await expect(page.getByLabel('Path', { exact: true })).toHaveValue(join(walk.root, name));
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  walk.projects[name] = (await opened) as { id: string; name: string };
}

/** Titles by state; the longest are as long as a real task. */
export const AGENTS = {
  permission: 'Move the checkout to the new payment service and keep the old one for a while',
  short: 'Clean up the old drafts',
  question: 'Decide which payment methods the first version has',
  running: 'Rewrite the invoice totals so they round the way the tax office wants',
  wide: 'Read the new header everywhere',
  plan: 'Plan the move to the new header',
  subagents: 'Look through the logs with three subagents',
  background: 'Run the slow import in the background',
  ready: 'Show the delivery date on the order page',
  checks: 'Add the feature file the checks ask for',
  failed: 'Import last year’s orders',
  limited: 'Translate the emails',
  stopped: 'Try the new search',
  archived: 'Fix the broken links in the footer',
  queued: 'Compare the shipping providers',
} as const;

/** Board, artifacts and folders. */
export async function fillLibrary(walk: Walk): Promise<void> {
  const { invoke } = walk;
  const projectId = walk.projects[SHOP]!.id;
  const make = async (title: string, kind: string, content?: string) => {
    walk.artifacts[title] = ((await invoke('artifacts.create', { title, kind, projectId, location: 'app-data', ...(content ? { content } : {}) })) as { id: string }).id;
  };
  await make(DOC, 'doc', DOC_TEXT);
  await make(DESIGN, 'design', html('Pricing', '#1b3a57'));
  await invoke('artifacts.writeFiles', {
    id: walk.artifacts[DESIGN],
    files: [
      { path: 'index.html', encoding: 'utf8', data: html('Plans and pricing', '#4a2f5e') },
      { path: 'questions.html', encoding: 'utf8', data: html('Questions', '#1f4d3f') },
      { path: 'css/site.css', encoding: 'utf8', data: 'h1 { margin: 0 }' },
    ],
    note: 'New title and a second page',
    baseVersion: 1,
  });
  await make(WHITEBOARD, 'whiteboard');
  await make(BOARD, 'board');
  for (const name of ['Clients', 'Archive of everything we tried last year']) await invoke('artifacts.folderCreate', { name });
  const idea = (i: number, column: string): BoardOp => ({ op: 'add_card', title: `${['Show', 'Round', 'Translate', 'Speed up', 'Explain'][i % 5]} ${['the totals on the receipt', 'saved cards at checkout, with every state a card can be in', 'the emails', 'the search', 'why a payment was refused'][(i * 3) % 5]} (${i})`, column, props: { Priority: `P${i % 4}`, Effort: ['S', 'M', 'L'][i % 3]!, Type: ['Build', 'Fix', 'Improve'][i % 3]! }, ...(i % 2 ? { body: CARD_BODY } : {}) });
  await invoke('artifacts.boardApply', {
    id: walk.artifacts[BOARD],
    ops: [
      { op: 'add_card', title: READY_CARD, column: 'Proposed', props: { Priority: 'P1', Effort: 'M', Type: 'Build' }, body: CARD_BODY },
      ...Array.from({ length: 16 }, (_, i) => idea(i, 'Proposed')),
      ...Array.from({ length: 3 }, (_, i) => idea(i + 16, 'In progress')),
      ...Array.from({ length: 4 }, (_, i) => idea(i + 19, 'In review')),
      ...Array.from({ length: 14 }, (_, i) => idea(i + 23, 'Shipped')),
      ...Array.from({ length: 2 }, (_, i) => idea(i + 37, "Won't do")),
    ] satisfies BoardOp[],
  });
}

/** One agent in each state, in three projects. The queued one comes last: the limit is as low as the running ones allow. */
export async function fillAgents(walk: Walk): Promise<void> {
  await walk.invoke('settings.update', { patch: { agents: { maxRunning: 12 } } });
  const edits = { mode: 'acceptEdits' };
  await walk.spawn(SHOP, AGENTS.ready, 'Add feature.txt [fake-scenario:commit-work]', null, edits);
  await walk.spawn(SHOP, AGENTS.checks, 'Add feature.txt [fake-scenario:review]', null, edits);
  await walk.spawn(SHOP, AGENTS.wide, 'make it wide', 'turn-ended');
  await walk.spawn(DOCS, AGENTS.archived, 'finish it', 'turn-ended');
  await walk.invoke('agents.archive', { agentId: (await walk.agents()).find((a) => a.title === AGENTS.archived)!.id });
  await walk.spawn(BILLING, AGENTS.failed, 'Go [fake-scenario:crash]', 'error');
  await walk.spawn(BILLING, AGENTS.limited, 'Go [fake-scenario:rate-limit]', null);
  await walk.spawn(DOCS, AGENTS.stopped, 'finish it', 'turn-ended');
  await walk.invoke('agents.stop', { agentId: (await walk.agents()).find((a) => a.title === AGENTS.stopped)!.id });
  await walk.spawn(SHOP, AGENTS.subagents, 'Go [fake-scenario:subagents]', null);
  await walk.spawn(DOCS, AGENTS.background, 'Go [fake-scenario:replay:real-background-finish.jsonl]', null);
  await walk.spawn(SHOP, AGENTS.plan, 'plan it', null, { mode: 'plan' });
  await walk.spawn(DOCS, AGENTS.question, 'ask me', 'needs-permission');
  await walk.spawn(DOCS, AGENTS.short, 'run the short one', 'needs-permission');
  await walk.spawn(SHOP, AGENTS.permission, 'run the long one', 'needs-permission');
  await walk.spawn(BILLING, AGENTS.running, 'Go [fake-scenario:slow]', null);
}

/** Everything the page said so far goes away, for a picture of the screen under it. */
export async function clearToasts(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Dismiss/ }).evaluateAll((buttons) => buttons.forEach((b) => (b as HTMLElement).click()));
}
