// @vitest-environment jsdom
/**
 * Artifact editors (Viewer.tsx): doc editing with live preview and save as a new version, agent
 * updates while open ("Updated by …" vs the conflict banner), whiteboard dirty tracking, version
 * compare, rename and delete; artifacts of several files (Files panel, editing another file with
 * `artifacts.writeFiles`, images, "Open on this page") and a first retrieval landing while open. Monaco, Excalidraw and the diff editor are replaced with light stubs
 * (jsdom has no canvas or layout); the Viewer's own logic runs for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  AgentSummary,
  ArtifactMeta,
  Project,
  Settings,
  type ArtifactFileContent,
  type ArtifactVersion,
  type EventName,
  type OideBridge,
} from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { keymap } from '../../lib/keymap';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useUi } from '../../stores/ui';
import { PREVIEW_DRAFT_DEBOUNCE_MS, useArtifactDrafts, usePreviewDrafts } from './draftStore';
import { useArtifactFeedback } from './feedbackStore';
import { COMPARE_LAYOUT_KEY, PREVIEW_SIZE_KEY, readCompareLayout, usePreviewSizes } from './previewSizeStore';
import ArtifactsScreen from './index';

/** Web mode (ADR 0025) for the Viewer: no Export video… there. */
const web = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/web/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/web/bridge')>()),
  isWebMode: () => web.on,
  webDesignExport: () => web.on,
}));

vi.mock('./SourceEditor', () => ({
  default: (p: { value: string; label: string; onChange: (v: string) => void; onSave: () => void }) => (
    <textarea
      aria-label={p.label}
      value={p.value}
      onChange={(e) => p.onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 's') p.onSave();
      }}
    />
  ),
}));

vi.mock('./WhiteboardEditor', () => ({
  default: (p: {
    content: string;
    onChange: (json: string, initial: boolean) => void;
    onSave: () => void;
  }) => (
    <div data-testid="whiteboard">
      <span data-testid="whiteboard-loaded">{p.content}</span>
      <button type="button" onClick={() => p.onChange(normalised(p.content), true)}>
        stub: loaded
      </button>
      <button
        type="button"
        onClick={() => p.onChange(JSON.stringify({ type: 'excalidraw', elements: [{ id: 'new' }] }), false)}
      >
        stub: draw
      </button>
    </div>
  ),
}));

vi.mock('./VersionDiff', async () => {
  const { forwardRef, useEffect, useImperativeHandle, useRef } = await import('react');
  type P = { original: string; modified: string; label: string; inline?: boolean; onStats?: (s: { additions: number; deletions: number; changes: number }) => void; onCurrent?: (i: number | null) => void };
  // Two changes, whatever the texts (Monaco computes the real ones); stepping wraps like the real one.
  const Stub = forwardRef<{ step: (dir: 1 | -1) => void }, P>(function Stub(p, ref) {
    const at = useRef<number | null>(null);
    useImperativeHandle(ref, () => ({
      step: (dir) => {
        at.current = at.current === null ? (dir === 1 ? 0 : 1) : (at.current + dir + 2) % 2;
        p.onCurrent?.(at.current);
      },
    }));
    const { onStats, original, modified } = p;
    useEffect(() => onStats?.({ additions: 1, deletions: 1, changes: 2 }), [onStats, original, modified]);
    return (
      <div data-testid="diff" aria-label={p.label} data-inline={String(Boolean(p.inline))}>
        <pre data-testid="diff-original">{p.original}</pre>
        <pre data-testid="diff-modified">{p.modified}</pre>
      </div>
    );
  });
  return { default: Stub };
});

/** What Excalidraw's serialiser would produce for the loaded scene (stub: compact JSON). */
function normalised(content: string): string {
  return JSON.stringify(JSON.parse(content));
}

const now = Date.now();
const meta = (id: string, title: string, kind: ArtifactMeta['kind'], version = 1, extra: Partial<ArtifactMeta> = {}) =>
  ArtifactMeta.parse({
    id,
    slug: id,
    title,
    kind,
    projectId: 'oide',
    location: 'repo',
    version,
    entry: 'x',
    createdAt: now,
    updatedAt: now,
    ...extra,
  });

type FileSet = Record<string, ArtifactFileContent>;

interface Art {
  meta: ArtifactMeta;
  versions: ArtifactVersion[];
  snapshots: Record<number, string>;
  /** Artifacts of several files: every file per version (the entry's text is also in `snapshots`). */
  files?: Record<number, FileSet>;
}

const SITE: FileSet = {
  'index.html': { encoding: 'utf8', data: '<link rel="stylesheet" href="site.css"><h1>Home</h1>' },
  'about.html': { encoding: 'utf8', data: '<h1>About</h1>' },
  'site.css': { encoding: 'utf8', data: 'h1{color:red}' },
  'shots/home.png': { encoding: 'base64', data: 'iVBORw0KGgo=' },
};

/** A landing page with three variations an agent wrote under variants/ (artifacts.md › Variations). */
const LAND: FileSet = {
  'index.html': { encoding: 'utf8', data: '<link rel="stylesheet" href="site.css"><h1>Land</h1>' },
  'site.css': { encoding: 'utf8', data: 'h1{color:red}' },
  'variants/bold/index.html': { encoding: 'utf8', data: '<link rel="stylesheet" href="../../site.css"><h1>Bold</h1>' },
  'variants/bold/README.md': { encoding: 'utf8', data: '# Bold\n\nBig type and a loud hero.\n' },
  'variants/calm/index.html': { encoding: 'utf8', data: '<h1>Calm</h1>' },
  'variants/calm/README.md': { encoding: 'utf8', data: 'Soft colours, lots of air.' },
  'variants/split/index.html': { encoding: 'utf8', data: '<h1>Split</h1>' },
};

let arts: Record<string, Art>;
let listeners: Map<string, Set<(p: unknown) => void>>;
let saveError: string | null;
let listError: string | null;
/** Answer `artifacts.previewUrl` (as main does) instead of not_implemented (the inline srcdoc preview). */
let serveUrls = false;

function seed() {
  const board = JSON.stringify({ type: 'excalidraw', version: 2, elements: [], appState: {} }, null, 2);
  arts = {
    'a-doc': {
      meta: meta('a-doc', 'Webhook retry design', 'doc'),
      versions: [{ version: 1, ts: now, author: 'user' }],
      snapshots: { 1: '# Retry\n\nBackoff' },
    },
    'a-board': {
      meta: meta('a-board', 'Session lifecycle', 'whiteboard'),
      versions: [{ version: 1, ts: now, author: 'user' }],
      snapshots: { 1: board },
    },
    'a-site': {
      meta: meta('a-site', 'Docs site', 'design', 1, { entry: 'index.html', fileCount: 4, importedFrom: 'https://claude.ai/design/p/docs-site' }),
      versions: [{ version: 1, ts: now, author: 'agent:ag-fix' }],
      snapshots: { 1: SITE['index.html']!.data },
      files: { 1: SITE },
    },
    'a-land': {
      meta: meta('a-land', 'Relay landing', 'design', 1, { entry: 'index.html', fileCount: Object.keys(LAND).length }),
      versions: [{ version: 1, ts: now, author: 'agent:ag-fix' }],
      snapshots: { 1: LAND['index.html']!.data },
      files: { 1: LAND },
    },
  };
}

/** A new version of a multi-file artifact holding `set` (what main does for writeFiles). */
function writeSet(a: Art, set: FileSet, entry: string, author: string, note?: string) {
  const v = a.meta.version + 1;
  a.files![v] = set;
  a.snapshots[v] = set[entry]!.data;
  a.versions = [{ version: v, ts: now, author, note }, ...a.versions];
  a.meta = { ...a.meta, version: v, entry, fileCount: Object.keys(set).length };
  return v;
}

/** An agent writes some files of a multi-file artifact, then main emits. */
function agentWritesFiles(id: string, changes: Record<string, string>, agentId = 'ag-fix') {
  const a = arts[id]!;
  const set = { ...a.files![a.meta.version]! };
  for (const [path, data] of Object.entries(changes)) set[path] = { encoding: 'utf8', data };
  const v = writeSet(a, set, a.meta.entry, `agent:${agentId}`);
  emit('artifacts.changed', { id, change: 'saved', version: v, author: `agent:${agentId}` });
}

function content(a: Art): string {
  return a.snapshots[a.meta.version]!;
}

function emit(event: EventName, payload: unknown) {
  act(() => {
    for (const fn of listeners.get(event) ?? []) fn(payload);
  });
}

/** An agent writes a new version (what the MCP `artifacts_write` tool does), then main emits. */
function agentWrites(id: string, text: string, agentId = 'ag-fix') {
  const a = arts[id]!;
  const v = a.meta.version + 1;
  a.snapshots[v] = text;
  a.versions = [{ version: v, ts: now, author: `agent:${agentId}` }, ...a.versions];
  a.meta = { ...a.meta, version: v };
  emit('artifacts.changed', { id, change: 'saved', version: v, author: `agent:${agentId}` });
}

