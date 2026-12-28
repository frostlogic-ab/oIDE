// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, type OideBridge, type VideoExportState } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useUi } from '../../stores/ui';
import { connectVideoTakeToasts, designExportItems, downloadExport, exportDoneMessage, exportPageOf, exportProgressMessage, exportVideo, unsavedExportNote } from './exportDesign';

afterEach(() => vi.restoreAllMocks());

describe('designExportItems', () => {
  const size = { width: 1024, height: 700 };
  it('offers every export on the desktop', () => {
    expect(designExportItems({ size, busy: false, run: () => {} }).map((i) => i.id)).toEqual(['export-png', 'export-png-2x', 'export-png-full', 'export-pdf', 'export-copy', 'export-files']);
  });
  it('exports the page Preview shows, named in the labels; Save files is always every file', () => {
    const run = vi.fn();
    const items = designExportItems({ size, busy: false, page: { path: 'variants/b/index.html', label: 'b' }, run });
    expect(items.map((i) => i.label)).toEqual(['Export b PNG', 'Export b PNG at 2×', 'Export b full page PNG', 'Export b PDF', 'Copy as image', 'Save files to a folder…']);
    for (const i of items) i.onSelect?.();
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      { format: 'png', width: 1024, height: 700, page: 'variants/b/index.html' },
      { format: 'png', width: 1024, height: 700, scale: 2, page: 'variants/b/index.html' },
      { format: 'png', width: 1024, height: 700, fullPage: true, page: 'variants/b/index.html' },
      { format: 'pdf', width: 1024, height: 700, fullPage: true, page: 'variants/b/index.html' },
      { format: 'clipboard', width: 1024, height: 700, page: 'variants/b/index.html' },
      { format: 'files' },
    ]);
  });
  it('says on each item that unsaved edits are left out, and why items are off while one runs', () => {
    const note = unsavedExportNote(7, true)!;
    expect(note).toBe('Exports v7, without your unsaved changes');
    expect(unsavedExportNote(7, false)).toBeUndefined();
    const items = designExportItems({ size, busy: false, unsaved: note, run: () => {} });
    expect(items.every((i) => i.title?.endsWith(note))).toBe(true);
    const busy = designExportItems({ size, busy: true, unsaved: note, run: () => {} });
    expect(busy.every((i) => i.disabled && i.title === 'An export is running.')).toBe(true);
  });
  it('names the previewed page: a variation by its name, another page by its file name', () => {
    expect(exportPageOf(null, 'index.html')).toBeUndefined();
    expect(exportPageOf('index.html', 'index.html')).toBeUndefined();
    expect(exportPageOf('variants/bold/index.html', 'index.html', { name: 'bold' })).toEqual({ path: 'variants/bold/index.html', label: 'bold' });
    expect(exportPageOf('pages/about.html', 'index.html')).toEqual({ path: 'pages/about.html', label: 'about' });
    expect(exportPageOf('variants/b/App.tsx.html', 'App.tsx')).toEqual({ path: 'variants/b/App.tsx.html', label: 'App' });
  });
  it('says what is exporting', () => {
    const page = { path: 'variants/b/index.html', label: 'b' };
    expect(exportProgressMessage('Docs site', { format: 'png', scale: 2 }, page)).toBe('Exporting Docs site (b) as PNG at 2×…');
    expect(exportProgressMessage('Docs site', { format: 'png', fullPage: true })).toBe('Exporting Docs site as a full page PNG…');
    expect(exportProgressMessage('Docs site', { format: 'pdf' })).toBe('Exporting Docs site as PDF…');
    expect(exportProgressMessage('Docs site', { format: 'clipboard' })).toBe('Copying Docs site as an image…');
    expect(exportProgressMessage('Docs site', { format: 'files' })).toBe('Saving the files of Docs site…');
  });
  it('offers only the downloads in web mode, at the Preview size', () => {
    const run = vi.fn();
    const items = designExportItems({ size, busy: false, web: true, run });
    expect(items.map((i) => i.label)).toEqual(['Download PNG', 'Download PNG at 2×', 'Download full page PNG', 'Download PDF']);
    for (const i of items) i.onSelect?.();
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      { format: 'png', width: 1024, height: 700 },
      { format: 'png', width: 1024, height: 700, scale: 2 },
      { format: 'png', width: 1024, height: 700, fullPage: true },
      { format: 'pdf', width: 1024, height: 700, fullPage: true },
    ]);
  });
  it('ends with Export video… on the desktop, never off while an image export runs, and not in web mode', () => {
    const video = vi.fn();
    const items = designExportItems({ size, busy: true, page: { path: 'variants/b/index.html', label: 'b' }, unsaved: 'Exports v2, without your unsaved changes', run: () => {}, video });
    const last = items.at(-1)!;
    expect(last).toMatchObject({ id: 'export-video', label: 'Export video…' });
    expect(last.disabled).toBeFalsy();
    expect(last.title).toBe('A short product video of b, made by an agent on the Agents screen. Exports v2, without your unsaved changes');
    last.onSelect?.();
    expect(video).toHaveBeenCalledTimes(1);
    expect(designExportItems({ size, busy: false, web: true, run: () => {}, video }).map((i) => i.id)).not.toContain('export-video');
  });
});

