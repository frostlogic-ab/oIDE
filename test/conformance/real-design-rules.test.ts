import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSummary, CommandInput, CommandName, CommandOutput } from '../../packages/protocol/src/index.js';
import type { MainContext } from '../../apps/desktop/src/main/context.js';
import { registerDomainHandlers } from '../../apps/desktop/src/main/handlers/domain.js';
import { createAgentEventBatcher, createEmitter } from '../../apps/desktop/src/main/ipc/emit.js';
import { IpcRouter } from '../../apps/desktop/src/main/ipc/router.js';
import { AllowedRoots } from '../../apps/desktop/src/main/security/roots.js';
import { createCoreServices, type Services } from '../../apps/desktop/src/main/services/core.js';
import type { Platform } from '../../apps/desktop/src/main/services/platform.js';
import { TerminalService, type PtyLike } from '../../apps/desktop/src/main/services/terminals.js';
import { cleanup, makeRepo, tempDir, waitFor } from '../integration/harness.js';

/**
 * Design rules with the user's REAL `claude` CLI (artifacts.md › Design rules; the card's in-app check).
 * Opt-in only, since it uses the user's plan:
 *
 *   $env:OIDE_REAL_CLI = '1'; node node_modules/vitest/vitest.mjs run test/conformance/real-design-rules.test.ts
 *
 * Builds main's services like test/conformance/real-cli.test.ts (no cliPathOverride: `claude` from PATH).
 * A repo design follows oIDE's own docs/wiki/pages/design-system.md; its artifact agent is asked for a
 * settings page. The transcript must show the file read before the first write, and the page must use the
 * listed colours. Writes the transcript and the page to $OIDE_REAL_CLI_OUT (default: a temp dir).
 *
 * Write them from the project… runs on a local clone of oIDE itself (this checkout's HEAD): the doc its agent
 * writes must list the accent #7AA2F7 and the ground #0E1013, each with a source file that holds it.
 * Only that case: add `-t "Write them from the project"`.
 */

const enabled = Boolean(process.env.OIDE_REAL_CLI);
const outDir = process.env.OIDE_REAL_CLI_OUT ?? tempDir('oide-real-design-rules-');
const model = process.env.OIDE_REAL_CLI_MODEL ?? 'sonnet';
const here = dirname(fileURLToPath(import.meta.url));
const DESIGN_SYSTEM = join(here, '..', '..', 'docs', 'wiki', 'pages', 'design-system.md');
const log: string[] = [];
const openable: string[] = [];
const note = (m: string, d?: unknown) => log.push(`${new Date().toISOString()} ${m}${d === undefined ? '' : ' ' + JSON.stringify(d)}`);

/** Colours design-system.md lists (ground, chrome, panel, card, selected, borders, text, accent, status). */
const PALETTE = ['#0E1013', '#0B0D10', '#111418', '#15181D', '#1E2430', '#232830', '#262B33', '#343A44', '#E6E8EB', '#C9CED6', '#9AA3AE', '#6B7584', '#7AA2F7', '#9DBBFA', '#7FC8A9', '#F2C078', '#F08A8A'];

interface H {
  services: Services;
  call<K extends CommandName>(command: K, input: CommandInput<K>): Promise<CommandOutput<K>>;
  close(): Promise<void>;
}

async function start(userData: string): Promise<H> {
  const emit = createEmitter(() => [{ isDestroyed: () => false, send: () => undefined }]);
  const ctx: MainContext = {
    isDev: true,
    platform: process.platform,
    appVersion: '0.0.0-conformance',
    userDataDir: userData,
    emit,
    agentEvents: createAgentEventBatcher(emit),
    roots: new AllowedRoots(),
    getWindow: () => null,
    hasWindow: () => false,
    log: { debug: () => undefined, warn: (...a) => note('warn', a.map(String).join(' ')), error: (...a) => note('error', a.map(String).join(' ')) },
    onQuit: () => undefined,
  };
  const fakePty = (): PtyLike => ({ onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write() {}, resize() {}, kill() {} }) as unknown as PtyLike;
  const terminals = new TerminalService({ emit, spawn: fakePty });
  const platform: Platform = {
    cipher: { encrypt: (s) => Buffer.from(s, 'utf8').reverse(), decrypt: (b) => Buffer.from(b).reverse().toString('utf8'), available: () => true },
    pickFolder: async () => null,
    pickFile: async () => null,
    confirmTrust: async () => true,
    notify: () => undefined,
    openExternal: async () => {},
    builtinExtensionDirs: [],
    cliPathOverride: undefined,
    openablePaths: openable,
    terminals,
    background: false,
  };
  const services = await createCoreServices({ ctx, platform, terminals });
  const router = new IpcRouter({ validateOutput: true, log: ctx.log });
  registerDomainHandlers(router, services, ctx);
  return {
    services,
    async call(command, input) {
      const r = await router.dispatch({ command, input }, { senderId: 1, frameUrl: 'file:///app/index.html' });
      if (!r.ok) throw new Error(`[${r.error.code}] ${r.error.message}`);
      return r.value as never;
    },
    async close() {
      ctx.agentEvents.dispose();
      await services.dispose();
    },
  };
}