async function invokeAll(command: string, input: unknown): Promise<unknown> {
  const i = input as {
    id: string;
    content?: string;
    title?: string;
    version?: number;
    baseVersion?: number;
    note?: string;
    path?: string;
    files?: Array<{ path: string } & ArtifactFileContent>;
    deletes?: string[];
    entry?: string;
  };
  switch (command) {
    case 'artifacts.list':
      if (listError) throw new Error(listError);
      return Object.values(arts).map((a) => a.meta);
    case 'artifacts.uses':
      return {};
    case 'artifacts.previewUrl': {
      if (!serveUrls) throw new Error(`[not_implemented] ${command}`);
      const d = input as { id: string; draft?: boolean; version?: number };
      return { url: `oide-artifact://${d.id}/${d.draft ? '__oide/draft/' : d.version !== undefined ? `__oide/v/${d.version}/` : ''}index.html` };
    }
    case 'artifacts.previewDraft':
      return { ok: true };
    case 'artifacts.get': {
      const a = arts[i.id];
      if (!a) throw new Error('[not_found] gone');
      return { meta: a.meta, content: content(a), uses: [], versions: a.versions };
    }
    case 'artifacts.readVersion':
      return { content: arts[i.id]!.snapshots[i.version!] };
    case 'artifacts.save': {
      if (saveError) throw new Error(saveError);
      const a = arts[i.id]!;
      if (i.baseVersion !== undefined && i.baseVersion !== a.meta.version)
        throw new Error(`[conflict] changed (now v${a.meta.version})`);
      const v = a.meta.version + 1;
      a.snapshots[v] = i.content!;
      a.versions = [{ version: v, ts: now, author: 'user', note: i.note }, ...a.versions];
      a.meta = { ...a.meta, version: v };
      queueMicrotask(() =>
        emit('artifacts.changed', { id: i.id, change: 'saved', version: v, author: 'user' }),
      );
      return a.meta;
    }
    case 'artifacts.rename': {
      const a = arts[i.id]!;
      a.meta = { ...a.meta, title: i.title! };
      return a.meta;
    }
    case 'artifacts.delete':
      delete arts[i.id];
      return { ok: true };
    case 'artifacts.export': {
      const f = (input as { format: string }).format;
      if (f === 'pdf') throw new Error('[export_failed] The page did not load (error -2).');
      return f === 'clipboard' ? { status: 'copied' } : f === 'files' ? { status: 'saved', name: 'docs-site (2)', path: '/out/docs-site (2)', files: 4 } : { status: 'saved', name: 'docs-site.png', path: '/out/docs-site.png' };
    }
    case 'artifacts.revealExport':
      return { ok: true };
    case 'artifacts.exportVideo':
      // As main: a design without a project needs the one the agent runs under (a Personal design).
      if (!arts[i.id]!.meta.projectId && !(input as { projectId?: string }).projectId) throw new Error('[needs_project] Choose the project the video agent runs under.');
      return { status: 'started', agentId: 'ag-video' };
    case 'artifacts.files': {
      const a = arts[i.id]!;
      return Object.entries(a.files?.[i.version ?? a.meta.version] ?? {}).map(([path, c]) => ({ path, size: c.data.length, text: c.encoding === 'utf8' }));
    }
    case 'artifacts.readFile': {
      const a = arts[i.id]!;
      const c = a.files?.[i.version ?? a.meta.version]?.[i.path!];
      if (!c) throw new Error(`[not_found] ${i.path}`);
      return c;
    }
    case 'artifacts.writeFiles': {
      const a = arts[i.id]!;
      if (i.baseVersion !== undefined && i.baseVersion !== a.meta.version) throw new Error(`[conflict] changed (now v${a.meta.version})`);
      const set = { ...a.files![a.meta.version]! };
      for (const d of i.deletes ?? []) delete set[d];
      for (const f of i.files ?? []) set[f.path] = { encoding: f.encoding, data: f.data };
      const v = writeSet(a, set, i.entry ?? a.meta.entry, 'user', i.note);
      queueMicrotask(() => emit('artifacts.changed', { id: i.id, change: 'saved', version: v, author: 'user' }));
      return a.meta;
    }
    case 'artifacts.restore': {
      const a = arts[i.id]!;
      if (i.baseVersion !== undefined && i.baseVersion !== a.meta.version) throw new Error(`[conflict] changed (now v${a.meta.version})`);
      if (!a.files) {
        const v = a.meta.version + 1;
        a.snapshots[v] = a.snapshots[i.version!]!;
        a.versions = [{ version: v, ts: now, author: 'user', note: `Restored v${i.version}` }, ...a.versions];
        a.meta = { ...a.meta, version: v };
        queueMicrotask(() => emit('artifacts.changed', { id: i.id, change: 'saved', version: v, author: 'user' }));
        return a.meta;
      }
      const v = writeSet(a, { ...(a.files?.[i.version!] ?? {}) }, a.meta.entry, 'user', `Restored v${i.version}`);
      queueMicrotask(() => emit('artifacts.changed', { id: i.id, change: 'saved', version: v, author: 'user' }));
      return a.meta;
    }
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
}
const invoke = vi.fn(invokeAll);

const calls = (command: string) =>
  invoke.mock.calls.filter((c) => c[0] === command).map((c) => c[1] as Record<string, unknown>);

beforeEach(() => {
  seed();
  saveError = null;
  listError = null;
  serveUrls = false;
  web.on = false;
  listeners = new Map();
  const bridge: OideBridge = {
    invoke: invoke as unknown as OideBridge['invoke'],
    on: ((event: string, fn: (p: unknown) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return () => listeners.get(event)!.delete(fn);
    }) as OideBridge['on'],
    platform: 'win32',
  };
  installFallbackBridge(bridge);
  invoke.mockClear();
  useProjects.setState({
    list: [Project.parse({ id: 'oide', name: 'oide', path: '/code/oide', trusted: true, createdAt: now })],
    loaded: true,
  });
  useScope.setState({ scope: 'all' });
  useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
  useAgents.setState({
    byId: {
      'ag-fix': AgentSummary.parse({
        id: 'ag-fix',
        projectId: 'oide',
        title: 'Retry policy',
        status: 'running',
        mode: 'auto',
        model: 'opus',
        branch: 'b',
        worktreePath: '/w',
        contextUsed: 0,
        contextWindow: 200_000,
        subagents: [],
        createdAt: now,
        updatedAt: now,
      }),
    },
    order: ['ag-fix'],
    loaded: true,
  });
  useUi.setState({ toasts: [] });
  useArtifactDrafts.getState().reset();
  usePreviewDrafts.getState().reset();
  // These tests edit the source: the content pane remembers Code (a fresh session opens on Preview).
  useArtifactFeedback.getState().reset();
  localStorage.removeItem(PREVIEW_SIZE_KEY);
  localStorage.removeItem(COMPARE_LAYOUT_KEY);
  usePreviewSizes.setState({ byArtifact: {}, compareLayout: 'side' });
  useArtifactFeedback.setState({ view: 'code' });
  const slot = document.createElement('div');
  document.body.appendChild(slot);
  useUi.getState().setHeaderSlot('actions', slot);
});

afterEach(() => {
  cleanup();
  useUi.getState().setHeaderSlot('actions', null);
  document.body.innerHTML = '';
});

async function openArtifact(title: RegExp) {
  render(<ArtifactsScreen />);
  const card = await screen.findByRole('button', { name: title });
  fireEvent.click(card);
  fireEvent.doubleClick(card);
  return screen.findByRole('region', { name: /\(open\)/ });
}

describe('Doc editor', () => {
  it('edits Markdown with a live preview and saves version 2 from the version it started on', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    const editor = (await within(viewer).findByLabelText(
      'Source of Webhook retry design',
    )) as HTMLTextAreaElement;
    expect(editor.value).toBe('# Retry\n\nBackoff');
    expect(within(viewer).getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);

    fireEvent.change(editor, { target: { value: '# Retry\n\nBackoff with **jitter**' } });
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    // Preview renders the unsaved draft live (sanitised Markdown), in the same pane.
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Preview' }));
    expect(within(viewer).queryByLabelText('Source of Webhook retry design')).toBeNull();
    expect(
      within(viewer).getByRole('region', { name: 'Preview of Webhook retry design' }).querySelector('strong')
        ?.textContent,
    ).toBe('jitter');
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    const again = (await within(viewer).findByLabelText('Source of Webhook retry design')) as HTMLTextAreaElement;
    expect(again.value).toBe('# Retry\n\nBackoff with **jitter**');

    fireEvent.keyDown(again, { key: 's', ctrlKey: true });
    await waitFor(() => expect(within(viewer).getByText(/Doc · oide · in the repo · v2/)).toBeTruthy());
    expect(calls('artifacts.save')).toEqual([
      { id: 'a-doc', content: '# Retry\n\nBackoff with **jitter**', note: 'Edited by you', baseVersion: 1 },
    ]);
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    // Our own save coming back as artifacts.changed is not announced as someone else's.
    await waitFor(() => expect(calls('artifacts.get').length).toBeGreaterThan(1));
    expect(within(viewer).queryByText(/Updated by/)).toBeNull();
  });

  it('loads an agent write when there are no unsaved edits and says who wrote it', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    await within(viewer).findByLabelText('Source of Webhook retry design');
    agentWrites('a-doc', '# Retry\n\nExponential backoff, 5 attempts');
    await waitFor(() =>
      expect(
        (within(viewer).getByLabelText('Source of Webhook retry design') as HTMLTextAreaElement).value,
      ).toContain('5 attempts'),
    );
    const notice = within(viewer).getByRole('status');
    expect(notice.textContent).toMatch(/Updated by Retry policy agent · v2/);
    expect(within(viewer).getByText(/Doc · oide · in the repo · v2/)).toBeTruthy();

    // "See changes" compares v1 with v2.
    fireEvent.click(within(notice).getByRole('button', { name: 'See changes' }));
    await waitFor(() => expect(screen.getByTestId('diff-original').textContent).toBe('# Retry\n\nBackoff'));
    expect(screen.getByTestId('diff-modified').textContent).toContain('5 attempts');
  });

  it('keeps unsaved edits and shows a conflict banner when an agent writes meanwhile', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    const editor = (await within(viewer).findByLabelText(
      'Source of Webhook retry design',
    )) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'my edit' } });
    agentWrites('a-doc', 'agent edit');

    const banner = await within(viewer).findByRole('alert');
    expect(banner.textContent).toMatch(/Retry policy agent saved v2 while you were editing/);
    expect(
      (within(viewer).getByLabelText('Source of Webhook retry design') as HTMLTextAreaElement).value,
    ).toBe('my edit');
    expect(within(viewer).getByText(/v1$/)).toBeTruthy();

    // Compare theirs with mine.
    fireEvent.click(within(banner).getByRole('button', { name: 'Compare' }));
    await waitFor(() => expect(screen.getByTestId('diff-original').textContent).toBe('agent edit'));
    expect(screen.getByTestId('diff-modified').textContent).toBe('my edit');

    // Keep mine: saved on top of the agent's version.
    fireEvent.click(within(viewer).getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(calls('artifacts.save')).toHaveLength(1));
    expect(calls('artifacts.save')[0]).toMatchObject({
      content: 'my edit',
      baseVersion: 2,
      note: 'Edited by you over v2',
    });
    await waitFor(() => expect(within(viewer).queryByRole('alert')).toBeNull());
    expect(arts['a-doc']!.meta.version).toBe(3);
  });

  it('Use theirs discards the draft and loads the agent version', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Webhook retry design'), {
      target: { value: 'my edit' },
    });
    agentWrites('a-doc', 'agent edit');
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Use theirs' }));
    expect(
      (within(viewer).getByLabelText('Source of Webhook retry design') as HTMLTextAreaElement).value,
    ).toBe('agent edit');
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    expect(calls('artifacts.save')).toEqual([]);
  });

  it('a save refused with conflict (no event seen yet) turns into the banner', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Webhook retry design'), {
      target: { value: 'mine' },
    });
    // The agent's write landed in main but its event has not arrived.
    const a = arts['a-doc']!;
    a.snapshots[2] = 'theirs';
    a.versions = [{ version: 2, ts: now, author: 'agent:ag-fix' }, ...a.versions];
    a.meta = { ...a.meta, version: 2 };
    fireEvent.click(within(viewer).getByRole('button', { name: 'Save' }));
    const banner = await within(viewer).findByRole('alert');
    expect(banner.textContent).toMatch(/saved v2 while you were editing/);
    expect(arts['a-doc']!.meta.version).toBe(2);
  });
});

describe('Whiteboard editor', () => {
  it('counts only real scene changes as edits and saves Excalidraw JSON', async () => {
    const viewer = await openArtifact(/Session lifecycle/);
    await within(viewer).findByTestId('whiteboard');
    expect(within(viewer).getByRole('radio', { name: 'Board' }).getAttribute('aria-checked')).toBe('true');
    expect(within(viewer).queryByRole('radio', { name: 'Code' })).toBeNull();
    fireEvent.click(within(viewer).getByRole('button', { name: 'stub: loaded' }));
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();

    fireEvent.click(within(viewer).getByRole('button', { name: 'stub: draw' }));
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls('artifacts.save')).toHaveLength(1));
    expect(JSON.parse(String(calls('artifacts.save')[0]!.content))).toEqual({
      type: 'excalidraw',
      elements: [{ id: 'new' }],
    });
    await waitFor(() => expect(within(viewer).queryByText('Unsaved changes')).toBeNull());
  });

  it('reloads the board when an agent writes and there are no edits', async () => {
    const viewer = await openArtifact(/Session lifecycle/);
    fireEvent.click(await within(viewer).findByRole('button', { name: 'stub: loaded' }));
    const next = JSON.stringify({ type: 'excalidraw', elements: [{ id: 'from-agent' }] });
    agentWrites('a-board', next);
    await waitFor(() => expect(within(viewer).getByTestId('whiteboard-loaded').textContent).toBe(next));
    expect(within(viewer).getByRole('status').textContent).toMatch(/Updated by Retry policy agent/);
  });
});

