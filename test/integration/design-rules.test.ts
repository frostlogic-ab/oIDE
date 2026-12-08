import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WRITE_DESIGN_RULES_GOAL } from '../../apps/desktop/src/main/services/design-rules.js';
import { cleanup, makeRepo, startHarness, tempDir, waitFor, type Harness } from './harness.js';

/**
 * Design rules through the real IPC router (artifacts.md › Design rules): the project default in
 * .oide/config.json (shared through git, so only the project's own repo docs and files inside it), the
 * picker's options, and a design that follows the default.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) {
    const h = open.pop()!;
    await h.close().catch(() => undefined);
    cleanup(h.userData);
  }
  cleanup(...dirs.splice(0));
});

async function setup(trust = true) {
  const h = await startHarness({ trust, confirm: 'accept' });
  open.push(h);
  const repo = makeRepo();
  dirs.push(repo);
  mkdirSync(join(repo, 'docs', 'wiki', 'pages'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'wiki', 'pages', 'design-system.md'), '# Design system\n\nGround #0E1013, accent #7AA2F7.\n');
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  return { h, repo, project };
}

describe('design rules handlers', () => {
  it('the project default: a project file inside it or a repo doc of the project, never a doc only on this computer', async () => {
    const { h, project } = await setup();
    const rules = { source: 'project_file', path: 'docs/wiki/pages/design-system.md' } as const;
    await h.call('settings.saveProjectDesignRules', { projectId: project.id, rules });
    expect(await h.call('settings.projectDesignRules', { projectId: project.id })).toEqual({ trusted: true, rules, label: 'design-system.md' });

    // A design without rules of its own follows it.
    const design = await h.call('artifacts.create', { title: 'Settings page', kind: 'design', projectId: project.id, location: 'repo' });
    expect((await h.call('artifacts.designRules', { id: design.id })).effective).toMatchObject({ rules, projectDefault: true, label: 'design-system.md' });

    // Outside the project, a missing file, and a doc only on this computer are refused.
    const outside = tempDir('oide-outside-');
    dirs.push(outside);
    writeFileSync(join(outside, 'x.md'), 'x');
    expect(await h.fails('settings.saveProjectDesignRules', { projectId: project.id, rules: { source: 'project_file', path: '../x.md' } })).toBe('invalid_input');
    expect(await h.fails('settings.saveProjectDesignRules', { projectId: project.id, rules: { source: 'project_file', path: 'docs/missing.md' } })).toBe('invalid_input');
    const local = await h.call('artifacts.create', { title: 'Only here', kind: 'doc', projectId: project.id, content: '# x\n' });
    expect(await h.fails('settings.saveProjectDesignRules', { projectId: project.id, rules: { source: 'artifact', artifactId: local.id } })).toBe('invalid_input');
    const shared = await h.call('artifacts.create', { title: 'Brand', kind: 'doc', projectId: project.id, location: 'repo', content: '# Brand\n' });
    await h.call('settings.saveProjectDesignRules', { projectId: project.id, rules: { source: 'artifact', artifactId: shared.id } });
    expect((await h.call('settings.projectDesignRules', { projectId: project.id })).label).toBe('Brand');

    // The picker: repoOnly lists only the project's repo docs; the Markdown files come from the checkout.
    const all = await h.call('artifacts.designRulesOptions', { projectId: project.id });
    expect(all.docs.map((d) => d.title).sort()).toEqual(['Brand', 'Only here']);
    expect(all.files).toContain('docs/wiki/pages/design-system.md');
    expect((await h.call('artifacts.designRulesOptions', { projectId: project.id, repoOnly: true })).docs.map((d) => d.title)).toEqual(['Brand']);

    // Cleared: no default.
    await h.call('settings.saveProjectDesignRules', { projectId: project.id, rules: null });
    expect(await h.call('settings.projectDesignRules', { projectId: project.id })).toEqual({ trusted: true });
  });

  it('an untrusted project cannot change its default', async () => {
    const { h, project } = await setup(false);
    expect(await h.fails('settings.saveProjectDesignRules', { projectId: project.id, rules: { source: 'project_file', path: 'docs/wiki/pages/design-system.md' } })).toBe('forbidden');
  });

  it('Write them from the project…: a repo doc "Design rules", its agent started with the fixed goal, set as the default', async () => {
    const { h, repo, project } = await setup();
    const design = await h.call('artifacts.create', { title: 'Settings page', kind: 'design', projectId: project.id, location: 'repo' });
    await h.call('artifacts.setDesignRules', { id: design.id, rules: { source: 'none' } });

    const { doc, agent } = await h.call('artifacts.writeDesignRules', { projectId: project.id, designId: design.id });
    expect(doc).toMatchObject({ title: 'Design rules', kind: 'doc', location: 'repo', projectId: project.id });
    expect(agent).toMatchObject({ artifactId: doc.id, workIn: 'artifact-folder', projectId: project.id });
    // Its first message is the fixed goal: every value with the file it came from, nothing it did not find.
    const events = await waitFor(async () => {
      const e = await h.call('agents.events', { agentId: agent.id, limit: 500 });
      return e.some((x) => x.type === 'user-text') && e;
    }, 'the goal reached the agent');
    expect(events.find((e) => e.type === 'user-text')).toMatchObject({ text: WRITE_DESIGN_RULES_GOAL });
    expect(WRITE_DESIGN_RULES_GOAL).toMatch(/Tailwind/);
    expect(WRITE_DESIGN_RULES_GOAL).toMatch(/hex value/);
    expect(WRITE_DESIGN_RULES_GOAL).toMatch(/file it came from/);
    expect(WRITE_DESIGN_RULES_GOAL).toMatch(/only what you found/);

    // The project's default is the new doc (in .oide/config.json, shared through git) and the design follows it.
    const rules = { source: 'artifact', artifactId: doc.id } as const;
    expect(await h.call('settings.projectDesignRules', { projectId: project.id })).toEqual({ trusted: true, rules, label: 'Design rules' });
    expect(JSON.parse(readFileSync(join(repo, '.oide', 'config.json'), 'utf8')).designRules).toEqual(rules);
    const info = await h.call('artifacts.designRules', { id: design.id });
    expect(info.own).toBeUndefined();
    expect(info.effective).toMatchObject({ rules, projectDefault: true, label: 'Design rules' });
    // The picker lists it among the project's repo docs.
    expect((await h.call('artifacts.designRulesOptions', { projectId: project.id, repoOnly: true })).docs).toContainEqual({ id: doc.id, title: 'Design rules' });
  });

  it('Write them from the project… needs a trusted project and a design of that project', async () => {
    const { h, project } = await setup(false);
    expect(await h.call('artifacts.designRulesOptions', { projectId: project.id })).toMatchObject({ projectTrusted: false });
    expect(await h.fails('artifacts.writeDesignRules', { projectId: project.id })).toBe('forbidden');
    // Nothing was created.
    expect((await h.call('artifacts.list', { kind: 'doc' })).length).toBe(0);
  });
});