const WORKING = new Set(['queued', 'starting', 'running']);
const brief = (e: AgentEvent) => {
  const x = e as Record<string, unknown>;
  const input = x.input === undefined ? undefined : JSON.stringify(x.input);
  return {
    seq: x.seq,
    type: x.type,
    ...(x.name ? { name: x.name } : {}),
    ...(input ? { input: input.slice(0, 400) } : {}),
    ...(x.text ? { text: String(x.text).slice(0, 600) } : {}),
    ...(x.status ? { status: x.status } : {}),
    ...(x.content ? { content: String(x.content).slice(0, 300) } : {}),
  };
};

describe.skipIf(!enabled)('Design rules with the real claude CLI (opt-in)', () => {
  const dirs: string[] = [];
  afterAll(() => {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'real-design-rules-log.txt'), log.join('\n'));
    console.log(`[oide] transcript: ${join(outDir, 'real-design-rules-log.txt')}`);
    cleanup(...dirs);
  });

  it('Write them from the project… on oIDE itself: the doc lists the accent and the ground with their source files', async () => {
    const repo = tempDir('oide-real-self-');
    execFileSync('git', ['clone', '--quiet', '--no-hardlinks', join(here, '..', '..'), repo]);
    openable.push(repo);
    const userData = tempDir('oide-real-data-');
    dirs.push(repo, userData);

    const h = await start(userData);
    expect((await h.call('cli.detect', undefined)).found).toBe(true);
    const project = (await h.call('projects.open', { path: repo }))!;
    const { doc, agent } = await h.call('artifacts.writeDesignRules', { projectId: project.id });
    note('write design rules', { doc: doc.id, agent: agent.id });
    expect((await h.call('settings.projectDesignRules', { projectId: project.id })).rules).toEqual({ source: 'artifact', artifactId: doc.id });

    const answered = new Set<string>();
    const end = await waitFor(
      async () => {
        const a = (await h.call('agents.list', undefined)).find((x) => x.id === agent.id) as AgentSummary | undefined;
        if (!a) return undefined;
        const req = a.pendingPermission;
        if (a.status === 'needs-permission' && req && !answered.has(req.requestId)) {
          answered.add(req.requestId);
          note('permission', { tool: req.toolName, input: JSON.stringify(req.input).slice(0, 300) });
          await h.call('agents.answerPermission', { agentId: agent.id, answer: { requestId: req.requestId, behavior: 'allow' } });
          return undefined;
        }
        return !WORKING.has(a.status) && a.status !== 'needs-permission' ? a : undefined;
      },
      'the turn to end',
      1_500_000,
    );
    note('turn end', { status: end.status, error: end.error });
    note('events', (await h.call('agents.events', { agentId: agent.id, limit: 5000 })).map(brief));

    const text = (await h.call('artifacts.get', { id: doc.id })).content;
    writeFileSync(join(outDir, 'design-rules.md'), text);
    // Each colour sits on a line that names a project file (in backticks) which really holds it.
    for (const hex of ['#7AA2F7', '#0E1013']) {
      const lines = text.split('\n').filter((l) => l.toUpperCase().includes(hex));
      const sources = lines.flatMap((l) => [...l.matchAll(/`([\w@./-]+\.[a-z]+)(?::\d+)?`/gi)].map((m) => m[1]!));
      const real = sources.filter((f) => existsSync(join(repo, f)) && readFileSync(join(repo, f), 'utf8').toUpperCase().includes(hex));
      note('colour', { hex, lines: lines.length, sources, real });
      expect(real.length, `${hex} with a source file that holds it`).toBeGreaterThan(0);
    }

    await h.call('agents.stop', { agentId: agent.id }).catch(() => undefined);
    await h.close();
  }, 1_600_000);

  it('a design that follows design-system.md: the agent reads it first, and the settings page uses its colours', async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'docs', 'wiki', 'pages'), { recursive: true });
    copyFileSync(DESIGN_SYSTEM, join(repo, 'docs', 'wiki', 'pages', 'design-system.md'));
    openable.push(repo);
    const userData = tempDir('oide-real-data-');
    dirs.push(repo, userData);

    const h = await start(userData);
    const cli = await h.call('cli.detect', undefined);
    note('cli', { found: cli.found, version: cli.version, inTestedRange: cli.inTestedRange });
    expect(cli.found).toBe(true);
    const project = (await h.call('projects.open', { path: repo }))!;
    const design = await h.call('artifacts.create', { title: 'Settings page', kind: 'design', projectId: project.id, location: 'repo', content: '<!doctype html>\n<html><head><meta charset="utf-8"><title>Settings</title></head><body></body></html>\n' });
    await h.call('artifacts.setDesignRules', { id: design.id, rules: { source: 'project_file', path: 'docs/wiki/pages/design-system.md' } });
    note('design rules', await h.call('artifacts.designRules', { id: design.id }));

    const ask = 'Make this design a settings page for a desktop app: a left list of sections (General, Agents, Appearance, Privacy) and, on the right, the General section with a few labelled inputs, toggles and a Save button. One HTML file with its CSS inline.';
    const agent = await h.call('artifacts.startAgent', { id: design.id, projectId: project.id, text: ask, mode: 'acceptEdits', model: { model } });
    note('started', { id: agent.id, model, mode: 'acceptEdits' });

    // Answer every permission prompt with Allow (logged), until the turn ends.
    const answered = new Set<string>();
    const end = await waitFor(
      async () => {
        const a = (await h.call('agents.list', undefined)).find((x) => x.id === agent.id) as AgentSummary | undefined;
        if (!a) return undefined;
        const req = a.pendingPermission;
        if (a.status === 'needs-permission' && req && !answered.has(req.requestId)) {
          answered.add(req.requestId);
          note('permission', { tool: req.toolName, input: JSON.stringify(req.input).slice(0, 300) });
          await h.call('agents.answerPermission', { agentId: agent.id, answer: { requestId: req.requestId, behavior: 'allow' } });
          return undefined;
        }
        return !WORKING.has(a.status) && a.status !== 'needs-permission' ? a : undefined;
      },
      'the turn to end',
      900_000,
    );
    note('turn end', { status: end.status, error: end.error });

    const events = await h.call('agents.events', { agentId: agent.id, limit: 5000 });
    note('events', events.map(brief));
    const tools = events.filter((e): e is Extract<AgentEvent, { type: 'tool-use' }> => e.type === 'tool-use');
    const readRules = tools.find((t) => /design-system\.md/.test(JSON.stringify(t.input)) && /^(Read|Bash|Grep)$/.test(t.name));
    const firstWrite = tools.find((t) => t.name === 'mcp__oide__artifacts_write');
    note('read of the rules', readRules ? { seq: readRules.seq, name: readRules.name, input: readRules.input } : null);
    note('first write', firstWrite ? { seq: firstWrite.seq } : null);
    expect(readRules, 'the agent read design-system.md').toBeTruthy();
    expect(firstWrite, 'the agent wrote the design').toBeTruthy();
    expect(readRules!.seq).toBeLessThan(firstWrite!.seq);

    const page = (await h.call('artifacts.get', { id: design.id })).content;
    writeFileSync(join(outDir, 'settings-page.html'), page);
    const used = PALETTE.filter((c) => page.toUpperCase().includes(c));
    note('palette used', { used, of: PALETTE.length, version: (await h.call('artifacts.get', { id: design.id })).meta.version });
    // The ground, the primary text and the accent at least, and most of the rest.
    for (const c of ['#0E1013', '#E6E8EB', '#7AA2F7']) expect(used).toContain(c);
    expect(used.length).toBeGreaterThanOrEqual(8);

    await h.call('agents.stop', { agentId: agent.id }).catch(() => undefined);
    await h.close();
  }, 1_000_000);
});