describe('Unsaved edits survive leaving the screen', () => {
  const draftsOf = () => useArtifactDrafts.getState().drafts;

  async function typeAndLeave(text: string) {
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Webhook retry design'), { target: { value: text } });
    expect(draftsOf()['a-doc']).toMatchObject({ baseVersion: 1, draft: text });
    // Another screen replaces this one (left rail, Ctrl+K, a toast action).
    cleanup();
    expect(draftsOf()['a-doc']?.draft).toBe(text);
  }

  async function comeBack() {
    render(<ArtifactsScreen />);
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    return viewer;
  }

  it('reopens the artifact with the typed text and the Unsaved changes badge', async () => {
    await typeAndLeave('# Retry\n\nhalf-written');
    const viewer = await comeBack();
    expect(((await within(viewer).findByLabelText('Source of Webhook retry design')) as HTMLTextAreaElement).value).toBe('# Retry\n\nhalf-written');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    expect(within(viewer).getByText(/Doc · oide · in the repo · v1/)).toBeTruthy();
    // A save from the resumed editor is based on the version the edit started from, and clears the draft.
    fireEvent.click(within(viewer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(viewer).getByText(/Doc · oide · in the repo · v2/)).toBeTruthy());
    expect(calls('artifacts.save')).toEqual([{ id: 'a-doc', content: '# Retry\n\nhalf-written', note: 'Edited by you', baseVersion: 1 }]);
    await waitFor(() => expect(draftsOf()['a-doc']).toBeUndefined());
    await waitFor(() => expect(within(viewer).queryByText('Unsaved changes')).toBeNull());
  });

  it('marks the artifact in the grid when the route points at another one (no auto-open)', async () => {
    await typeAndLeave('draft text');
    // Coming back to the grid with the route on another artifact: marker on the card, no auto-open.
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-board' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const card = await screen.findByRole('button', { name: /Webhook retry design/ });
    expect(within(card).getByText('Unsaved')).toBeTruthy();
    expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull();
  });

  const viaRail = () => useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
  const viewerOpen = () => screen.queryByRole('region', { name: /\(open\)/ });
  const gridCard = async (title: RegExp) => within(await screen.findByRole('tabpanel', { name: 'Artifacts' })).findByRole('button', { name: title });

  it('reopens the open artifact when the rail (no artifact in the route) brings the screen back', async () => {
    await typeAndLeave('half-written');
    viaRail();
    const viewer = await comeBack();
    expect(((await within(viewer).findByLabelText('Source of Webhook retry design')) as HTMLTextAreaElement).value).toBe('half-written');
    // Reopening is a step after the grid: Back from it shows the grid with the card selected.
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', open: true } });
    expect(useRouter.getState().back.at(-1)).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc' } });
  });

  it('Keep as draft goes back to the grid with the draft kept, and the grid stays browsable', async () => {
    await typeAndLeave('draft text');
    viaRail();
    const viewer = await comeBack();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    const confirm = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    expect(within(confirm).getByRole('button', { name: 'Keep editing' })).toBeTruthy();
    expect(within(confirm).getByRole('button', { name: 'Discard' })).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep as draft' }));
    await waitFor(() => expect(viewerOpen()).toBeNull());
    expect(draftsOf()['a-doc']?.draft).toBe('draft text');
    expect(within(await gridCard(/Webhook retry design/)).getByText('Unsaved')).toBeTruthy();
    // Leaving and coming back by the rail lands on the grid, not in the editor again.
    cleanup();
    viaRail();
    render(<ArtifactsScreen />);
    const card = await gridCard(/Webhook retry design/);
    expect(within(card).getByText('Unsaved')).toBeTruthy();
    expect(viewerOpen()).toBeNull();
    // The badge is the way back: the card opens the editor with the kept text.
    fireEvent.click(card);
    fireEvent.doubleClick(card);
    const again = await screen.findByRole('region', { name: /\(open\)/ });
    expect(((await within(again).findByLabelText('Source of Webhook retry design')) as HTMLTextAreaElement).value).toBe('draft text');
  });

  it('a Viewer without edits closes straight away, with no Keep as draft', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    await waitFor(() => expect(viewerOpen()).toBeNull());
    expect(screen.queryByRole('button', { name: 'Keep as draft' })).toBeNull();
  });

  it('keeps every draft when the first load of the list fails, and resumes once it works', async () => {
    await typeAndLeave('draft text');
    listError = 'disk is busy';
    render(<ArtifactsScreen />);
    await waitFor(() => expect(calls('artifacts.list').length).toBeGreaterThan(0));
    await act(async () => {
      await Promise.resolve();
    });
    expect(draftsOf()['a-doc']?.draft).toBe('draft text');
    expect(viewerOpen()).toBeNull();
    // A later successful load: the draft is still there and the route's artifact reopens with it.
    listError = null;
    emit('artifacts.changed', { id: 'a-doc', change: 'saved', version: 1, author: 'user' });
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    expect(((await within(viewer).findByLabelText('Source of Webhook retry design')) as HTMLTextAreaElement).value).toBe('draft text');
  });

  it('still drops the draft of an artifact that no longer exists', async () => {
    await typeAndLeave('draft text');
    delete arts['a-doc'];
    viaRail();
    render(<ArtifactsScreen />);
    await screen.findByRole('button', { name: /Session lifecycle/ });
    await waitFor(() => expect(draftsOf()['a-doc']).toBeUndefined());
  });

  it('drops a draft whose artifact now opens on another page, with a notice, instead of writing it to the wrong file', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Docs site'), { target: { value: '<h1>Home mine</h1>' } });
    expect(draftsOf()['a-site']).toMatchObject({ entry: 'index.html', draft: '<h1>Home mine</h1>' });
    cleanup();
    // An agent made about.html the page while the screen was away; the rail brings the screen back.
    const a = arts['a-site']!;
    writeSet(a, { ...a.files![1]! }, 'about.html', 'agent:ag-fix');
    viaRail();
    render(<ArtifactsScreen />);
    await screen.findByRole('button', { name: /Docs site/ });
    await waitFor(() => expect(draftsOf()['a-site']).toBeUndefined());
    expect(viewerOpen()).toBeNull();
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Docs site now opens on another page, so your unsaved edits to the old one were discarded.');
    expect(calls('artifacts.writeFiles')).toEqual([]);
  });

  it('does not remember an artifact whose Viewer was never shown when the route moves while one is open', async () => {
    // a-doc has a kept draft (Unsaved badge); the user then opens another artifact.
    await typeAndLeave('draft text');
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: 'a-board' } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const board = await gridCard(/Session lifecycle/);
    fireEvent.click(board);
    fireEvent.doubleClick(board);
    await screen.findByRole('region', { name: /\(open\)/ });
    // A toast action or Ctrl+K moves the route to a-doc: the Viewer closes, its editor was never shown.
    act(() => useRouter.getState().replace('artifacts', { artifactId: 'a-doc' }));
    await waitFor(() => expect(viewerOpen()).toBeNull());
    expect(useArtifactDrafts.getState().lastOpenId).toBeNull();
    // Back by the rail later: the grid, not a-doc's editor.
    cleanup();
    viaRail();
    render(<ArtifactsScreen />);
    expect(within(await gridCard(/Webhook retry design/)).getByText('Unsaved')).toBeTruthy();
    expect(viewerOpen()).toBeNull();
  });

  it('tells the user when a kept draft is dropped on reopening from the card because the page changed meanwhile', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Docs site'), { target: { value: '<h1>Home mine</h1>' } });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Keep as draft' }));
    await waitFor(() => expect(viewerOpen()).toBeNull());
    // While the grid is shown, an agent makes about.html the page.
    const a = arts['a-site']!;
    const v = writeSet(a, { ...a.files![a.meta.version]! }, 'about.html', 'agent:ag-fix');
    emit('artifacts.changed', { id: 'a-site', change: 'saved', version: v, author: 'agent:ag-fix' });
    const card = await gridCard(/Docs site/);
    fireEvent.click(card);
    fireEvent.doubleClick(card);
    await screen.findByRole('region', { name: /\(open\)/ });
    await waitFor(() => expect(draftsOf()['a-site']).toBeUndefined());
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Docs site now opens on another page, so your unsaved edits to the old one were discarded.');
    expect(calls('artifacts.writeFiles')).toEqual([]);
  });

  it('Back to an open artifact with unsaved edits shows it once, with the edits', async () => {
    // The app's screen switch, reduced to Artifacts and a stand-in for any other screen.
    function Routed() {
      const id = useRouter((s) => s.route.screen);
      return id === 'artifacts' ? <ArtifactsScreen /> : <div data-testid={`screen-${id}`} />;
    }
    render(<Routed />);
    const card = await gridCard(/Webhook retry design/);
    fireEvent.click(card);
    fireEvent.doubleClick(card);
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    fireEvent.change(await within(viewer).findByLabelText('Source of Webhook retry design'), { target: { value: 'half-written' } });
    // Its Agent panel opens an agent in Focus.
    act(() => useRouter.getState().navigate('focus', { agentId: 'ag-1' }));
    await screen.findByTestId('screen-focus');
    const steps = useRouter.getState().back.length;

    act(() => useRouter.getState().goBack());
    const again = await screen.findByRole('region', { name: /\(open\)/ });
    expect(((await within(again).findByLabelText('Source of Webhook retry design')) as HTMLTextAreaElement).value).toBe('half-written');
    expect(screen.getAllByRole('region', { name: /\(open\)/ })).toHaveLength(1);
    // The draft resume adds no second step for the same Viewer.
    expect(useRouter.getState().back.length).toBe(steps - 1);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc', open: true } });

    // Back from it: the grid, the edits kept as a draft (the card says Unsaved).
    act(() => useRouter.getState().goBack());
    await waitFor(() => expect(viewerOpen()).toBeNull());
    expect(draftsOf()['a-doc']?.draft).toBe('half-written');
    expect(within(await gridCard(/Webhook retry design/)).getByText('Unsaved')).toBeTruthy();

    // Away and Back to that grid step: still the grid (no reopen that would drop the Forward steps).
    act(() => useRouter.getState().navigate('wall'));
    await screen.findByTestId('screen-wall');
    act(() => useRouter.getState().goBack());
    expect(within(await gridCard(/Webhook retry design/)).getByText('Unsaved')).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(viewerOpen()).toBeNull();
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'a-doc' } });
    expect(useRouter.getState().forward).toEqual([{ screen: 'wall', params: {} }]);
  });

  it('Discard clears the stored draft', async () => {
    await typeAndLeave('draft text');
    const viewer = await comeBack();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull());
    expect(draftsOf()['a-doc']).toBeUndefined();
    cleanup();
    render(<ArtifactsScreen />);
    await screen.findByRole('button', { name: /Webhook retry design/ });
    expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull();
  });

  it('Use theirs clears the stored draft', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Webhook retry design'), { target: { value: 'my edit' } });
    agentWrites('a-doc', 'agent edit');
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Use theirs' }));
    await waitFor(() => expect(draftsOf()['a-doc']).toBeUndefined());
  });

  it('a draft whose artifact moved on while away comes back as the conflict banner, not lost', async () => {
    await typeAndLeave('my edit');
    agentWrites('a-doc', 'agent edit');
    const viewer = await comeBack();
    const banner = await within(viewer).findByRole('alert');
    expect(banner.textContent).toMatch(/Retry policy agent saved v2 while you were editing/);
    expect((within(viewer).getByLabelText('Source of Webhook retry design') as HTMLTextAreaElement).value).toBe('my edit');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(calls('artifacts.save')[0]).toMatchObject({ content: 'my edit', baseVersion: 2 }));
    await waitFor(() => expect(draftsOf()['a-doc']).toBeUndefined());
  });

  it('keeps a whiteboard with a changed scene and restores it as edited', async () => {
    const viewer = await openArtifact(/Session lifecycle/);
    fireEvent.click(await within(viewer).findByRole('button', { name: 'stub: loaded' }));
    expect(draftsOf()['a-board']).toBeUndefined();
    fireEvent.click(within(viewer).getByRole('button', { name: 'stub: draw' }));
    await waitFor(() => expect(draftsOf()['a-board']).toBeDefined());
    cleanup();
    const back = await comeBack();
    expect(within(back).getByText('Unsaved changes')).toBeTruthy();
    // Loading the stored scene again is not a new baseline: still unsaved.
    fireEvent.click(await within(back).findByRole('button', { name: 'stub: loaded' }));
    expect(within(back).getByText('Unsaved changes')).toBeTruthy();
  });
});

