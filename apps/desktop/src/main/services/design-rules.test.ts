import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentSummary } from '@oide/protocol';
import { ArtifactStore, openStore, readOideFile, writeOideFile } from '@oide/store';
import { designRulesInfo, designRulesRef, WRITE_DESIGN_RULES_GOAL, writeDesignRules, type DesignRulesDeps, type WriteDesignRulesDeps } from './design-rules.js';

const dirs: string[] = [];
const temp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function setup(opts: { trusted?: boolean; projectDefault?: unknown } = {}) {
  const s = openStore(':memory:');
  const repo = temp('oide-rules-repo-');
  mkdirSync(join(repo, 'docs', 'wiki', 'pages'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'wiki', 'pages', 'design-system.md'), '# Design system\n');
  writeFileSync(join(repo, 'docs', 'brand.md'), '# Brand\n');
  if (opts.projectDefault !== undefined) {
    mkdirSync(join(repo, '.oide'), { recursive: true });
    writeFileSync(join(repo, '.oide', 'config.json'), JSON.stringify({ version: 1, designRules: opts.projectDefault }));
  }
  const p = s.projects.open(repo, { name: 'web' });
  const store = new ArtifactStore({ db: s.database, appDataDir: temp('oide-rules-app-'), projectPath: (id) => s.projects.pathOf(id) });
  const deps: DesignRulesDeps = { metaOf: (id) => store.metaOf(id), project: (id) => (id === p.id ? { path: repo, trusted: opts.trusted ?? true } : undefined) };
  return { store, repo, p, deps };
}

const projectDefault = { source: 'project_file', path: 'docs/wiki/pages/design-system.md' } as const;

describe('design rules: a design follows its own choice, else the project default; None turns it off', () => {
  it('a design without its own rules uses the project default', async () => {
    const { store, repo, p, deps } = setup({ projectDefault });
    const design = await store.create({ title: 'Settings page', kind: 'design', projectId: p.id, location: 'repo' });
    const info = await designRulesInfo(deps, design.id);
    expect(info).toMatchObject({ hasProject: true, projectDefault, effective: { rules: projectDefault, projectDefault: true, label: 'design-system.md' } });
    expect(info.own).toBeUndefined();
    expect(await designRulesRef(deps, design.id)).toEqual({ source: 'project_file', path: join(repo, 'docs', 'wiki', 'pages', 'design-system.md'), relPath: 'docs/wiki/pages/design-system.md' });
  });

  it("the design's own choice wins, and None overrides the project default", async () => {
    const { store, p, deps } = setup({ projectDefault });
    const design = await store.create({ title: 'Home', kind: 'design', projectId: p.id, location: 'repo' });
    await store.setDesignRules(design.id, { source: 'project_file', path: 'docs/brand.md' });
    expect((await designRulesInfo(deps, design.id)).effective).toMatchObject({ projectDefault: false, label: 'brand.md' });

    await store.setDesignRules(design.id, { source: 'none' });
    const none = await designRulesInfo(deps, design.id);
    expect(none.own).toEqual({ source: 'none' });
    expect(none.projectDefault).toEqual(projectDefault);
    expect(none.effective).toBeUndefined();
    expect(await designRulesRef(deps, design.id)).toBeUndefined();

    // Back to the default.
    await store.setDesignRules(design.id, undefined);
    expect((await designRulesInfo(deps, design.id)).effective?.projectDefault).toBe(true);
  });

  it('a doc artifact is named by its title; a deleted doc gives no rules and says why', async () => {
    const { store, p, deps } = setup();
    const doc = await store.create({ title: 'Style guide', kind: 'doc', projectId: p.id, location: 'repo' });
    const design = await store.create({ title: 'Home', kind: 'design', projectId: p.id, location: 'repo' });
    await store.setDesignRules(design.id, { source: 'artifact', artifactId: doc.id });
    expect(await designRulesRef(deps, design.id)).toEqual({ source: 'artifact', artifactId: doc.id, title: 'Style guide' });
    await store.delete(doc.id);
    const info = await designRulesInfo(deps, design.id);
    expect(info.effective?.problem).toMatch(/deleted/);
    expect(await designRulesRef(deps, design.id)).toBeUndefined();
  });

  it('an untrusted project gives no default, and a default that leaves the project is not used', async () => {
    const untrusted = setup({ trusted: false, projectDefault });
    const d1 = await untrusted.store.create({ title: 'A', kind: 'design', projectId: untrusted.p.id, location: 'repo' });
    expect((await designRulesInfo(untrusted.deps, d1.id)).effective).toBeUndefined();

    // A hand-edited config that names a file outside the project: the schema drops it.
    const escaping = setup({ projectDefault: { source: 'project_file', path: '../outside.md' } });
    const d2 = await escaping.store.create({ title: 'B', kind: 'design', projectId: escaping.p.id, location: 'repo' });
    expect(await designRulesInfo(escaping.deps, d2.id)).toEqual({ hasProject: true });

    // A file that is gone: no rules line, and the reason.
    const missing = setup({ projectDefault: { source: 'project_file', path: 'docs/gone.md' } });
    const d3 = await missing.store.create({ title: 'C', kind: 'design', projectId: missing.p.id, location: 'repo' });
    expect((await designRulesInfo(missing.deps, d3.id)).effective?.problem).toMatch(/not a file/);
    expect(await designRulesRef(missing.deps, d3.id)).toBeUndefined();
  });

  it('only designs have rules', async () => {
    const { store, p, deps } = setup({ projectDefault });
    const doc = await store.create({ title: 'Notes', kind: 'doc', projectId: p.id, location: 'repo' });
    expect(await designRulesInfo(deps, doc.id)).toEqual({ hasProject: true });
  });
});

