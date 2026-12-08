import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, makeRepo, startHarness, tempDir, type Harness } from './harness.js';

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
  const h = await startHarness({ trust });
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
});