describe('Rename, delete and compare', () => {
  it('renames from the detail pane', async () => {
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Webhook retry design/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Webhook retry design' }));
    const dialog = await screen.findByRole('dialog', { name: /Rename Webhook retry design/ });
    const field = within(dialog).getByLabelText('Title');
    fireEvent.change(field, { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    expect(within(dialog).getByText('Give it a title.')).toBeTruthy();
    expect(calls('artifacts.rename')).toEqual([]);

    fireEvent.change(field, { target: { value: 'Retry policy' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await screen.findByRole('heading', { name: 'Retry policy', level: 2 });
    expect(calls('artifacts.rename')).toEqual([{ id: 'a-doc', title: 'Retry policy' }]);
  });

  it('deletes after a confirm, from the open viewer', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Webhook retry design' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Webhook retry design?' });
    expect(dialog.textContent).toMatch(/Copies you committed stay in git history/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(calls('artifacts.delete')).toEqual([]);

    fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Webhook retry design' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Delete/ }));
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Delete Webhook retry design?' })).getByRole(
        'button',
        { name: 'Delete' },
      ),
    );
    await waitFor(() => expect(calls('artifacts.delete')).toEqual([{ id: 'a-doc' }]));
    await waitFor(() => expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull());
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Deleted Webhook retry design');
  });

  it('a design exports from More actions: PNG at the Preview size, full page, PDF, copy, save files', async () => {
    const viewer = await openArtifact(/Docs site/);
    const more = () => fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Docs site' }));
    more();
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items.slice(0, 6)).toEqual(['Export PNG1280 × 800', 'Export PNG at 2×2560 × 1600', 'Export full page PNG', 'Export PDF', 'Copy as image', 'Save files to a folder…']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Export PNG1280/ }));
    // "Exporting…" at once (the render can take seconds), gone when it is done.
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Exporting Docs site as PNG…');
    await waitFor(() => expect(calls('artifacts.export')).toEqual([{ id: 'a-site', format: 'png', width: 1280, height: 800 }]));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toContain('Saved docs-site.png'));
    expect(useUi.getState().toasts.map((t) => t.message)).not.toContain('Exporting Docs site as PNG…');
    // The done toast opens the folder: main shows the file it wrote.
    const done = useUi.getState().toasts.find((t) => t.message === 'Saved docs-site.png')!;
    expect(done.action?.label).toBe('Show in folder');
    done.action!.run();
    await waitFor(() => expect(calls('artifacts.revealExport')).toEqual([{ path: '/out/docs-site.png' }]));

    more();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Export PNG at 2×/ }));
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Exporting Docs site as PNG at 2×…');
    await waitFor(() => expect(calls('artifacts.export')[1]).toEqual({ id: 'a-site', format: 'png', width: 1280, height: 800, scale: 2 }));

    more();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Save files to a folder/ }));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toContain('Saved 4 files of Docs site to docs-site (2)'));
    more();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Copy as image/ }));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toContain('Copied Docs site as an image'));
    more();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Export PDF/ }));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toContain("Couldn't export Docs site: The page did not load (error -2)."));
    expect(calls('artifacts.export').map((c) => c.format)).toEqual(['png', 'png', 'files', 'clipboard', 'pdf']);
    expect(calls('artifacts.export')[4]).toMatchObject({ fullPage: true });
  });

  it('names unsaved edits before an export, and Save and export saves first', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Docs site'), { target: { value: '<h1>Home mine</h1>' } });
    const more = () => fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Docs site' }));
    more();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Export PDF/ }));
    const ask = await screen.findByRole('dialog', { name: 'Export without your unsaved changes?' });
    expect(ask.textContent).toMatch(/Exports v1, without your unsaved changes/);
    expect(calls('artifacts.export')).toEqual([]);
    // Cancel exports nothing; Export v1 exports the saved version as it is.
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(calls('artifacts.export')).toEqual([]);
    more();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Copy as image/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Export without your unsaved changes?' })).getByRole('button', { name: 'Export v1' }));
    await waitFor(() => expect(calls('artifacts.export').map((c) => c.format)).toEqual(['clipboard']));
    expect(calls('artifacts.writeFiles')).toEqual([]);

    more();
    fireEvent.click(await screen.findByRole('menuitem', { name: /Save files to a folder/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Export without your unsaved changes?' })).getByRole('button', { name: 'Save and export' }));
    await waitFor(() => expect(calls('artifacts.export').map((c) => c.format)).toEqual(['clipboard', 'files']));
    expect(calls('artifacts.writeFiles')).toEqual([expect.objectContaining({ id: 'a-site', files: [{ path: 'index.html', encoding: 'utf8', data: '<h1>Home mine</h1>' }] })]);
    await waitFor(() => expect(within(viewer).queryByText('Unsaved changes')).toBeNull());
  });

  it('Export video… opens its dialog and starts the video agent on the Wall', async () => {
    const viewer = await openArtifact(/Docs site/);
    const more = () => fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Docs site' }));
    more();
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items.slice(0, 7)).toEqual(['Export PNG1280 × 800', 'Export PNG at 2×2560 × 1600', 'Export full page PNG', 'Export PDF', 'Copy as image', 'Save files to a folder…', 'Export video…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export video…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export video' });
    const make = within(dialog).getByRole('button', { name: 'Make video' }) as HTMLButtonElement;
    expect(make.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Give a rundown of all the features the app has' } });
    fireEvent.click(make);
    await waitFor(() => expect(calls('artifacts.exportVideo')).toEqual([{ id: 'a-site', options: { goal: 'Give a rundown of all the features the app has', durationSec: 30, voice: null, aspect: '16:9' } }]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull());
    const started = useUi.getState().toasts.find((t) => t.message === 'Video of Docs site started on the Agents screen')!;
    // The design stays open and another video can start.
    expect(screen.getByRole('region', { name: /\(open\)/ })).toBe(viewer);
    more();
    expect((await screen.findByRole('menuitem', { name: 'Export video…' })).hasAttribute('disabled')).toBe(false);
    act(() => started.action!.run());
    expect(useRouter.getState().route).toMatchObject({ screen: 'focus', params: { agentId: 'ag-video' } });
  });

  it('Export video… of a Personal design asks which project the agent runs under, then starts it', async () => {
    const { projectId: _, ...personal } = arts['a-site']!.meta;
    arts['a-site']!.meta = { ...personal, location: 'app-data' };
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Docs site' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Export video…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export video' });
    expect(within(dialog).queryByLabelText('Run the agent under')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Show the docs' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make video' }));
    // Main answers needs_project: no error toast, the form stays and asks.
    const pick = (await within(dialog).findByLabelText('Run the agent under')) as HTMLSelectElement;
    expect(pick.value).toBe('oide');
    expect(useUi.getState().toasts.filter((t) => t.level === 'error')).toEqual([]);
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('Show the docs');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make video' }));
    await waitFor(() => expect(calls('artifacts.exportVideo').map((c) => c.projectId)).toEqual([undefined, 'oide']));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull());
    expect(useUi.getState().toasts.some((t) => t.message === 'Video of Docs site started on the Agents screen')).toBe(true);
  });

  it('Make video with unsaved edits asks first: Cancel keeps the form, Export v1, Save and export', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Docs site'), { target: { value: '<h1>Home mine</h1>' } });
    const start = async (goal: string) => {
      fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Docs site' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Export video…' }));
      const dialog = await screen.findByRole('dialog', { name: 'Export video' });
      fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: goal } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Make video' }));
      return screen.findByRole('dialog', { name: 'Export without your unsaved changes?' });
    };
    let ask = await start('First');
    expect(ask.textContent).toMatch(/Exports v1, without your unsaved changes/);
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(calls('artifacts.exportVideo')).toEqual([]);
    // The video dialog is still there, with the goal.
    const dialog = screen.getByRole('dialog', { name: 'Export video' });
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe('First');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make video' }));
    ask = await screen.findByRole('dialog', { name: 'Export without your unsaved changes?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Export v1' }));
    await waitFor(() => expect(calls('artifacts.exportVideo').map((c) => (c.options as { goal: string }).goal)).toEqual(['First']));
    expect(calls('artifacts.writeFiles')).toEqual([]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export video' })).toBeNull());

    ask = await start('Second');
    fireEvent.click(within(ask).getByRole('button', { name: 'Save and export' }));
    await waitFor(() => expect(calls('artifacts.exportVideo').map((c) => (c.options as { goal: string }).goal)).toEqual(['First', 'Second']));
    expect(calls('artifacts.writeFiles')).toEqual([expect.objectContaining({ id: 'a-site', files: [{ path: 'index.html', encoding: 'utf8', data: '<h1>Home mine</h1>' }] })]);
  });

  it('no Export video… for a whiteboard, a design with no files, or in web mode', async () => {
    const menu = async (title: string) => {
      useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
      const viewer = await openArtifact(new RegExp(title));
      fireEvent.click(within(viewer).getByRole('button', { name: `More actions for ${title}` }));
      const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
      cleanup();
      return items;
    };
    expect(await menu('Session lifecycle')).not.toContain('Export video…');
    arts['a-empty'] = {
      meta: meta('a-empty', 'Empty design', 'design', 0, { entry: 'index.html', fileCount: 0 }),
      versions: [],
      snapshots: { 0: '' },
      files: { 0: {} },
    };
    expect(await menu('Empty design')).not.toContain('Export video…');
    web.on = true;
    const items = await menu('Docs site');
    expect(items).toContain('Download PDF');
    expect(items).not.toContain('Export video…');
  });

  it('a doc offers no export', async () => {
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Webhook retry design' }));
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual(['Rename', 'Move to Personal…', 'Delete']);
  });

  it('compares two versions from History', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Webhook retry design/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    await waitFor(() =>
      expect(within(viewer).getByTestId('diff-original').textContent).toBe('# Retry\n\nBackoff'),
    );
    expect(within(viewer).getByTestId('diff-modified').textContent).toBe('# Retry\n\nv2 text');
    expect(calls('artifacts.readVersion')).toEqual([{ id: 'a-doc', version: 1 }]);
    // Swap the sides with the selects.
    fireEvent.change(within(viewer).getByLabelText('From'), { target: { value: '2' } });
    fireEvent.change(within(viewer).getByLabelText('To'), { target: { value: '1' } });
    expect(within(viewer).getByTestId('diff-original').textContent).toBe('# Retry\n\nv2 text');
  });
});

describe('Compare: Visual for designs', () => {
  /** Docs site gets a v2 saved by you (v1 is the Retry policy agent's). */
  const twoVersions = () => {
    const a = arts['a-site']!;
    writeSet(a, { ...SITE, 'index.html': { encoding: 'utf8', data: '<h1>Home, roomier</h1>' } }, 'index.html', 'user', 'Edited by you');
    serveUrls = true;
  };
  const openCompare = async () => {
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Docs site/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    return screen.findByRole('region', { name: /\(open\)/ });
  };
  const frameOf = (viewer: HTMLElement, version: number) =>
    waitFor(() => {
      const f = within(viewer).getByTitle(`Preview of Docs site, v${version}`) as HTMLIFrameElement;
      if (!f.getAttribute('src')) throw new Error('no URL yet');
      return f;
    });

  it("a design's Compare opens on Visual: two frames on the From and To versions' URLs, labelled; Code shows the diff", async () => {
    twoVersions();
    const viewer = await openCompare();
    const as = await within(viewer).findByRole('radiogroup', { name: 'Compare as' });
    expect(within(as).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true');
    expect((await frameOf(viewer, 1)).getAttribute('src')).toBe('oide-artifact://a-site/__oide/v/1/index.html');
    expect((await frameOf(viewer, 2)).getAttribute('src')).toBe('oide-artifact://a-site/__oide/v/2/index.html');
    expect(calls('artifacts.previewUrl')).toEqual(expect.arrayContaining([{ id: 'a-site', version: 1 }, { id: 'a-site', version: 2 }]));
    expect(within(viewer).getByTestId('compare-from').textContent).toContain('v1 · Retry policy agent');
    expect(within(viewer).getByTestId('compare-to').textContent).toContain('v2 · edited by you');
    expect(within(viewer).queryByTestId('diff')).toBeNull();
    // The From / To selects stay and change the frames.
    fireEvent.change(within(viewer).getByLabelText('From'), { target: { value: '2' } });
    fireEvent.change(within(viewer).getByLabelText('To'), { target: { value: '1' } });
    expect((await frameOf(viewer, 2)).closest('[data-testid="compare-from"]')).toBeTruthy();

    fireEvent.click(within(as).getByRole('radio', { name: 'Code' }));
    await waitFor(() => expect(within(viewer).getByTestId('diff-original').textContent).toBe('<h1>Home, roomier</h1>'));
    expect(within(viewer).getByTestId('diff-modified').textContent).toBe(SITE['index.html']!.data);
    expect(within(viewer).queryByTitle(/Preview of Docs site, v/)).toBeNull();
  });

  it('Overlay stacks the two with a divider that ← / → move by 5%', async () => {
    twoVersions();
    const viewer = await openCompare();
    await frameOf(viewer, 1);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Overlay' }));
    const divider = within(viewer).getByRole('slider', { name: 'Overlay divider' });
    expect(divider.getAttribute('aria-valuenow')).toBe('50');
    const from = within(viewer).getByTestId('compare-from');
    expect(from.style.clipPath).toBe('inset(0px 50% 0px 0px)');
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(divider.getAttribute('aria-valuenow')).toBe('55');
    expect(from.style.clipPath).toBe('inset(0px 45% 0px 0px)');
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    fireEvent.keyDown(divider, { key: 'ArrowLeft' });
    expect(divider.getAttribute('aria-valuenow')).toBe('45');
    fireEvent.keyDown(divider, { key: 'End' });
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(divider.getAttribute('aria-valuenow')).toBe('100');
    // The labels name both versions; the frames did not reload (same elements, same URLs).
    expect(viewer.textContent).toContain('v1 · Retry policy agent');
    expect(viewer.textContent).toContain('v2 · edited by you');
    expect(calls('artifacts.previewUrl').filter((c) => c.version !== undefined)).toHaveLength(2);
  });

  it('has the Size switch in its toolbar: a size changes both frames without leaving Compare', async () => {
    twoVersions();
    const viewer = await openCompare();
    const a = await frameOf(viewer, 1);
    const b = await frameOf(viewer, 2);
    const sizes = within(viewer).getByRole('radiogroup', { name: 'Size' });
    expect(within(sizes).getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(sizes).getByRole('radio', { name: 'Mobile 390' }));
    expect(a.style.width).toBe('390px');
    expect(b.style.width).toBe('390px');
    expect(within(viewer).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Landscape' }));
    expect(a.style.width).toBe('844px');
    expect(usePreviewSizes.getState().byArtifact['a-site']).toEqual({ size: 'mobile', landscape: true });
    // Code has no frames: no Size.
    fireEvent.click(within(within(viewer).getByRole('radiogroup', { name: 'Compare as' })).getByRole('radio', { name: 'Code' }));
    expect(within(viewer).queryByRole('radiogroup', { name: 'Size' })).toBeNull();
  });

  it('remembers Side by side or Overlay, across reopening and a restart', async () => {
    twoVersions();
    const viewer = await openCompare();
    await frameOf(viewer, 1);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Overlay' }));
    expect(localStorage.getItem(COMPARE_LAYOUT_KEY)).toBe('"overlay"');
    expect(readCompareLayout()).toBe('overlay');
    const as = within(viewer).getByRole('radiogroup', { name: 'Compare as' });
    fireEvent.click(within(as).getByRole('radio', { name: 'Code' }));
    fireEvent.click(within(as).getByRole('radio', { name: 'Visual' }));
    expect(within(viewer).getByRole('radio', { name: 'Overlay' }).getAttribute('aria-checked')).toBe('true');
    expect(within(viewer).getByRole('slider', { name: 'Overlay divider' })).toBeTruthy();
  });

  it('syncs scroll: a frame that scrolls moves the other one; a frame that loads joins at that offset', async () => {
    twoVersions();
    const viewer = await openCompare();
    const a = (await frameOf(viewer, 1)).contentWindow!;
    const b = (await frameOf(viewer, 2)).contentWindow!;
    const toA = vi.spyOn(a, 'postMessage');
    const toB = vi.spyOn(b, 'postMessage');
    const from = (source: Window, data: unknown) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
    from(a, { type: 'oide-picker-ready', page: 'index.html' });
    expect(toA).toHaveBeenCalledWith({ type: 'oide-scroll-sync', on: true }, '*');
    from(a, { type: 'oide-scroll', x: 0, y: 420 });
    expect(toB).toHaveBeenLastCalledWith({ type: 'oide-scroll-to', x: 0, y: 420 }, '*');
    from(b, { type: 'oide-picker-ready', page: 'index.html' });
    expect(toB).toHaveBeenCalledWith({ type: 'oide-scroll-sync', on: true }, '*');
    expect(toB).toHaveBeenLastCalledWith({ type: 'oide-scroll-to', x: 0, y: 420 }, '*');
    // Untrusted input: a malformed message, or one from another window, moves nothing.
    toA.mockClear();
    from(b, { type: 'oide-scroll', x: 0, y: -5 });
    from(window, { type: 'oide-scroll', x: 0, y: 10 });
    expect(toA).not.toHaveBeenCalled();
  });

  it('offers your unsaved changes only in Code (Visual compares saved versions)', async () => {
    twoVersions();
    const viewer = await openArtifact(/Docs site/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Docs site'), { target: { value: '<h1>Mine</h1>' } });
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Compare' }));
    const as = await within(viewer).findByRole('radiogroup', { name: 'Compare as' });
    expect(within(as).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true');
    const optionsOf = (label: string) => Array.from((within(viewer).getByLabelText(label) as HTMLSelectElement).options).map((o) => o.textContent);
    expect(optionsOf('To').some((o) => o === 'Your unsaved changes')).toBe(false);
    expect((within(viewer).getByLabelText('To') as HTMLSelectElement).value).toBe('2');
    fireEvent.click(within(as).getByRole('radio', { name: 'Code' }));
    expect(optionsOf('To')).toContain('Your unsaved changes');
  });

  it('opens on Code when asked to compare your unsaved changes (the conflict banner)', async () => {
    serveUrls = true;
    const viewer = await openArtifact(/Docs site/);
    fireEvent.change(await within(viewer).findByLabelText('Source of Docs site'), { target: { value: '<h1>Mine</h1>' } });
    agentWritesFiles('a-site', { 'index.html': '<h1>Theirs</h1>' });
    fireEvent.click(within(await within(viewer).findByRole('alert')).getByRole('button', { name: 'Compare' }));
    await waitFor(() => expect(within(viewer).getByTestId('diff-modified').textContent).toBe('<h1>Mine</h1>'));
    expect(within(within(viewer).getByRole('radiogroup', { name: 'Compare as' })).getByRole('radio', { name: 'Code' }).getAttribute('aria-checked')).toBe('true');
  });

  it("docs and whiteboards keep today's Compare: the diff, no Visual switch", async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    agentWrites('a-board', JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'x' }], appState: {} }));
    serveUrls = true;
    render(<ArtifactsScreen />);
    for (const title of [/Webhook retry design/, /Session lifecycle/]) {
      fireEvent.click(await screen.findByRole('button', { name: title }));
      fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
      const viewer = await screen.findByRole('region', { name: /\(open\)/ });
      await within(viewer).findByTestId('diff');
      expect(within(viewer).queryByRole('radiogroup', { name: 'Compare as' })).toBeNull();
      expect(within(viewer).queryByRole('slider')).toBeNull();
      expect(viewer.querySelector('iframe')).toBeNull();
      fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
      await waitFor(() => expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull());
    }
    expect(calls('artifacts.previewUrl').filter((c) => c.version !== undefined)).toEqual([]);
  });
});

