import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSummary, CommandInput, CommandName, CommandOutput } from '../../packages/protocol/src/index.js';
import type { MainContext } from '../../apps/desktop/src/main/context.js';
import { registerDomainHandlers } from '../../apps/desktop/src/main/handlers/domain.js';
import { createAgentEventBatcher, createEmitter } from '../../apps/desktop/src/main/ipc/emit.js';
import { IpcRouter } from '../../apps/desktop/src/main/ipc/router.js';
import { AllowedRoots } from '../../apps/desktop/src/main/security/roots.js';
import { resolveArtifactRequest } from '../../apps/desktop/src/main/services/artifact-preview.js';
import { createCoreServices, type Services } from '../../apps/desktop/src/main/services/core.js';
import type { Platform } from '../../apps/desktop/src/main/services/platform.js';
import { TerminalService, type PtyLike } from '../../apps/desktop/src/main/services/terminals.js';
import { promotePlan, promoteReads, variantBlurb, variantsOf, variationsPrompt, VARIATIONS_WHAT } from '../../apps/desktop/src/renderer/src/screens/Artifacts/model.js';
import { cleanup, makeRepo, tempDir, waitFor } from '../integration/harness.js';

/**
 * Explore variations with the user's REAL `claude` CLI (artifacts.md › Variations; the card's in-app check).
 * Opt-in only, since it uses the user's plan:
 *
 *   $env:OIDE_REAL_CLI = '1'; node node_modules/vitest/vitest.mjs run test/conformance/real-variations.test.ts
 *
 * Builds main's services like real-design-rules.test.ts (no cliPathOverride: `claude` from PATH). A landing
 * page design (index.html and a shared site.css) gets the message Agent panel › Explore variations… fills
 * in, with its placeholder replaced. The agent must leave the entry as it was and write three variants
 * under variants/, each with a README one-liner, each served by main's preview (`artifacts.previewUrl`
 * with `page`, then `resolveArtifactRequest`). Then Use this one runs as the Viewer runs it (`artifacts.files`,
 * `artifacts.readFile`, `promotePlan`, one `artifacts.writeFiles` with `baseVersion`), and the page Preview
 * opens on (`artifacts.previewUrl` without a page) must be the chosen variant.
 *
 * Writes the transcript, and the design's files as the agent left them (variations/<path>), to
 * $OIDE_REAL_CLI_OUT (default: a temp dir). `OIDE_E2E_VARIATIONS_FROM=<that folder>/variations` makes the
 * Electron e2e (e2e/artifacts.spec.ts › Variations) show these files instead of its own.
 */

const enabled = Boolean(process.env.OIDE_REAL_CLI);
const outDir = process.env.OIDE_REAL_CLI_OUT ?? tempDir('oide-real-variations-');
const model = process.env.OIDE_REAL_CLI_MODEL ?? 'sonnet';
const log: string[] = [];
const openable: string[] = [];
const note = (m: string, d?: unknown) => log.push(`${new Date().toISOString()} ${m}${d === undefined ? '' : ' ' + JSON.stringify(d)}`);

const LANDING = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Relay</title><link rel="stylesheet" href="site.css"></head>
<body>
<header><strong>Relay</strong><nav><a href="#features">Features</a> <a href="#pricing">Pricing</a></nav></header>
<main>
<section class="hero"><h1>Webhooks that never drop</h1><p>Retries, signing and a dead-letter queue for every event you send.</p><a class="cta" href="#start">Start free</a></section>
<section id="features"><h2>Features</h2><ul><li>Automatic retries with backoff</li><li>Signed payloads</li><li>Dead-letter queue and replay</li></ul></section>
</main>
</body>
</html>
`;
const SITE_CSS = 'body{margin:0;font-family:system-ui,sans-serif;color:#1a1a1a}header{display:flex;justify-content:space-between;padding:16px 32px}.hero{padding:64px 32px}.cta{display:inline-block;padding:10px 18px;background:#2b59c3;color:#fff;border-radius:6px;text-decoration:none}\n';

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
  return { seq: x.seq, type: x.type, ...(x.name ? { name: x.name } : {}), ...(input ? { input: input.slice(0, 300) } : {}), ...(x.text ? { text: String(x.text).slice(0, 600) } : {}) };
};

/** What main serves for an `oide-artifact://` URL, as text (the frame's page). */
async function served(h: H, url: string): Promise<string> {
  const r = await resolveArtifactRequest(h.services.artifacts, url, undefined);
  if (!r) throw new Error(`nothing served for ${url}`);
  return 'body' in r ? r.body : (await import('node:fs')).readFileSync(r.file, 'utf8');
}