describe('downloads', () => {
  it('says what was downloaded', () => {
    expect(exportDoneMessage('Docs site', { status: 'download', name: 'docs-site.png', mime: 'image/png', data: '' })).toBe('Downloaded docs-site.png');
  });

  it('hands the bytes to the browser as a named download and removes the link', async () => {
    const created: Blob[] = [];
    const createObjectURL = vi.fn((b: Blob) => {
      created.push(b);
      return 'blob:oide/1';
    });
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    let clicked: { href: string; download: string } | null = null;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked = { href: this.href, download: this.download };
    });
    downloadExport({ status: 'download', name: 'docs-site.pdf', mime: 'application/pdf', data: btoa('%PDF-1.7') });
    expect(clicked).toEqual({ href: 'blob:oide/1', download: 'docs-site.pdf' });
    expect(created[0]!.type).toBe('application/pdf');
    expect(new TextDecoder().decode(await created[0]!.arrayBuffer())).toBe('%PDF-1.7');
    expect(document.querySelector('a[download]')).toBeNull();
  });
});

describe('video export', () => {
  const now = Date.now();
  const invoke = vi.fn<(command: string, input: unknown) => Promise<unknown>>();
  const state = (extra: Partial<VideoExportState> = {}): VideoExportState => ({
    artifactId: 'a-site',
    artifactTitle: 'Docs site',
    options: { goal: 'Give a rundown', durationSec: 30, voice: null, aspect: '16:9' },
    takes: [],
    ...extra,
  });
  const agent = (videoExport?: VideoExportState) =>
    AgentSummary.parse({
      id: 'ag-video',
      projectId: 'oide',
      title: 'Video of Docs site',
      status: 'running',
      mode: 'auto',
      model: 'opus',
      branch: 'b',
      worktreePath: '/w',
      createdAt: now,
      updatedAt: now,
      ...(videoExport ? { videoExport } : {}),
    });
  const take = (n: number) => ({ n, path: `/videos/docs-site/take-${n}`, at: now + n });
  const toasts = () => useUi.getState().toasts;

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue({ ok: true });
    installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: (() => () => {}) as OideBridge['on'], platform: 'win32' });
    useUi.setState({ toasts: [] });
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-site' } }, back: [], forward: [] });
  });

  it('starts the agent and its toast opens it on the Wall', async () => {
    invoke.mockResolvedValueOnce({ status: 'started', agentId: 'ag-video' });
    const options = { goal: 'Give a rundown', durationSec: 60 as const, voice: { id: 'bf_emma' as const, speed: 1 as const }, aspect: '1:1' as const };
    expect(await exportVideo({ id: 'a-site', title: 'Docs site' }, options)).toBe('started');
    expect(invoke).toHaveBeenCalledWith('artifacts.exportVideo', { id: 'a-site', options });
    const started = toasts().find((t) => t.message === 'Video of Docs site started on the Agents screen')!;
    expect(started.action?.label).toBe('Open');
    started.action!.run();
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'ag-video' } });
  });

  it('a design without a project answers needs_project (no toast), and sends the project picked for it', async () => {
    const options = { goal: 'x', durationSec: 30 as const, voice: null, aspect: '16:9' as const };
    invoke.mockRejectedValueOnce(new Error('[needs_project] Choose the project the video agent runs under.'));
    expect(await exportVideo({ id: 'a-site', title: 'Docs site' }, options)).toBe('needs_project');
    expect(toasts()).toEqual([]);
    invoke.mockResolvedValueOnce({ status: 'started', agentId: 'ag-video' });
    expect(await exportVideo({ id: 'a-site', title: 'Docs site' }, options, 'p1')).toBe('started');
    expect(invoke).toHaveBeenLastCalledWith('artifacts.exportVideo', { id: 'a-site', options, projectId: 'p1' });
  });

  it('says nothing when the folder dialog is closed, and why when it fails', async () => {
    invoke.mockResolvedValueOnce({ status: 'cancelled' });
    expect(await exportVideo({ id: 'a-site', title: 'Docs site' }, { goal: 'x', durationSec: 30, voice: null, aspect: '16:9' })).toBe('cancelled');
    expect(toasts()).toEqual([]);
    invoke.mockRejectedValueOnce(new Error('[unavailable] Exporting a design as a video is not available yet.'));
    expect(await exportVideo({ id: 'a-site', title: 'Docs site' }, { goal: 'x', durationSec: 30, voice: null, aspect: '16:9' })).toBe('failed');
    expect(toasts().map((t) => [t.level, t.message])).toEqual([['error', "Couldn't start a video of Docs site: Exporting a design as a video is not available yet."]]);
  });

  it('a new take toasts with Show in folder and Open; a failure toasts its reason', async () => {
    // The agents list loads with take 1 already saved: no toast for it.
    useAgents.setState({ byId: {}, order: [], loaded: false });
    const off = connectVideoTakeToasts();
    try {
      useAgents.setState({ byId: { 'ag-video': agent(state({ takes: [take(1)] })) }, loaded: true });
      expect(toasts()).toEqual([]);

      useAgents.setState({ byId: { 'ag-video': agent(state({ takes: [take(1), take(2)] })) } });
      const saved = toasts().find((t) => t.message === 'Take 2 of Docs site saved')!;
      expect(saved.level).toBe('success');
      expect(saved.action?.label).toBe('Show in folder');
      saved.action!.run();
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.revealExport', { path: '/videos/docs-site/take-2' }));
      expect(saved.secondary?.label).toBe('Open');
      saved.secondary!.run();
      expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'ag-video' } });

      // A summary with the same takes says nothing again.
      useAgents.setState({ byId: { 'ag-video': { ...agent(state({ takes: [take(1), take(2)] })), activity: ['Rendering'] } } });
      expect(toasts().filter((t) => t.message.startsWith('Take'))).toHaveLength(1);

      const lastFailure = { reason: 'Remotion could not download Chrome.', at: now + 10 };
      useAgents.setState({ byId: { 'ag-video': agent(state({ takes: [take(1), take(2)], lastFailure })) } });
      const failed = toasts().find((t) => t.level === 'error')!;
      expect(failed.message).toBe('The video of Docs site failed: Remotion could not download Chrome.');
      expect(failed.action?.label).toBe('Open');

      // The next take retires the failure.
      useAgents.setState({ byId: { 'ag-video': agent(state({ takes: [take(1), take(2), take(3)], lastFailure })) } });
      expect(toasts().some((t) => t.level === 'error')).toBe(false);
      expect(toasts().map((t) => t.message)).toContain('Take 3 of Docs site saved');
    } finally {
      off();
    }
  });
});