describe('History in the open view', () => {
  let detach = () => {};
  beforeEach(() => {
    detach = keymap.attach(window);
  });
  afterEach(() => detach());

  it('shows a past version full size, steps with , / ., and restores it as a new version the editor starts from', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    const rail = within(viewer).getByRole('navigation', { name: 'Versions' });
    // Opens on the newest past version, full size.
    expect(within(rail).getByRole('button', { name: /^v1 ·/ }).getAttribute('aria-current')).toBe('true');
    const shown = within(viewer).getByTestId('history-version');
    await waitFor(() => expect(shown.textContent).toContain('Backoff'));
    expect(calls('artifacts.readVersion')).toEqual([{ id: 'a-doc', version: 1 }]);
    // . is newer: the current version says so and offers no Restore.
    fireEvent.keyDown(window, { key: '.' });
    await waitFor(() => expect(shown.textContent).toContain('v2 text'));
    expect(within(viewer).getByText('Current version')).toBeTruthy();
    expect(within(viewer).queryByRole('button', { name: /^Restore/ })).toBeNull();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Older version' }));
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Restore v1' }));
    await waitFor(() => expect(calls('artifacts.restore')).toEqual([{ id: 'a-doc', version: 1, baseVersion: 2 }]));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toContain('Restored v1 as v3'));
    // The new current version is shown; the editor starts from it, not announced as someone else's.
    await waitFor(() => expect(within(rail).getByRole('button', { name: /^v3 ·/ }).getAttribute('aria-current')).toBe('true'));
    expect(within(viewer).queryByText(/Updated by/)).toBeNull();
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    expect(((await within(viewer).findByLabelText('Source of Webhook retry design')) as HTMLTextAreaElement).value).toBe('# Retry\n\nBackoff');
  });

  it("a design's past version renders full size from its read-only snapshot at the Preview's Size, and Restore brings back every file", async () => {
    agentWritesFiles('a-site', { 'site.css': 'h1{color:blue}', 'index.html': '<h1>Home v2</h1>' });
    serveUrls = true;
    usePreviewSizes.getState().setSizing('a-site', { size: 'mobile' });
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    const frameOf = (version: number) =>
      waitFor(() => {
        const f = within(within(viewer).getByTestId('history-version')).getByTitle(`Preview of Docs site, v${version}`) as HTMLIFrameElement;
        if (!f.getAttribute('src')) throw new Error('no URL yet');
        return f;
      });
    const past = await frameOf(1);
    expect(past.getAttribute('src')).toBe('oide-artifact://a-site/__oide/v/1/index.html');
    expect(calls('artifacts.previewUrl')).toContainEqual({ id: 'a-site', version: 1 });
    // Laid out at the Preview's Size (Mobile 390), like the Preview.
    expect(past.style.width).toBe('390px');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Restore v1' }));
    await waitFor(() => expect(calls('artifacts.restore')).toEqual([{ id: 'a-site', version: 1, baseVersion: 2 }]));
    // The whole snapshot came back (site.css too), not only the entry's text.
    expect(arts['a-site']!.files![3]).toEqual(SITE);
    expect(calls('artifacts.writeFiles')).toEqual([]);
    // The new current version is shown from the live URL.
    expect((await frameOf(3)).getAttribute('src')).toBe('oide-artifact://a-site/index.html');
  });

  it('Compare with current opens Compare on that version; Restore waits for unsaved edits', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    fireEvent.change(await within(viewer).findByLabelText('Source of Webhook retry design'), { target: { value: 'mine' } });
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    const restore = await within(viewer).findByRole('button', { name: 'Restore v1' });
    expect((restore as HTMLButtonElement).disabled).toBe(true);
    expect(restore.getAttribute('title')).toMatch(/Save or discard your changes first/);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Compare with current' }));
    await waitFor(() => expect(within(viewer).getByTestId('diff-original').textContent).toBe('# Retry\n\nBackoff'));
    expect(within(viewer).getByTestId('diff-modified').textContent).toBe('# Retry\n\nv2 text');
    expect(calls('artifacts.restore')).toEqual([]);
  });

  it('whiteboards have History too', async () => {
    const viewer = await openArtifact(/Session lifecycle/);
    expect(within(viewer).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Board', 'History', 'Compare']);
  });
});