describe('Write them from the project…', () => {
  function writeDeps(ctx: ReturnType<typeof setup>, startAgent: WriteDesignRulesDeps['startAgent']): WriteDesignRulesDeps {
    const { store, repo, p, deps } = ctx;
    return {
      metaOf: deps.metaOf,
      project: (id) => (id === p.id ? { id: p.id, path: repo, trusted: deps.project(id)!.trusted } : undefined),
      saveConfig: async (path, patch) => writeOideFile(path, 'config', { ...(await readOideFile(path, 'config')).value, ...patch, version: 1 }),
      createDoc: (i) => store.create({ ...i, kind: 'doc', location: 'repo' }),
      deleteDoc: (id) => store.delete(id),
      startAgent,
      setDesignRules: (id, rules) => store.setDesignRules(id, rules),
    };
  }
  const config = (repo: string) => JSON.parse(readFileSync(join(repo, '.oide', 'config.json'), 'utf8')) as { designRules?: unknown };

  it('creates the doc, starts its agent with the goal, sets it as the default and the design follows it', async () => {
    const ctx = setup({ projectDefault });
    const design = await ctx.store.create({ title: 'Home', kind: 'design', projectId: ctx.p.id, location: 'repo' });
    await ctx.store.setDesignRules(design.id, { source: 'none' });
    const started: Array<{ id: string; projectId: string; text: string }> = [];
    const out = await writeDesignRules(
      writeDeps(ctx, async (i) => {
        started.push(i);
        return { id: 'agent-1', artifactId: i.id } as AgentSummary;
      }),
      { projectId: ctx.p.id, designId: design.id },
    );
    expect(out.doc).toMatchObject({ title: 'Design rules', kind: 'doc', location: 'repo', projectId: ctx.p.id });
    expect(started).toEqual([{ id: out.doc.id, projectId: ctx.p.id, text: WRITE_DESIGN_RULES_GOAL }]);
    expect(config(ctx.repo).designRules).toEqual({ source: 'artifact', artifactId: out.doc.id });
    expect(ctx.store.metaOf(design.id).designRules).toBeUndefined();
  });

  it('if the agent cannot start, the doc is deleted and the previous default put back', async () => {
    const ctx = setup({ projectDefault });
    const before = (await ctx.store.list({ kind: 'doc' })).length;
    await expect(
      writeDesignRules(
        writeDeps(ctx, async () => {
          throw new Error('MCP is down');
        }),
        { projectId: ctx.p.id },
      ),
    ).rejects.toThrow('MCP is down');
    expect((await ctx.store.list({ kind: 'doc' })).length).toBe(before);
    expect(config(ctx.repo).designRules).toEqual(projectDefault);
  });

  it('refuses an untrusted project and a design of another project before creating anything', async () => {
    const untrusted = setup({ trusted: false, projectDefault });
    await expect(writeDesignRules(writeDeps(untrusted, async () => ({}) as AgentSummary), { projectId: untrusted.p.id })).rejects.toMatchObject({ code: 'forbidden' });
    const ctx = setup({ projectDefault });
    const local = await ctx.store.create({ title: 'Elsewhere', kind: 'design' });
    await expect(writeDesignRules(writeDeps(ctx, async () => ({}) as AgentSummary), { projectId: ctx.p.id, designId: local.id })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await ctx.store.list({ kind: 'doc' })).toEqual([]);
  });
});
