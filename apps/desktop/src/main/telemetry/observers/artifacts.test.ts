import { describe, expect, it } from 'vitest';
import { make, useObserverClock } from './testing.js';

useObserverClock();

describe('artifacts', () => {
  it('design rules: the kind of source and whether it is the project default, never the path', () => {
    const { o, events } = make();
    o.command('artifacts.setDesignRules', { id: 'd1', rules: { source: 'project_file', path: 'docs/secret-plan.md' } }, {});
    o.command('artifacts.setDesignRules', { id: 'd1', rules: { source: 'none' } }, {});
    // Back to the project default: not a choice of rules.
    o.command('artifacts.setDesignRules', { id: 'd1', rules: null }, {});
    o.command('settings.saveProjectDesignRules', { projectId: 'p1', rules: { source: 'artifact', artifactId: 'doc-1' } }, { ok: true });
    o.command('settings.saveProjectDesignRules', { projectId: 'p1', rules: null }, { ok: true });
    // Write them from the project…: the agent writes the project's default.
    o.command('artifacts.writeDesignRules', { projectId: 'p1', designId: 'd1' }, { doc: { id: 'doc-1' }, agent: { id: 'a1' } });
    expect(events).toEqual([
      { name: 'artifact_design_rules_set', props: { source: 'project_file', project_default: false } },
      { name: 'artifact_design_rules_set', props: { source: 'none', project_default: false } },
      { name: 'artifact_design_rules_set', props: { source: 'artifact', project_default: true } },
      { name: 'artifact_design_rules_set', props: { source: 'none', project_default: true } },
      { name: 'artifact_design_rules_set', props: { source: 'generated', project_default: true } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret-plan|doc-1|d1|p1|a1/);
  });

  it('artifact folders: nested or not, moved, what a delete took with it and how many were filed, never names or ids (ADR 0053)', () => {
    const { o, events } = make();
    o.command('artifacts.folderCreate', { name: 'Secret folder' }, { id: 'fold-secret', name: 'Secret folder', createdAt: 1 });
    o.command('artifacts.folderCreate', { name: 'Secret child', parentId: 'fold-secret' }, { id: 'fold-child', name: 'Secret child', parentId: 'fold-secret', createdAt: 2 });
    // Renames are not measured, nor a move without `via` (Undo).
    o.command('artifacts.folderRename', { id: 'fold-child', name: 'Secret renamed' }, { id: 'fold-child', name: 'Secret renamed', createdAt: 2 });
    o.command('artifacts.folderMove', { id: 'fold-child', parentId: null }, { id: 'fold-child', name: 'Secret renamed', createdAt: 2 });
    // A folder dropped on another, and one dropped on the root's breadcrumb.
    o.command('artifacts.folderMove', { id: 'fold-child', parentId: 'fold-secret', via: 'drag' }, { id: 'fold-child', name: 'Secret renamed', parentId: 'fold-secret', createdAt: 2 });
    o.command('artifacts.folderMove', { id: 'fold-child', parentId: null, via: 'drag' }, { id: 'fold-child', name: 'Secret renamed', createdAt: 2 });
    o.command('artifacts.folderDelete', { id: 'fold-secret' }, { deletedArtifacts: 3, deletedFolders: 2, failed: [] });
    // One artifact failed: the folder stayed, so every deleted folder was a subfolder. Never its title or reason.
    o.command('artifacts.folderDelete', { id: 'fold-secret' }, { deletedArtifacts: 1, deletedFolders: 1, failed: [{ id: 'art-secret-3', title: 'Secret title', reason: 'Secret reason' }] });
    o.command('artifacts.place', { ids: ['art-secret-1', 'art-secret-2', 'art-secret-1'], folderId: 'fold-child', via: 'drag' }, { ok: true });
    o.command('artifacts.place', { ids: ['art-secret-1'], folderId: null, via: 'menu' }, { ok: true });
    // Without `via` nothing says how: nothing is sent.
    o.command('artifacts.place', { ids: ['art-secret-1'], folderId: 'fold-child' }, { ok: true });
    expect(events).toEqual([
      { name: 'artifact_folder_created', props: { nested: false } },
      { name: 'artifact_folder_created', props: { nested: true } },
      { name: 'artifact_folder_moved', props: { via: 'drag', to: 'folder' } },
      { name: 'artifact_folder_moved', props: { via: 'drag', to: 'root' } },
      { name: 'artifact_folder_deleted', props: { artifacts: '2-5', subfolders: '1', failed: false } },
      { name: 'artifact_folder_deleted', props: { artifacts: '1', subfolders: '1', failed: true } },
      { name: 'artifacts_filed', props: { count: '2-5', via: 'drag', to: 'folder' } },
      { name: 'artifacts_filed', props: { count: '1', via: 'menu', to: 'root' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|fold-|art-secret/);
  });

  it('artifact_created gives the kind, where it lives and what it started from, never the title or project', () => {
    const { o, events } = make();
    o.command('artifacts.create', { title: 'Secret plan', kind: 'doc', projectId: 'acme', location: 'repo' }, { kind: 'doc', location: 'repo', title: 'Secret plan', projectId: 'acme' });
    o.command('artifacts.create', { title: 'Secret board', kind: 'board', location: 'app-data' }, { kind: 'board', location: 'app-data', title: 'Secret board' });
    o.command('artifacts.create', { title: 'x', kind: 'doc' }, { kind: 'bogus' });
    o.command('artifacts.create', { title: 'Secret shop', kind: 'design', projectId: 'acme', location: 'repo', from: 'sketch' }, { kind: 'design', location: 'repo', title: 'Secret shop' });
    o.command('artifacts.create', { title: 'Secret wb design', kind: 'design', location: 'app-data', from: 'whiteboard' }, { kind: 'design', location: 'app-data' });
    o.command('artifacts.create', { title: 'Secret ref', kind: 'design', location: 'app-data', from: 'reference' }, { kind: 'design', location: 'app-data' });
    expect(events).toEqual([
      { name: 'artifact_created', props: { kind: 'doc', location: 'repo', from: 'blank' } },
      { name: 'artifact_created', props: { kind: 'board', location: 'app_data', from: 'blank' } },
      { name: 'artifact_created', props: { kind: 'design', location: 'repo', from: 'sketch' } },
      { name: 'artifact_created', props: { kind: 'design', location: 'app_data', from: 'whiteboard' } },
      { name: 'artifact_created', props: { kind: 'design', location: 'app_data', from: 'reference' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|acme/);
  });

  it('research_handoff counts a research record handed over from its buttons, never the record or the brief', () => {
    const { o, events } = make();
    o.command('artifacts.create', { title: 'Secret design', kind: 'design', projectId: 'acme', location: 'repo', from: 'research' }, { kind: 'design', location: 'repo' });
    o.command('artifacts.create', { title: 'Secret spec', kind: 'doc', location: 'app-data', from: 'research' }, { kind: 'doc', location: 'app-data' });
    o.command('artifacts.planBoard', { id: 'b1', goal: 'Secret goal', context: [{ kind: 'artifact', id: 'art-secret' }], source: 'research' }, { id: 'a1' });
    o.command('artifacts.planBoard', { id: 'b1', goal: 'Secret goal', source: 'design' }, { id: 'a2' });
    expect(events).toEqual([
      { name: 'artifact_created', props: { kind: 'design', location: 'repo', from: 'research' } },
      { name: 'research_handoff', props: { to: 'design', via: 'button', outcome: 'started' } },
      { name: 'artifact_created', props: { kind: 'doc', location: 'app_data', from: 'research' } },
      { name: 'research_handoff', props: { to: 'doc', via: 'button', outcome: 'started' } },
      { name: 'research_handoff', props: { to: 'cards', via: 'button', outcome: 'started' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|acme|art-secret/);
  });

  it('board_changed and board_card_approved count what changed and how cards were approved, never titles or ids', () => {
    const { o, events } = make();
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'move_card', cardId: 'c_secret', column: 'Approved' }] }, { approved: ['c_secret'] });
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'set_roles', queue: 'Secret column' }] }, {});
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'update_card', cardId: 'c_secret', blockedBy: ['c_other'] }] }, {});
    o.command('artifacts.boardApprove', { id: 'b1', cardId: 'c_secret', seen: { title: 'Secret', body: 'Secret' } }, { at: 1 });
    for (const via of ['menu', 'list', 'Secret']) o.command('artifacts.boardApprove', { id: 'b1', cardId: 'c_secret', seen: 'x', via }, { at: 1 });
    expect(events).toEqual([
      { name: 'board_changed', props: { by: 'user', area: 'cards', ops: '1' } },
      { name: 'board_card_approved', props: { via: 'move', cards: '1' } },
      { name: 'board_changed', props: { by: 'user', area: 'roles', ops: '1' } },
      { name: 'board_changed', props: { by: 'user', area: 'blockers', ops: '1' } },
      { name: 'board_card_approved', props: { via: 'button', cards: '1' } },
      { name: 'board_card_approved', props: { via: 'menu', cards: '1' } },
      { name: 'board_card_approved', props: { via: 'list', cards: '1' } },
      { name: 'board_card_approved', props: { via: 'button', cards: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|c_secret|c_other|b1/);
  });

  it('board_design_linked says link or unlink, never the card or the design', () => {
    const { o, events } = make();
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'link_artifact', cardId: 'c_secret', artifactId: 'design-secret' }] }, {});
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'unlink_artifact', cardId: 'c_secret', artifactId: 'design-secret' }] }, {});
    expect(events).toEqual([
      { name: 'board_changed', props: { by: 'user', area: 'design_link', ops: '1' } },
      { name: 'board_design_linked', props: { action: 'link', by: 'user' } },
      { name: 'board_changed', props: { by: 'user', area: 'design_link', ops: '1' } },
      { name: 'board_design_linked', props: { action: 'unlink', by: 'user' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|b1/);
  });

  it('board_card_images_added counts the images a save carries, never their names or bytes', () => {
    const { o, events } = make();
    const path = `images/${'a'.repeat(64)}.png`;
    o.command('artifacts.boardApply', { id: 'b1', ops: [{ op: 'update_card', cardId: 'c_secret', body: `![Secret](${path})` }], images: [{ path, data: 'U2VjcmV0' }] }, {});
    expect(events).toEqual([
      { name: 'board_changed', props: { by: 'user', area: 'cards', ops: '1' } },
      { name: 'board_card_images_added', props: { images: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|c_secret|aaaa|U2VjcmV0|b1/);
  });

  it('artifact_imported says how it came in, the kind and the format, never the link, title or content', () => {
    const { o, events } = make();
    const url = 'https://claude.ai/artifact/SecretId';
    o.command('artifacts.import', { url, content: '<p>Secret</p>', title: 'Secret' }, { kind: 'design', entry: 'index.html' });
    o.command('artifacts.import', { url, content: 'export default function Secret() {}' }, { kind: 'design', entry: 'App.jsx' });
    o.command('artifacts.import', { url, content: '<svg viewBox="0 0 1 1"></svg>' }, { kind: 'design', entry: 'index.html' });
    o.command('artifacts.import', { url, content: '  ' }, { kind: 'doc' });
    o.command('artifacts.import', { filePath: 'C:\\ACME\\x.md', url }, { kind: 'doc' });
    o.command('artifacts.import', { filePath: 'C:\\ACME\\b.excalidraw' }, { kind: 'whiteboard' });
    o.command('artifacts.import', { filePath: 'C:\\ACME\\logo.svg' }, { kind: 'design', entry: 'index.html' });
    o.command('artifacts.import', { url }, { kind: 'bogus' });
    expect(events).toEqual([
      { name: 'artifact_imported', props: { source: 'link_content', kind: 'design', linked: true, format: 'html' } },
      { name: 'artifact_imported', props: { source: 'link_content', kind: 'design', linked: true, format: 'react' } },
      { name: 'artifact_imported', props: { source: 'link_content', kind: 'design', linked: true, format: 'svg' } },
      { name: 'artifact_imported', props: { source: 'file', kind: 'doc', linked: true, format: 'markdown' } },
      { name: 'artifact_imported', props: { source: 'file', kind: 'whiteboard', linked: false, format: 'excalidraw' } },
      { name: 'artifact_imported', props: { source: 'file', kind: 'design', linked: false, format: 'svg' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|Secret|claude/);
  });

  it('artifact_import_refused gives the reason only, for imports refused before anything is created', () => {
    const { o, events } = make();
    o.commandFailed('artifacts.import', { code: 'invalid_input', issues: [{ path: '', code: 'custom' }] });
    o.commandFailed('artifacts.import', { code: 'invalid_input', issues: [{ path: 'url', code: 'invalid_format' }] });
    o.commandFailed('artifacts.import', { code: 'invalid_input', issues: [{ path: 'content', code: 'too_big' }] });
    o.commandFailed('artifacts.import', { code: 'invalid_input', reason: 'stub_content' });
    o.commandFailed('artifacts.import', { code: 'invalid_input', reason: 'wrong_kind' });
    o.commandFailed('artifacts.import', { code: 'forbidden_path' });
    o.commandFailed('artifacts.import', { code: 'invalid_input', reason: 'C:\\ACME\\secret' });
    o.commandFailed('artifacts.save', { code: 'conflict' });
    expect(events.map((e) => e.props.reason)).toEqual(['no_content', 'bad_link', 'too_large', 'stub_content', 'wrong_kind', 'other', 'other']);
    expect(events.every((e) => e.name === 'artifact_import_refused')).toBe(true);
  });

  it('artifact_imported for picked files and folders: source, kind, entry format and a file count only', () => {
    const { o, events } = make();
    o.command('artifacts.importFiles', { filePaths: ['C:\\ACME\\a.html', 'C:\\ACME\\b.png'], url: 'https://claude.ai/artifact/SecretId' }, { kind: 'design', entry: 'a.html', fileCount: 2, title: 'Secret' });
    o.command('artifacts.importFiles', { filePaths: [], folderPath: 'C:\\ACME\\site' }, { kind: 'design', entry: 'project/Main.jsx', fileCount: 30 });
    o.command('artifacts.importFiles', { filePaths: [], folderPath: 'C:\\ACME\\notes' }, { kind: 'doc', entry: 'notes/Secret.md', fileCount: 1 });
    o.command('artifacts.importFiles', { filePaths: [], uploads: [{ name: 'Secret.md', dataBase64: 'aGk=' }] }, { kind: 'doc', entry: 'doc.md', fileCount: 1 });
    o.command('artifacts.importFiles', { filePaths: ['C:\\ACME\\x'] }, { kind: 'bogus' });
    expect(events).toEqual([
      { name: 'artifact_imported', props: { source: 'files', kind: 'design', linked: true, format: 'html', files: '2-5' } },
      { name: 'artifact_imported', props: { source: 'folder', kind: 'design', linked: false, format: 'react', files: '21-100' } },
      { name: 'artifact_imported', props: { source: 'folder', kind: 'doc', linked: false, format: 'markdown', files: '1' } },
      { name: 'artifact_imported', props: { source: 'device', kind: 'doc', linked: false, format: 'markdown', files: '1' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ACME|Secret|claude|Main/);
  });

  it('artifact_exported: the format, scale and kind of page only, once something left oIDE (never the design, page or path); Show in folder', () => {
    const { o, events } = make();
    o.command('artifacts.export', { id: 'SecretId', format: 'png', width: 768, height: 900 }, { status: 'saved', name: 'Secret.png' });
    o.command('artifacts.export', { id: 'SecretId', format: 'png', fullPage: true, page: 'pages/Secret.html' }, { status: 'saved', name: 'Secret.png' });
    o.command('artifacts.export', { id: 'SecretId', format: 'pdf', fullPage: true }, { status: 'saved', name: 'Secret.pdf' });
    o.command('artifacts.export', { id: 'SecretId', format: 'clipboard' }, { status: 'copied' });
    o.command('artifacts.export', { id: 'SecretId', format: 'files' }, { status: 'saved', name: 'Secret (2)', files: 3 });
    // Web mode: a download (its bytes are never looked at).
    o.command('artifacts.export', { id: 'SecretId', format: 'pdf' }, { status: 'download', name: 'Secret.pdf', mime: 'application/pdf', data: 'U2VjcmV0' });
    o.command('artifacts.export', { id: 'SecretId', format: 'png' }, { status: 'cancelled' });
    o.command('artifacts.export', { id: 'SecretId', format: 'bogus' }, { status: 'saved', name: 'x' });
    // 2×, a variation, and a scale a PDF ignores.
    o.command('artifacts.export', { id: 'SecretId', format: 'png', scale: 2, page: 'variants/Secret/index.html' }, { status: 'saved', name: 'Secret.png', path: '/Secret/Secret.png' });
    o.command('artifacts.export', { id: 'SecretId', format: 'pdf', scale: 2 }, { status: 'saved', name: 'Secret.pdf', path: '/Secret/Secret.pdf' });
    o.command('artifacts.revealExport', { path: '/Secret/Secret.png' }, { ok: true });
    expect(events).toEqual([
      { name: 'artifact_exported', props: { format: 'png', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'png_full_page', scale: '1x', page: 'other' } },
      { name: 'artifact_exported', props: { format: 'pdf', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'clipboard', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'files', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'pdf', scale: '1x', page: 'entry' } },
      { name: 'artifact_exported', props: { format: 'png', scale: '2x', page: 'variant' } },
      { name: 'artifact_exported', props: { format: 'pdf', scale: '1x', page: 'entry' } },
      { name: 'artifact_export_revealed', props: {} },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|U2VjcmV0/);
  });

  it('artifact_import_refused covers file and link imports (bad paths, bad links)', () => {
    const { o, events } = make();
    o.commandFailed('artifacts.importFiles', { code: 'invalid_input', reason: 'bad_path' });
    o.commandFailed('artifacts.importFiles', { code: 'invalid_input', issues: [{ path: 'entry', code: 'custom' }] });
    o.commandFailed('artifacts.importFiles', { code: 'forbidden_path' });
    o.commandFailed('artifacts.importLink', { code: 'invalid_input', reason: 'bad_link' });
    o.commandFailed('artifacts.importLink', { code: 'invalid_input', issues: [{ path: 'url', code: 'invalid_format' }] });
    o.commandFailed('artifacts.refresh', { code: 'busy' });
    expect(events.map((e) => e.props.reason)).toEqual(['bad_path', 'bad_path', 'other', 'bad_link', 'bad_link']);
  });

  it('artifact_moved says which way, the kind and a versions bucket, never the id, title, path or project', () => {
    const { o, events } = make();
    const meta = { id: 'art-secret', title: 'Secret', kind: 'design', location: 'repo', projectId: 'acme', slug: 'secret', version: 3 };
    o.command('artifacts.move', { id: 'art-secret', location: 'repo', projectId: 'acme' }, meta);
    o.command('artifacts.move', { id: 'art-secret', location: 'app-data' }, { ...meta, kind: 'doc', location: 'app-data', version: 0 });
    o.command('artifacts.move', { id: 'art-secret', location: 'repo' }, { ...meta, kind: 'bogus' });
    expect(events).toEqual([
      { name: 'artifact_moved', props: { to: 'repo', kind: 'design', versions: '2-5' } },
      { name: 'artifact_moved', props: { to: 'app_data', kind: 'doc', versions: '0' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|Secret|acme/);
  });

  it('artifact_move_refused gives the reason only', () => {
    const { o, events } = make();
    for (const reason of ['busy_retrieval', 'busy_agent', 'same_location', 'needs_project', 'unknown_project', 'C:\\ACME\\secret']) o.commandFailed('artifacts.move', { code: 'invalid_input', reason });
    o.commandFailed('artifacts.move', { code: 'invalid_input', issues: [{ path: 'location', code: 'invalid_value' }] });
    expect(events.map((e) => e.props.reason)).toEqual(['busy_retrieval', 'busy_agent', 'same_location', 'needs_project', 'unknown_project', 'other', 'other']);
    expect(events.every((e) => e.name === 'artifact_move_refused')).toBe(true);
  });
});