describe('Versions that are no longer kept (Settings › Artifacts keeps the newest N, ADR 0051)', () => {
  /** The doc at v8 keeping its newest 5: v4–v8 are listed, v1–v3 were pruned. */
  function pruned() {
    const a = arts['a-doc']!;
    a.snapshots = {};
    a.versions = [];
    for (let v = 4; v <= 8; v++) {
      a.snapshots[v] = `# Retry\n\nv${v} text`;
      a.versions.unshift({ version: v, ts: now, author: 'user' });
    }
    a.meta = { ...a.meta, version: 8 };
  }
  /** What the store answers for a pruned version (`checkKept`). */
  const gone = (v: number) => `[invalid_input] v${v} of Webhook retry design is no longer kept: oIDE keeps the newest 5 versions of each artifact.`;

  beforeEach(() => {
    useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {}, artifacts: { keepVersions: 5 } }) });
    invoke.mockImplementation(async (command: string, input: unknown) => {
      const i = input as { id: string; version?: number };
      if (command === 'artifacts.readVersion' && arts[i.id]!.snapshots[i.version!] === undefined) throw new Error(gone(i.version!));
      return invokeAll(command, input);
    });
  });
  afterEach(() => {
    useSettings.setState({ settings: null });
    invoke.mockImplementation(invokeAll);
  });

  it('History lists v8–v4 and ends with "Older versions are not kept", whose link opens Settings › Artifacts', async () => {
    pruned();
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    const rail = within(viewer).getByRole('navigation', { name: 'Versions' });
    expect(within(rail).getAllByRole('button', { name: /^v\d/ }).map((b) => b.getAttribute('data-version'))).toEqual(['8', '7', '6', '5', '4']);
    const note = within(rail).getByTestId('history-not-kept');
    expect(note.textContent).toBe('Older versions are not kept (Settings › Artifacts keeps the newest 5)');
    fireEvent.click(within(note).getByRole('button', { name: 'Settings › Artifacts' }));
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'artifacts' } });
  });

  it('History says nothing while every version is kept', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    const rail = within(viewer).getByRole('navigation', { name: 'Versions' });
    expect(within(rail).getAllByRole('button', { name: /^v\d/ })).toHaveLength(2);
    expect(within(rail).queryByTestId('history-not-kept')).toBeNull();
    expect(viewer.textContent).not.toMatch(/Older versions are not kept/);
  });

  it('the code diff pickers list only kept versions; a side pruned while open says so instead of an error', async () => {
    pruned();
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    fireEvent.click(within(within(viewer).getByRole('navigation', { name: 'Versions' })).getByRole('button', { name: /^v4 ·/ }));
    fireEvent.click(within(viewer).getByRole('button', { name: 'Compare with current' }));
    await waitFor(() => expect(within(viewer).getByTestId('diff-original').textContent).toBe('# Retry\n\nv4 text'));
    const optionsOf = (label: string) => Array.from((within(viewer).getByLabelText(label) as HTMLSelectElement).options).map((o) => [o.value, o.disabled]);
    const kept = ['8', '7', '6', '5', '4'].map((v) => [v, false]);
    expect(optionsOf('From')).toEqual(kept);
    expect(optionsOf('To')).toEqual(kept);

    // A save prunes v4 while it is on the From side.
    const a = arts['a-doc']!;
    delete a.snapshots[4];
    a.versions = a.versions.filter((v) => v.version !== 4);
    agentWrites('a-doc', '# Retry\n\nv9 text');
    const notice = await within(viewer).findByText(/v4 is no longer kept/);
    expect(notice.textContent).toBe('v4 is no longer kept: oIDE keeps the newest 5 versions of each artifact. Pick a kept version in From and To.');
    expect(within(viewer).queryByRole('alert')).toBeNull();
    expect(within(viewer).queryByTestId('diff')).toBeNull();
    // Offered: only kept versions; the gone side is shown, not pickable.
    expect(optionsOf('From')).toEqual([...['9', '8', '7', '6', '5'].map((v) => [v, false]), ['4', true]]);
    expect((within(viewer).getByLabelText('From') as HTMLSelectElement).value).toBe('4');
    expect(within(viewer).queryByRole('button', { name: /^Restore/ })).toBeNull();
    // Picking a kept version compares again.
    fireEvent.change(within(viewer).getByLabelText('From'), { target: { value: '6' } });
    await waitFor(() => expect(within(viewer).getByTestId('diff-original').textContent).toBe('# Retry\n\nv6 text'));
  });

  it("Visual compare's pickers list only a design's kept versions", async () => {
    const a = arts['a-site']!;
    for (let v = 2; v <= 8; v++) writeSet(a, { ...SITE, 'index.html': { encoding: 'utf8', data: `<h1>Home v${v}</h1>` } }, 'index.html', 'user');
    a.versions = a.versions.filter((v) => v.version >= 4);
    for (const v of [1, 2, 3]) delete a.snapshots[v];
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Docs site/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    expect(within(viewer).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true');
    for (const label of ['From', 'To']) {
      expect(Array.from((within(viewer).getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value)).toEqual(['8', '7', '6', '5', '4']);
    }
    expect(within(viewer).queryByText(/no longer kept/)).toBeNull();
  });

  it("a compare whose version the store no longer has shows the store's message, not an error", async () => {
    pruned();
    // The list still names v4, but its snapshot is gone (pruned after the list was read).
    delete arts['a-doc']!.snapshots[4];
    const viewer = await openArtifact(/Webhook retry design/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    fireEvent.click(within(within(viewer).getByRole('navigation', { name: 'Versions' })).getByRole('button', { name: /^v4 ·/ }));
    const shown = within(viewer).getByTestId('history-version');
    await waitFor(() => expect(within(shown).getByRole('status').textContent).toBe('v4 of Webhook retry design is no longer kept: oIDE keeps the newest 5 versions of each artifact.'));
    fireEvent.click(within(viewer).getByRole('button', { name: 'Compare with current' }));
    await within(viewer).findByText(/v4 of Webhook retry design is no longer kept/);
    expect(within(viewer).queryByRole('alert')).toBeNull();
  });
});

describe('Compare: swap, step, restore, and the code diff', () => {
  let detach = () => {};
  beforeEach(() => {
    detach = keymap.attach(window);
  });
  afterEach(() => detach());

  const openDocCompare = async () => {
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Webhook retry design/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    return screen.findByRole('region', { name: /\(open\)/ });
  };
  const sidesOf = (viewer: HTMLElement) => [(within(viewer).getByLabelText('From') as HTMLSelectElement).value, (within(viewer).getByLabelText('To') as HTMLSelectElement).value];

  it('swaps (⇄ or X), steps both sides (‹ › or , / .), and says when nothing changed or it is the same version', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openDocCompare();
    // v2 → v3 have the same text.
    expect(sidesOf(viewer)).toEqual(['2', '3']);
    await within(viewer).findByText(/These versions are identical/);
    expect(within(viewer).queryByTestId('diff')).toBeNull();
    fireEvent.keyDown(window, { key: ',' });
    expect(sidesOf(viewer)).toEqual(['1', '2']);
    await within(viewer).findByTestId('diff');
    // Already the oldest: , does nothing and ‹ is off.
    expect((within(viewer).getByRole('button', { name: 'Both one version older' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(window, { key: ',' });
    expect(sidesOf(viewer)).toEqual(['1', '2']);
    fireEvent.keyDown(window, { key: 'x' });
    expect(sidesOf(viewer)).toEqual(['2', '1']);
    expect(within(viewer).getByTestId('diff-original').textContent).toBe('# Retry\n\nv2 text');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Swap From and To' }));
    expect(sidesOf(viewer)).toEqual(['1', '2']);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Both one version newer' }));
    expect(sidesOf(viewer)).toEqual(['2', '3']);
    fireEvent.change(within(viewer).getByLabelText('From'), { target: { value: '3' } });
    expect(within(viewer).getAllByText(/Same version on both sides/).length).toBeGreaterThan(0);
    expect(within(viewer).queryByText(/Comparing v3 with v3/)).toBeNull();
    expect(within(viewer).queryByTestId('diff')).toBeNull();
  });

  it('restores the past side from Compare, then shows what the restore changed', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openDocCompare();
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Restore v1' }));
    await waitFor(() => expect(calls('artifacts.restore')).toEqual([{ id: 'a-doc', version: 1, baseVersion: 2 }]));
    await waitFor(() => expect(sidesOf(viewer)).toEqual(['2', '3']));
    expect(within(viewer).queryByRole('button', { name: /^Restore v/ })).toBeTruthy();
    expect(within(viewer).getByRole('button', { name: 'Restore v2' })).toBeTruthy();
  });

  it('with several files, an unchanged entry is not called identical: the note is about the entry file', async () => {
    agentWritesFiles('a-site', { 'site.css': 'h1{color:blue}' });
    serveUrls = true;
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Docs site/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    const as = await within(viewer).findByRole('radiogroup', { name: 'Compare as' });
    fireEvent.click(within(as).getByRole('radio', { name: 'Code' }));
    const note = await within(viewer).findByText(/is the same in v1 and v2/);
    expect(note.textContent).toMatch(/index\.html is the same in v1 and v2\. Code compares only this file; the artifact's other files may still differ/);
    expect(within(viewer).queryByText(/These versions are identical/)).toBeNull();
    expect(within(viewer).getByRole('button', { name: 'Restore v1' })).toBeTruthy();
    // Visual is one click away and shows the versions rendered.
    fireEvent.click(within(viewer).getByRole('button', { name: 'Compare as Visual' }));
    expect(within(as).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true');
    await within(viewer).findByTestId('compare-to');
  });

  it("moving to other sides drops the last pair's change position", async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    agentWrites('a-doc', '# Retry\n\nv3 text');
    const viewer = await openDocCompare();
    await within(viewer).findByText('2 changes');
    fireEvent.keyDown(window, { key: ']' });
    expect(within(viewer).getByText('Change 1 of 2')).toBeTruthy();
    fireEvent.keyDown(window, { key: ',' });
    expect(sidesOf(viewer)).toEqual(['1', '2']);
    await within(viewer).findByText('2 changes');
    expect(within(viewer).queryByText('Change 1 of 2')).toBeNull();
  });

  it('a new pair with the same texts as the last one keeps its count and Previous / Next (after a Restore)', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openDocCompare();
    await within(viewer).findByText('2 changes');
    // Restore v1 makes v3 = v1's text and Compare shows v2 → v3.
    fireEvent.click(within(viewer).getByRole('button', { name: 'Restore v1' }));
    await waitFor(() => expect(sidesOf(viewer)).toEqual(['2', '3']));
    await within(viewer).findByText('2 changes');
    // v2 → v1 has the very same texts as v2 → v3.
    fireEvent.change(within(viewer).getByLabelText('To'), { target: { value: '1' } });
    await within(viewer).findByText('2 changes');
    expect((within(viewer).getByRole('button', { name: /Next change/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(window, { key: ']' });
    expect(within(viewer).getByText('Change 1 of 2')).toBeTruthy();
  });

  it('the code diff: Side by side / Inline, and Previous / Next change with [ / ]', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openDocCompare();
    const diff = await within(viewer).findByTestId('diff');
    // Beside the Agent panel the diff opens inline.
    expect(diff.getAttribute('data-inline')).toBe('true');
    const layout = within(viewer).getByRole('radiogroup', { name: 'Diff layout' });
    fireEvent.click(within(layout).getByRole('radio', { name: 'Side by side' }));
    expect(within(viewer).getByTestId('diff').getAttribute('data-inline')).toBe('false');
    await within(viewer).findByText('2 changes');
    fireEvent.click(within(viewer).getByRole('button', { name: /Next change/ }));
    expect(within(viewer).getByText('Change 1 of 2')).toBeTruthy();
    fireEvent.keyDown(window, { key: ']' });
    expect(within(viewer).getByText('Change 2 of 2')).toBeTruthy();
    fireEvent.keyDown(window, { key: '[' });
    expect(within(viewer).getByText('Change 1 of 2')).toBeTruthy();
  });
});

describe('Compare › Visual: what changed', () => {
  let detach = () => {};
  beforeEach(() => {
    detach = keymap.attach(window);
  });
  afterEach(() => detach());

  const openSiteCompare = async () => {
    const a = arts['a-site']!;
    writeSet(a, { ...SITE, 'index.html': { encoding: 'utf8', data: '<h1>Home, roomier</h1>' } }, 'index.html', 'user', 'Edited by you');
    serveUrls = true;
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Docs site/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    await within(viewer).findByTestId('compare-to');
    return viewer;
  };

  it('Opacity fades To over From with a slider; Difference blends To over From', async () => {
    const viewer = await openSiteCompare();
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Opacity' }));
    const to = within(viewer).getByTestId('compare-to');
    expect(to.style.opacity).toBe('0.5');
    fireEvent.change(within(viewer).getByRole('slider', { name: 'To opacity' }), { target: { value: '80' } });
    expect(to.style.opacity).toBe('0.8');
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Difference' }));
    expect(within(viewer).getByTestId('compare-to').getAttribute('style')).toMatch(/mix-blend-mode: difference/);
    expect(within(viewer).queryByRole('slider', { name: 'To opacity' })).toBeNull();
  });

  it('holding H shows From alone until released; side by side has no flip', async () => {
    const viewer = await openSiteCompare();
    expect(within(viewer).queryByRole('button', { name: /Hold to flip/ })).toBeNull();
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Opacity' }));
    fireEvent.keyDown(window, { key: 'h' });
    expect(within(viewer).getByText(/Showing From only/)).toBeTruthy();
    expect(within(viewer).getByTestId('compare-to').style.opacity).toBe('0');
    fireEvent.keyUp(window, { key: 'h' });
    expect(within(viewer).queryByText(/Showing From only/)).toBeNull();
    expect(within(viewer).getByTestId('compare-to').style.opacity).toBe('0.5');
    // The button does the same while pressed.
    const hold = within(viewer).getByRole('button', { name: /Hold to flip/ });
    fireEvent.pointerDown(hold);
    expect(hold.getAttribute('aria-pressed')).toBe('true');
    fireEvent.pointerUp(hold);
    expect(hold.getAttribute('aria-pressed')).toBe('false');
  });

  it('the same version on both sides shows a note, not two identical frames', async () => {
    const viewer = await openSiteCompare();
    fireEvent.change(within(viewer).getByLabelText('From'), { target: { value: '2' } });
    expect(within(viewer).getAllByText(/Same version on both sides/).length).toBeGreaterThan(0);
    expect(within(viewer).queryByTestId('compare-to')).toBeNull();
  });
});

describe('History > Restore', () => {
  it('restores the whole version with artifacts.restore, not only the entry text', async () => {
    agentWritesFiles('a-site', { 'site.css': 'h1{color:blue}', 'index.html': '<h1>Home v2</h1>' });
    render(<ArtifactsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /Docs site/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^v1 ·/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(calls('artifacts.restore')).toEqual([{ id: 'a-site', version: 1, baseVersion: 2 }]));
    // The entry-only path is gone: nothing is saved over the current files.
    expect(calls('artifacts.save')).toEqual([]);
    expect(calls('artifacts.writeFiles')).toEqual([]);
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toContain('Restored v1 as v3'));
    expect(arts['a-site']!.files![3]).toEqual(SITE);
  });
});

describe('Artifacts of several files', () => {
  const files = () => screen.getByRole('navigation', { name: 'Files' });
  const fileButton = (name: string) => within(files()).getByRole('button', { name: new RegExp(`^${name.replace('.', '\\.')}`) });

  it('lists the files with the entry marked, and saves another text file with writeFiles from its version', async () => {
    const viewer = await openArtifact(/Docs site/);
    expect(within(viewer).getByText(/Design · oide · in the repo · v1 · 4 files/)).toBeTruthy();
    await waitFor(() => expect(within(files()).getAllByRole('button').map((b) => b.textContent)).toEqual(['home.png', 'about.html', 'index.htmlOpens on', 'site.css']));
    expect(within(files()).getByText('shots')).toBeTruthy();
    expect(fileButton('index.html').getAttribute('aria-current')).toBe('true');

    fireEvent.click(fileButton('site.css'));
    const editor = (await within(viewer).findByLabelText('Source of site.css')) as HTMLTextAreaElement;
    expect(editor.value).toBe('h1{color:red}');
    expect(fileButton('site.css').getAttribute('aria-current')).toBe('true');
    // The entry's Preview / Code switch gives way to the file; the design preview stays beside it.
    expect(within(viewer).queryByRole('radio', { name: 'Code' })).toBeNull();
    expect(within(viewer).getByTitle('Preview of Docs site')).toBeTruthy();

    fireEvent.change(editor, { target: { value: 'h1{color:blue}' } });
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toEqual({ id: 'a-site', files: [{ path: 'site.css', encoding: 'utf8', data: 'h1{color:blue}' }], note: 'Edited site.css', baseVersion: 1 });
    await waitFor(() => expect(within(viewer).queryByText('Unsaved changes')).toBeNull());
    await waitFor(() => expect(within(viewer).getByText(/v2 · 4 files/)).toBeTruthy());
    // Our own save coming back is not announced as someone else's.
    expect(within(viewer).queryByText(/Updated by/)).toBeNull();
    expect(calls('artifacts.save')).toEqual([]);
  });

  it('asks before leaving unsaved edits to a file, and saves entry edits with writeFiles', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(await waitFor(() => fileButton('site.css')));
    fireEvent.change(await within(viewer).findByLabelText('Source of site.css'), { target: { value: 'mine' } });
    fireEvent.click(fileButton('index.html'));
    const confirm = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    expect(confirm.textContent).toMatch(/site\.css/);
    fireEvent.click(within(confirm).getByRole('button', { name: 'Discard' }));

    const entry = (await within(viewer).findByLabelText('Source of Docs site')) as HTMLTextAreaElement;
    fireEvent.change(entry, { target: { value: '<h1>Home 2</h1>' } });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toEqual([{ id: 'a-site', files: [{ path: 'index.html', encoding: 'utf8', data: '<h1>Home 2</h1>' }], note: 'Edited by you', baseVersion: 1 }]));
    expect(arts['a-site']!.files![2]!['site.css']!.data).toBe('h1{color:red}');
  });

  it('an agent changing another file is taken quietly; changing the open file with edits is a conflict', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(await waitFor(() => fileButton('site.css')));
    fireEvent.change(await within(viewer).findByLabelText('Source of site.css'), { target: { value: 'mine' } });

    agentWritesFiles('a-site', { 'about.html': '<h1>About us</h1>' });
    await waitFor(() => expect(within(viewer).getByText(/v2 · 4 files/)).toBeTruthy());
    expect(within(viewer).queryByRole('alert')).toBeNull();

    agentWritesFiles('a-site', { 'site.css': 'theirs' });
    const banner = await within(viewer).findByRole('alert');
    expect(banner.textContent).toMatch(/Retry policy agent saved v3 with changes to site\.css while you were editing it/);
    expect((within(viewer).getByLabelText('Source of site.css') as HTMLTextAreaElement).value).toBe('mine');
    fireEvent.click(within(banner).getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toMatchObject({ files: [{ path: 'site.css', data: 'mine' }], baseVersion: 3, note: 'Edited site.css over v3' });
    await waitFor(() => expect(within(viewer).queryByRole('alert')).toBeNull());
  });

  it('loads an agent write to the open file when there are no edits, and Use theirs drops edits', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(await waitFor(() => fileButton('site.css')));
    await within(viewer).findByLabelText('Source of site.css');
    agentWritesFiles('a-site', { 'site.css': 'from the agent' });
    await waitFor(() => expect((within(viewer).getByLabelText('Source of site.css') as HTMLTextAreaElement).value).toBe('from the agent'));
    expect(within(viewer).getByRole('status').textContent).toMatch(/Updated by Retry policy agent · v2/);

    fireEvent.change(within(viewer).getByLabelText('Source of site.css'), { target: { value: 'mine' } });
    agentWritesFiles('a-site', { 'site.css': 'again' });
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Use theirs' }));
    expect((within(viewer).getByLabelText('Source of site.css') as HTMLTextAreaElement).value).toBe('again');
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
  });

  it('shows an image inline as a data URL', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(await waitFor(() => fileButton('home.png')));
    const img = (await within(viewer).findByRole('img', { name: 'shots/home.png' })) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(within(viewer).queryByLabelText('Source of shots/home.png')).toBeNull();
    expect(calls('artifacts.readFile')).toContainEqual({ id: 'a-site', path: 'shots/home.png' });
  });

  it('Open on this page makes another page the entry, with no file changes', async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(await waitFor(() => fileButton('about.html')));
    await within(viewer).findByLabelText('Source of about.html');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Open on this page' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toEqual([{ id: 'a-site', entry: 'about.html', note: 'Opens on about.html', baseVersion: 1 }]));
    // The entry editor now holds the new entry, marked in the panel.
    await waitFor(() => expect((within(viewer).getByLabelText('Source of Docs site') as HTMLTextAreaElement).value).toBe('<h1>About</h1>'));
    await waitFor(() => expect(fileButton('about.html').textContent).toBe('about.htmlOpens on'));
    expect(within(viewer).getByRole('radio', { name: 'Code' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('Variations (artifacts.md › Variations)', () => {
  const variations = (viewer: HTMLElement) => within(viewer).getByRole('list', { name: 'Variations' });

  it('shows the Variations view only while the design has variants/ files: a grid of previews with names and one-liners', async () => {
    const site = await openArtifact(/Docs site/);
    await waitFor(() => expect(calls('artifacts.files')).toContainEqual({ id: 'a-site' }));
    expect(within(site).getByRole('radio', { name: 'Compare' })).toBeTruthy();
    expect(within(site).queryByRole('radio', { name: 'Variations' })).toBeNull();
    cleanup();
    // Back on the grid (the route keeps an open Viewer open).
    useRouter.setState({ route: { screen: 'artifacts', params: {} } });

    const viewer = await openArtifact(/Relay landing/);
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    const grid = variations(viewer);
    expect(within(grid).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['Variant bold', 'Variant calm', 'Variant split']);
    // A live, scaled preview per variant (no preview URL here: its page's HTML goes in through srcdoc).
    await waitFor(() => expect(within(grid).getByTitle('Preview of Relay landing, variant bold').getAttribute('srcdoc')).toContain('<h1>Bold</h1>'));
    await waitFor(() => expect(within(grid).getByTitle('Preview of Relay landing, variant split').getAttribute('srcdoc')).toBe('<h1>Split</h1>'));
    await waitFor(() => expect(within(grid).getByText('Big type and a loud hero.')).toBeTruthy());
    expect(within(grid).getByText('Soft colours, lots of air.')).toBeTruthy();
  });

  it('Use this one moves the variant over the entry as one version, then Discard the others removes the rest', async () => {
    const viewer = await openArtifact(/Relay landing/);
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Use variant bold' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toEqual({
      id: 'a-land',
      files: [{ path: 'index.html', encoding: 'utf8', data: '<link rel="stylesheet" href="site.css"><h1>Bold</h1>' }],
      deletes: ['variants/bold/README.md', 'variants/bold/index.html'],
      note: 'Used variant bold',
      baseVersion: 1,
    });
    expect(calls('artifacts.readFile')).toContainEqual({ id: 'a-land', path: 'variants/bold/index.html', version: 1 });
    expect(arts['a-land']!.versions[0]).toMatchObject({ version: 2, note: 'Used variant bold' });
    // The entry is the variant now: what Preview opens on, and what Code edits.
    expect(arts['a-land']!.snapshots[2]).toBe('<link rel="stylesheet" href="site.css"><h1>Bold</h1>');
    const status = await within(viewer).findByText(/now opens on variant/);
    expect(status.closest('[role="status"]')!.textContent).toMatch(/Relay landing now opens on variant bold\. 2 other variations are left\./);
    await waitFor(() => expect(within(variations(viewer)).getAllByRole('listitem')).toHaveLength(2));
    expect(within(viewer).queryByText(/Updated by/)).toBeNull();

    fireEvent.click(within(viewer).getByRole('button', { name: 'Discard the others' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(2));
    expect(calls('artifacts.writeFiles')[1]).toEqual({
      id: 'a-land',
      deletes: ['variants/calm/README.md', 'variants/calm/index.html', 'variants/split/index.html'],
      note: 'Discarded variants calm, split',
      baseVersion: 2,
    });
    // No variations left: the view goes back to Preview and the switch drops Variations.
    await waitFor(() => expect(within(viewer).queryByRole('radio', { name: 'Variations' })).toBeNull());
    expect(within(viewer).getByRole('radio', { name: 'Preview' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    expect((within(viewer).getByLabelText('Source of Relay landing') as HTMLTextAreaElement).value).toBe('<link rel="stylesheet" href="site.css"><h1>Bold</h1>');
    expect(Object.keys(arts['a-land']!.files![3]!)).toEqual(['index.html', 'site.css']);
  });

  it('Code clicked the moment the last variation goes stays on Code (the back-to-Preview step does not undo the click)', async () => {
    // CI on 84c3bfe: on a slow runner the click on Code landed before React ran the effect that leaves
    // the emptied Variations view, and that effect put the view back on Preview. Click as soon as the
    // switch drops Variations (in the commit's own MutationObserver callback, before that effect runs).
    const viewer = await openArtifact(/Relay landing/);
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Use variant bold' }));
    const discard = await within(viewer).findByRole('button', { name: 'Discard the others' });
    await waitFor(() => expect(within(variations(viewer)).getAllByRole('listitem')).toHaveLength(2));
    const clicked = new Promise<void>((resolve) => {
      const mo = new MutationObserver(() => {
        if (within(viewer).queryByRole('radio', { name: 'Variations' })) return;
        mo.disconnect();
        fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
        resolve();
      });
      mo.observe(viewer, { subtree: true, childList: true, attributes: true });
    });
    fireEvent.click(discard);
    await clicked;
    expect(calls('artifacts.writeFiles')).toHaveLength(2);
    await waitFor(() => expect(within(viewer).getByRole('radio', { name: 'Code' }).getAttribute('aria-checked')).toBe('true'));
    expect((within(viewer).getByLabelText('Source of Relay landing') as HTMLTextAreaElement).value).toBe('<link rel="stylesheet" href="site.css"><h1>Bold</h1>');
  });

  it('Discard deletes one variant folder; Comment opens Preview on its page with the Comment tool', async () => {
    const viewer = await openArtifact(/Relay landing/);
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Discard variant calm' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toEqual([{ id: 'a-land', deletes: ['variants/calm/README.md', 'variants/calm/index.html'], note: 'Discarded variant calm', baseVersion: 1 }]));
    await waitFor(() => expect(within(variations(viewer)).getAllByRole('listitem')).toHaveLength(2));

    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Comment on variant split' }));
    expect(within(viewer).getByRole('radio', { name: 'Preview' }).getAttribute('aria-checked')).toBe('true');
    const chip = within(viewer).getByRole('button', { name: 'Show index.html' }).parentElement!;
    expect(chip.textContent).toMatch(/^Variant split/);
    expect(await within(viewer).findByText('variants/split/index.html')).toBeTruthy();
    // Export is of the variant on screen, and says so.
    fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Relay landing' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Export split PNG\d/ }));
    await waitFor(() => expect(calls('artifacts.export')).toEqual([expect.objectContaining({ id: 'a-land', format: 'png', page: 'variants/split/index.html' })]));
    fireEvent.click(within(chip).getByRole('button', { name: 'Show index.html' }));
    expect(within(viewer).queryByText('variants/split/index.html')).toBeNull();
    fireEvent.click(within(viewer).getByRole('button', { name: 'More actions for Relay landing' }));
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toContain('Export PDF');
  });

  it("comments pinned on a variant's page move to the entry when it is used, and go when it is discarded", async () => {
    const fb = useArtifactFeedback.getState();
    const onSplit = fb.add('a-land', { page: 'variants/split/index.html', selector: 'h1', tag: 'h1', text: 'Split', comment: 'Bigger' })!; // under the 100-pin limit: always added
    const onCalm = fb.add('a-land', { page: 'variants/calm/index.html', selector: 'h1', tag: 'h1', text: 'Calm', comment: 'Warmer' })!; // under the 100-pin limit: always added
    const onEntry = fb.add('a-land', { page: 'index.html', selector: 'h1', tag: 'h1', text: 'Land', comment: 'Keep' })!; // under the 100-pin limit: always added
    const viewer = await openArtifact(/Relay landing/);
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Use variant split' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    await waitFor(() => expect(useArtifactFeedback.getState().pins['a-land']!.find((p) => p.id === onSplit.id)!.page).toBe('index.html'));
    expect(useArtifactFeedback.getState().pins['a-land']!.find((p) => p.id === onCalm.id)!.page).toBe('variants/calm/index.html');

    // calm has a comment on its page: Discard the others asks first.
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Discard the others' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard 2 variations?' });
    expect(ask.textContent).toMatch(/One comment is pinned on their pages, and it goes with them\. Undo/);
    expect(calls('artifacts.writeFiles')).toHaveLength(1);
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard with the comment' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(2));
    await waitFor(() => expect(useArtifactFeedback.getState().pins['a-land']!.map((p) => p.id)).toEqual([onSplit.id, onEntry.id]));
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.message)).toContain('Discarded 2 variations and the comment on them'));
  });

  it('Discard of a commented variant asks first, and Keep leaves it and its comment', async () => {
    const pin = useArtifactFeedback.getState().add('a-land', { page: 'variants/calm/index.html', selector: 'h1', tag: 'h1', text: 'Calm', comment: 'Warmer' })!; // under the 100-pin limit: always added
    const viewer = await openArtifact(/Relay landing/);
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Discard variant calm' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard variant calm?' });
    expect(ask.textContent).toMatch(/One comment is pinned on its page, and it goes with it\./);
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard variant calm?' })).toBeNull());
    expect(calls('artifacts.writeFiles')).toEqual([]);
    expect(useArtifactFeedback.getState().pins['a-land']!.map((p) => p.id)).toEqual([pin.id]);
    // A variant with no comments goes at once.
    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Discard variant split' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Undo on the Use this one and Discard toasts restores the version before and its comments', async () => {
    const fb = useArtifactFeedback.getState();
    const onSplit = fb.add('a-land', { page: 'variants/split/index.html', selector: 'h1', tag: 'h1', text: 'Split', comment: 'Bigger' })!; // under the 100-pin limit: always added
    const onCalm = fb.add('a-land', { page: 'variants/calm/index.html', selector: 'h1', tag: 'h1', text: 'Calm', comment: 'Warmer' })!; // under the 100-pin limit: always added
    const viewer = await openArtifact(/Relay landing/);
    const toastFor = (text: string) => useUi.getState().toasts.find((t) => t.message.startsWith(text));

    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Use variant split' }));
    await waitFor(() => expect(toastFor('Relay landing now opens on variant split')?.action?.label).toBe('Undo'));
    expect(useArtifactFeedback.getState().pins['a-land']!.find((p) => p.id === onSplit.id)!.page).toBe('index.html');
    act(() => toastFor('Relay landing now opens on variant split')!.action!.run());
    await waitFor(() => expect(calls('artifacts.restore')).toEqual([{ id: 'a-land', version: 1, baseVersion: 2 }]));
    // v3 is v1 again: the three variations, the old entry text, and the comment back on the variant's page.
    await waitFor(() => expect(useArtifactFeedback.getState().pins['a-land']!.find((p) => p.id === onSplit.id)!.page).toBe('variants/split/index.html'));
    await waitFor(() => expect(within(variations(viewer)).getAllByRole('listitem')).toHaveLength(3));
    expect(within(viewer).queryByText(/now opens on variant/)).toBeNull();
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Undid using variant split: Relay landing is back as v1 was and its comment.');

    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Discard variant calm' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard variant calm?' })).getByRole('button', { name: 'Discard with the comment' }));
    await waitFor(() => expect(toastFor('Discarded variant calm and the comment on it')?.action?.label).toBe('Undo'));
    expect(useArtifactFeedback.getState().pins['a-land']!.some((p) => p.id === onCalm.id)).toBe(false);
    await waitFor(() => expect(within(variations(viewer)).getAllByRole('listitem')).toHaveLength(2));
    act(() => toastFor('Discarded variant calm and the comment on it')!.action!.run());
    await waitFor(() => expect(calls('artifacts.restore')).toEqual([{ id: 'a-land', version: 1, baseVersion: 2 }, { id: 'a-land', version: 3, baseVersion: 4 }]));
    await waitFor(() => expect(useArtifactFeedback.getState().pins['a-land']!.find((p) => p.id === onCalm.id)).toMatchObject({ page: 'variants/calm/index.html', comment: 'Warmer', n: onCalm.n }));
    await waitFor(() => expect(within(variations(viewer)).getAllByRole('listitem')).toHaveLength(3));
  });

  it('shows the current page beside the variations; Open shows a page full size with no tool on; Compare with current puts both in Visual compare', async () => {
    const viewer = await openArtifact(/Relay landing/);
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    const current = within(viewer).getByRole('region', { name: 'Current page' });
    expect(within(current).getByRole('heading', { name: 'Current' })).toBeTruthy();
    await waitFor(() => expect(within(current).getByTitle('Preview of Relay landing, current page').getAttribute('srcdoc')).toContain('Land'));

    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Compare variant bold with current' }));
    expect(within(viewer).queryByRole('list', { name: 'Variations' })).toBeNull();
    expect(within(viewer).getByTestId('compare-from').textContent).toMatch(/From Current, index\.html/);
    expect(within(viewer).getByTestId('compare-to').textContent).toMatch(/To Variant bold/);
    await waitFor(() => expect(within(viewer).getByTitle('Preview of Relay landing, Current, index.html').getAttribute('srcdoc')).toContain('Land'));
    await waitFor(() => expect(within(viewer).getByTitle('Preview of Relay landing, Variant bold').getAttribute('srcdoc')).toContain('<h1>Bold</h1>'));
    fireEvent.click(within(viewer).getByRole('button', { name: 'Back to variations' }));
    expect(variations(viewer)).toBeTruthy();

    fireEvent.click(within(variations(viewer)).getByRole('button', { name: 'Open variant split' }));
    expect(within(viewer).getByRole('radio', { name: 'Preview' }).getAttribute('aria-checked')).toBe('true');
    expect(await within(viewer).findByText('variants/split/index.html')).toBeTruthy();
    const tools = within(viewer).getByRole('group', { name: 'Preview tool' });
    expect(within(tools).getByRole('button', { name: /Comment/ }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Back to variations' }));
    fireEvent.click(within(viewer).getByRole('button', { name: 'Open the current page' }));
    expect(within(viewer).getByRole('radio', { name: 'Preview' }).getAttribute('aria-checked')).toBe('true');
    expect(within(viewer).queryByText('variants/split/index.html')).toBeNull();
  });

  it('Use this one waits while the entry has unsaved edits', async () => {
    const viewer = await openArtifact(/Relay landing/);
    const entry = (await within(viewer).findByLabelText('Source of Relay landing')) as HTMLTextAreaElement;
    fireEvent.change(entry, { target: { value: '<h1>Mine</h1>' } });
    fireEvent.click(await within(viewer).findByRole('radio', { name: 'Variations' }));
    const use = within(variations(viewer)).getByRole('button', { name: 'Use variant bold' }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    expect(use.title).toBe('Save or discard your changes to the entry first.');
  });
});

describe('Live preview of unsaved design edits', () => {
  const APP = 'export default () => <h1 style={{ color: "red" }}>Hi</h1>;';
  const GREEN = APP.replace('red', 'green');
  const pushes = () => calls('artifacts.previewDraft');
  const pause = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

  beforeEach(() => {
    serveUrls = true;
    arts['a-react'] = {
      meta: meta('a-react', 'Landing page', 'design', 1, { entry: 'App.jsx' }),
      versions: [{ version: 1, ts: now, author: 'user' }],
      snapshots: { 1: APP },
    };
  });
  afterEach(() => {
    serveUrls = false;
  });

  it('typing in Code sends artifacts.previewDraft once after the debounce, and Save clears it', async () => {
    const viewer = await openArtifact(/Landing page/);
    const editor = (await within(viewer).findByLabelText('Source of Landing page')) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: APP.replace('red', 'gre') } });
    fireEvent.change(editor, { target: { value: GREEN } });
    // Nothing while typing: one push once it pauses, with the last text.
    expect(pushes()).toEqual([]);
    await waitFor(() => expect(pushes()).toHaveLength(1));
    expect(pushes()[0]).toEqual({ id: 'a-react', path: 'App.jsx', content: GREEN });
    await pause(PREVIEW_DRAFT_DEBOUNCE_MS + 100);
    expect(pushes()).toHaveLength(1);
    // Previewing is not saving: no new version.
    expect(calls('artifacts.save')).toEqual([]);

    // Preview loads the draft URL and says so; Comment is off (pins point at the saved page), Select is not.
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Preview' }));
    await waitFor(() => expect(calls('artifacts.previewUrl')).toContainEqual({ id: 'a-react', draft: true }));
    expect(await within(viewer).findByText('Previewing your unsaved changes.')).toBeTruthy();
    expect(within(viewer).getByTitle('Preview of Landing page').getAttribute('src')).toBe('oide-artifact://a-react/__oide/draft/index.html');
    await waitFor(() => expect(within(viewer).getByRole('button', { name: /^Select/ })).toHaveProperty('disabled', false));
    expect(within(viewer).getByRole('button', { name: /^Comment/ })).toHaveProperty('disabled', true);

    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(pushes().at(-1)).toEqual({ id: 'a-react', path: 'App.jsx', content: null }));
    expect(calls('artifacts.save')).toHaveLength(1);
    // Back on the saved version: the plain URL, and no more draft pushes.
    await waitFor(() => expect(within(viewer).getByText(/^v2, sandboxed/)).toBeTruthy());
    expect(within(viewer).getByTitle('Preview of Landing page').getAttribute('src')).toBe('oide-artifact://a-react/index.html');
    await pause(PREVIEW_DRAFT_DEBOUNCE_MS + 100);
    expect(pushes()).toHaveLength(2);
  });

  it('Discard clears it, and an edit undone before the pause sends nothing', async () => {
    const viewer = await openArtifact(/Landing page/);
    const editor = (await within(viewer).findByLabelText('Source of Landing page')) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: GREEN } });
    fireEvent.change(editor, { target: { value: APP } });
    await pause(PREVIEW_DRAFT_DEBOUNCE_MS + 100);
    expect(pushes()).toEqual([]);

    fireEvent.change(editor, { target: { value: GREEN } });
    await waitFor(() => expect(pushes()).toHaveLength(1));
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(pushes().at(-1)).toEqual({ id: 'a-react', path: 'App.jsx', content: null }));
    expect(pushes()).toHaveLength(2);
    expect(calls('artifacts.save')).toEqual([]);
  });

  it("previews the Files panel editor's file beside it, and drops it when the edits are discarded", async () => {
    const viewer = await openArtifact(/Docs site/);
    fireEvent.click(await waitFor(() => within(screen.getByRole('navigation', { name: 'Files' })).getByRole('button', { name: /^site\.css/ })));
    fireEvent.change(await within(viewer).findByLabelText('Source of site.css'), { target: { value: 'h1{color:blue}' } });
    await waitFor(() => expect(pushes()).toEqual([{ id: 'a-site', path: 'site.css', content: 'h1{color:blue}' }]));
    expect(await within(viewer).findByText('Previewing your unsaved changes.')).toBeTruthy();
    await waitFor(() => expect(within(viewer).getByTitle('Preview of Docs site').getAttribute('src')).toContain('/__oide/draft/'));

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Files' })).getByRole('button', { name: /^index\.html/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(pushes().at(-1)).toEqual({ id: 'a-site', path: 'site.css', content: null }));
    expect(calls('artifacts.writeFiles')).toEqual([]);
  });
});