describe.skipIf(!enabled)('Explore variations with the real claude CLI (opt-in)', () => {
  const dirs: string[] = [];
  afterAll(() => {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'real-variations-log.txt'), log.join('\n'));
    console.log(`[oide] transcript: ${join(outDir, 'real-variations-log.txt')}`);
    cleanup(...dirs);
  });

  it('three variants beside an untouched landing page, each previewed; Use this one makes the chosen one the page Preview opens on', async () => {
    const repo = makeRepo();
    openable.push(repo);
    const userData = tempDir('oide-real-data-');
    dirs.push(repo, userData);

    const h = await start(userData);
    const cli = await h.call('cli.detect', undefined);
    note('cli', { found: cli.found, version: cli.version });
    expect(cli.found).toBe(true);
    const project = (await h.call('projects.open', { path: repo }))!;
    const created = await h.call('artifacts.create', { title: 'Relay landing page', kind: 'design', projectId: project.id, location: 'app-data', content: LANDING });
    const design = await h.call('artifacts.writeFiles', { id: created.id, files: [{ path: 'site.css', encoding: 'utf8', data: SITE_CSS }], note: 'Shared stylesheet' });
    expect(design.entry).toBe('index.html');

    // Agent panel › Explore variations…, with the placeholder replaced as a person would.
    const { text: template } = variationsPrompt(design.entry);
    const ask = template.replace(VARIATIONS_WHAT, 'the hero and the overall visual tone (type, colour, layout)');
    note('ask', ask);
    const agent = await h.call('artifacts.startAgent', { id: design.id, projectId: project.id, text: ask, mode: 'acceptEdits', model: { model } });
    note('started', { id: agent.id, model });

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
    note('turn end', { status: end.status, error: end.error, lastMessage: end.lastMessage });
    note('events', (await h.call('agents.events', { agentId: agent.id, limit: 5000 })).map(brief));

    const after = await h.call('artifacts.get', { id: design.id });
    const files = await h.call('artifacts.files', { id: design.id });
    note('files', files.map((f) => f.path));
    // Keep what the agent wrote, for the Electron e2e (OIDE_E2E_VARIATIONS_FROM).
    for (const f of files) {
      const c = await h.call('artifacts.readFile', { id: design.id, path: f.path });
      const dest = join(outDir, 'variations', f.path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, c.encoding === 'utf8' ? c.data : Buffer.from(c.data, 'base64'));
    }

    // The entry is untouched; three variants, each with its one-liner.
    expect(after.meta.entry).toBe('index.html');
    expect(after.content).toBe(LANDING);
    const variants = variantsOf(files);
    note('variants', variants.map((v) => ({ name: v.name, page: v.page, files: v.files })));
    expect(variants).toHaveLength(3);
    for (const v of variants) {
      expect(v.readme, `${v.name} has a README`).toBeTruthy();
      const blurb = variantBlurb((await h.call('artifacts.readFile', { id: design.id, path: v.readme! })).data);
      note('blurb', { name: v.name, blurb });
      expect(blurb.length).toBeGreaterThan(10);
      // The grid's frame: main's URL for the variant's page, and the page it serves.
      const { url } = await h.call('artifacts.previewUrl', { id: design.id, page: v.previewPath });
      const page = await served(h, url);
      expect(page).toMatch(/<\/?(html|body|main|section|div)\b/i);
    }

    // Variations › Use this one on the second variant, as the Viewer does it.
    const chosen = variants[1]!;
    const before = (await h.call('artifacts.get', { id: design.id })).meta;
    const existing = (await h.call('artifacts.files', { id: design.id, version: before.version })).map((f) => f.path);
    const reads = await Promise.all(promoteReads(chosen).map(async (path) => [path, await h.call('artifacts.readFile', { id: design.id, path, version: before.version })] as const));
    const plan = promotePlan({ entry: before.entry, variant: chosen, contents: Object.fromEntries(reads), existing });
    note('plan', { files: plan.files.map((f) => f.path), deletes: plan.deletes, entry: plan.entry, renamed: plan.renamed });
    const next = await h.call('artifacts.writeFiles', { id: design.id, files: plan.files, deletes: plan.deletes, ...(plan.entry ? { entry: plan.entry } : {}), note: plan.note, baseVersion: before.version });
    expect(next.version).toBe(before.version + 1);
    const history = await h.call('artifacts.get', { id: design.id });
    expect(history.versions[0]).toMatchObject({ version: next.version, note: `Used variant ${chosen.name}` });

    // The page Preview opens on (no page: the entry) is the chosen variant's, links rebased.
    const entryPage = plan.files.find((f) => f.path === next.entry)!.data;
    const { url } = await h.call('artifacts.previewUrl', { id: design.id });
    const shown = await served(h, url);
    // Main adds only its own scripts (network reporter, picker) to a page it serves.
    const withoutFrameScripts = (html: string) => html.replace(/<script src="\/__oide\/[^"]+"><\/script>\n?/g, '');
    expect(withoutFrameScripts(shown).trimEnd()).toBe(entryPage.trimEnd());
    expect(entryPage).not.toBe(LANDING);
    // Its variant files are gone; the others stay for Discard the others.
    const left = variantsOf(await h.call('artifacts.files', { id: design.id }));
    expect(left.map((v) => v.name)).toEqual(variants.filter((v) => v !== chosen).map((v) => v.name));
    // The shared stylesheet is still the design's own.
    expect((await h.call('artifacts.readFile', { id: design.id, path: 'site.css' })).data).toBe(SITE_CSS);
    writeFileSync(join(outDir, 'used-entry.html'), entryPage);
    note('used', { name: chosen.name, version: next.version });

    await h.call('agents.stop', { agentId: agent.id }).catch(() => undefined);
    await h.close();
  }, 1_000_000);
});