describe('A first retrieval landing while open', () => {
  it('replaces the retrieval status with the editors and the retrieved content', async () => {
    arts['a-pending'] = {
      meta: meta('a-pending', 'Pricing calculator', 'doc', 0, { importedFrom: 'https://claude.ai/artifact/NFaggV4JC9X6prTgKhobKm', retrieval: { status: 'retrieving', agentId: 'ag-fix', trigger: 'import', startedAt: now } }),
      versions: [],
      snapshots: { 0: '' },
    };
    const viewer = await openArtifact(/Pricing calculator/);
    expect(within(viewer).getByRole('heading', { name: 'Retrieving from claude.ai' })).toBeTruthy();
    expect(within(viewer).getByRole('status').textContent).toMatch(/Retry policy\s*· Running/);
    const a = arts['a-pending']!;
    a.snapshots[1] = '# Pricing\n\nTiers';
    a.versions = [{ version: 1, ts: now, author: 'agent:ag-fix', note: 'Retrieved from claude.ai' }];
    a.meta = { ...a.meta, version: 1, retrieval: { ...a.meta.retrieval!, status: 'ready', retrievedAt: now } };
    emit('artifacts.changed', { id: 'a-pending', change: 'saved', version: 1, author: 'agent:ag-fix' });
    // The editor mounts in the commit where `meta.version` leaves 0, one render before the Viewer's
    // effect copies the retrieved content into its draft, so wait for the content, not the element.
    await within(viewer).findByLabelText('Source of Pricing calculator');
    await waitFor(() => expect((within(viewer).getByLabelText('Source of Pricing calculator') as HTMLTextAreaElement).value).toBe('# Pricing\n\nTiers'));
    expect(within(viewer).queryByRole('heading', { name: 'Retrieving from claude.ai' })).toBeNull();
    expect(within(viewer).getByText(/Doc · oide · in the repo · v1/)).toBeTruthy();
  });
});

describe('On a phone (screen-artifacts.md › An open artifact on a phone)', () => {
  let narrow = true;
  const watching = new Set<() => void>();
  beforeEach(() => {
    narrow = true;
    // jsdom scrolls nothing.
    Element.prototype.scrollIntoView = () => {};
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return narrow;
      },
      addEventListener: (_: string, fn: () => void) => watching.add(fn),
      removeEventListener: (_: string, fn: () => void) => watching.delete(fn),
    }));
  });
  afterEach(() => {
    cleanup();
    watching.clear();
    vi.unstubAllGlobals();
  });
  const openLinked = async (id: string) => {
    useRouter.setState({ route: { screen: 'artifacts', params: { artifactId: id, open: true } }, back: [], forward: [] });
    render(<ArtifactsScreen />);
    const viewer = await screen.findByRole('region', { name: /\(open\)/ });
    // The region can be found before the effects of that render ran, which is when the stores are subscribed to.
    await act(async () => {});
    return viewer;
  };

  it('has Save in the header only while there is something to save', async () => {
    const viewer = await openLinked('a-doc');
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^More actions/ })).toBeTruthy();
    fireEvent.change(await within(viewer).findByLabelText('Source of Webhook retry design'), { target: { value: '# Retry\n\nBy phone' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(calls('artifacts.save')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull());
  });

  it('History has a list to pick the version from instead of the rail, and Restore', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    const viewer = await openLinked('a-doc');
    fireEvent.click(within(viewer).getByRole('radio', { name: 'History' }));
    expect(within(viewer).queryByRole('navigation', { name: 'Versions' })).toBeNull();
    const version = within(viewer).getByRole('combobox', { name: 'Version' }) as HTMLSelectElement;
    expect(version.value).toBe('1');
    const shown = within(viewer).getByTestId('history-version');
    await waitFor(() => expect(shown.textContent).toContain('Backoff'));
    fireEvent.change(version, { target: { value: '2' } });
    await waitFor(() => expect(shown.textContent).toContain('v2 text'));
    fireEvent.change(version, { target: { value: '1' } });
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Restore v1' }));
    await waitFor(() => expect(calls('artifacts.restore')).toEqual([{ id: 'a-doc', version: 1, baseVersion: 2 }]));
  });

  it('a comparison starts in one column, also with the Agent panel closed on wide windows', async () => {
    agentWrites('a-doc', '# Retry\n\nv2 text');
    useArtifactFeedback.setState({ panelOpen: false });
    const viewer = await openLinked('a-doc');
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Compare' }));
    expect((await within(viewer).findByTestId('diff')).getAttribute('data-inline')).toBe('true');
  });

  it("a design's comparison starts on Overlay, and a layout picked here is not the one a wide window opens on", async () => {
    agentWritesFiles('a-site', { 'index.html': '<h1>Home v2</h1>' });
    serveUrls = true;
    try {
      const viewer = await openLinked('a-site');
      fireEvent.click(within(viewer).getByRole('radio', { name: 'Compare' }));
      expect((await within(viewer).findByRole('radio', { name: 'Overlay' })).getAttribute('aria-checked')).toBe('true');
      fireEvent.click(within(viewer).getByRole('radio', { name: 'Opacity' }));
      expect(within(viewer).getByRole('radio', { name: 'Opacity' }).getAttribute('aria-checked')).toBe('true');
      expect(readCompareLayout()).toBe('side');
    } finally {
      serveUrls = false;
    }
  });

  it('the files of an artifact are a sheet, which closes when one is picked', async () => {
    const viewer = await openLinked('a-site');
    expect(screen.queryByRole('button', { name: /site\.css/ })).toBeNull();
    fireEvent.click(await within(viewer).findByRole('button', { name: /^Files/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Files' });
    fireEvent.click(within(sheet).getByRole('button', { name: /site\.css/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Files' })).toBeNull());
    expect(((await within(viewer).findByLabelText(/site\.css/)) as HTMLTextAreaElement).value).toBe('h1{color:red}');
  });
});
