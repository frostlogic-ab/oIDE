// @vitest-environment jsdom
/**
 * The open view's Agent panel and point and comment (AgentPanel.tsx, Comments.tsx, Viewer.tsx):
 * the Preview | Code switch, starting the artifact agent (and its `needs_project` answer), the
 * running agent's transcript, Compact, model / effort and mode, the design frame's picker messages
 * (only from that frame's window, only when they parse), comments on a doc by click, and the
 * Feedback tray sending only the ticked comments. Monaco is a textarea stub.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  AgentEvent,
  AgentSummary,
  ArtifactMeta,
  type ArtifactPin,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  Project,
  defaultBoard,
  type KanbanBoard,
  type OideBridge,
} from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { settings as settingsFixture } from '../../lib/mock/fixtures';
import { keymap } from '../../lib/keymap';
import { useAgents } from '../../stores/agents';
import { useArchive } from '../../stores/archive';
import { useCli } from '../../stores/cli';
import { useAgy } from '../../stores/agy';
import { useCodex } from '../../stores/codex';
import { useFocusHistory } from '../Focus/model/history';
import { resetDrafts } from '../Focus/composerDrafts';
import { COMPACT_COMPOSER } from '../Focus/components/Composer';
import { useProjects } from '../../stores/projects';
import { useRouter } from '../../stores/router';
import { useScope } from '../../stores/scope';
import { useSettings } from '../../stores/settings';
import { useUi } from '../../stores/ui';
import { hasDesignEdits, useArtifactDrafts } from './draftStore';
import { useArtifactFeedback } from './feedbackStore';
import { PREVIEW_SIZE_KEY, readPreviewSizes, usePreviewSizes } from './previewSizeStore';
import { CANVAS_LAYOUT_KEY, useCanvasLayouts } from './canvasModel';
import { AgentPanel } from './AgentPanel';
import { connectArtifactOpenRequests } from './openArtifactAgent';
import ArtifactsScreen from './index';

vi.mock('./SourceEditor', () => ({
  // `data-reveal`: where Show in Code asked the editor to put the cursor.
  default: (p: { value: string; label: string; onChange: (v: string) => void; reveal?: unknown }) => <textarea aria-label={p.label} value={p.value} data-reveal={p.reveal ? JSON.stringify(p.reveal) : undefined} onChange={(e) => p.onChange(e.target.value)} />,
}));

const now = Date.now();
const meta = (id: string, title: string, kind: ArtifactMeta['kind'], extra: Partial<ArtifactMeta> = {}) =>
  ArtifactMeta.parse({ id, slug: id, title, kind, projectId: 'oide', location: 'repo', version: 3, entry: kind === 'design' ? 'index.html' : 'doc.md', createdAt: now, updatedAt: now, ...extra });

const DOC = '# Retry policy\n\nBackoff with jitter.\n\n## Limits\n\n- Five attempts\n- Then give up';
const arts: Record<string, { meta: ArtifactMeta; content: string }> = {};
let listeners: Map<string, Set<(p: unknown) => void>>;
let startAgent: (input: Record<string, unknown>) => unknown;
let events: AgentEvent[];
/** The artifact's earlier conversations main holds (`agents.listArchived { artifactId }`). */
let archivedList: AgentSummary[];
/** `artifacts.get`'s versions, newest first. */
let versions: Array<{ version: number; ts: number; author: string }>;
/** Comment pins main keeps per artifact (`ui_state` `artifact-pins:<id>`). */
let storedPins: Record<string, ArtifactPin[]>;
/** The open design's files (`artifacts.files` / `readFile` / `writeFiles`); unset: main lists none. */
let designFiles: Record<string, string> | undefined;
/** `artifacts.designRules` (unset: main has none to report). */
let designRules: unknown;
/** What `artifacts.applyDesignEdits` refuses next (by index). */
let designRefusals: Array<{ index: number; reason: string }>;
/** `artifacts.designAssets`: the design's blocks and images. */
let designAssetsList: { blocks: unknown[]; images: Array<{ path: string; size: number }> };
/** `agents.deletePermanently`'s answer: false when the person cancels main's native confirm. */
let deleteConfirmed: boolean;
/** `settings.forProject` (unset: main does not answer it). */
let projectSettings: { defaultMode: string; presetId: string; techniques: unknown[] } | undefined;

const agentSummary = (extra: Partial<AgentSummary> = {}) =>
  AgentSummary.parse({
    id: 'ag-art',
    projectId: 'oide',
    title: 'Edit Pricing page',
    status: 'done',
    mode: 'acceptEdits',
    model: 'opus',
    effort: 'high',
    workIn: 'artifact-folder',
    artifactId: 'a-site',
    contextUsed: 50_000,
    contextWindow: 200_000,
    createdAt: now,
    updatedAt: now,
    ...extra,
  });

const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  const i = input as Record<string, unknown> & { id: string };
  switch (command) {
    case 'artifacts.list':
      return Object.values(arts).map((a) => a.meta);
    case 'artifacts.uses':
      return {};
    case 'artifacts.get': {
      const a = arts[i.id]!;
      return { meta: a.meta, content: a.content, uses: [], versions };
    }
    case 'artifacts.pins':
      return { pins: storedPins[i.id] ?? [] };
    case 'artifacts.setPins':
      storedPins[i.id] = i.pins as ArtifactPin[];
      return { ok: true };
    case 'artifacts.designRules':
      if (!designRules) throw new Error('[not_implemented] artifacts.designRules');
      return designRules;
    case 'artifacts.files':
      if (!designFiles) throw new Error('[not_implemented] artifacts.files');
      return Object.entries(designFiles).map(([path, text]) => ({ path, size: text.length, text: true }));
    case 'artifacts.readFile':
      return { encoding: 'utf8', data: designFiles![i.path as string] };
    case 'artifacts.writeFiles': {
      const a = arts[i.id]!;
      for (const f of i.files as Array<{ path: string; data: string }>) designFiles![f.path] = f.data;
      a.meta = ArtifactMeta.parse({ ...a.meta, version: a.meta.version + 1 });
      versions = [{ version: a.meta.version, ts: now, author: 'user' }, ...versions];
      return a.meta;
    }
    case 'artifacts.applyDesignEdits': {
      const a = arts[i.id]!;
      if (i.baseVersion !== a.meta.version && i.over !== a.meta.version) throw new Error('[conflict] Pricing page changed since you opened it');
      const edits = i.edits as Array<{ kind: string; prop: string; value: string }>;
      const refused = designRefusals;
      a.meta = ArtifactMeta.parse({ ...a.meta, version: a.meta.version + 1 });
      a.content = a.content.replace('<h2>', `<h2 style="${edits.filter((e) => e.kind === 'style').map((e) => `${e.prop}: ${e.value}`).join('; ')}">`);
      versions = [{ version: a.meta.version, ts: now, author: 'user' }, ...versions];
      return { meta: a.meta, applied: edits.length - refused.length, refused };
    }
    case 'artifacts.designAssets':
      return designAssetsList;
    case 'artifacts.readVersion':
      return { content: `content of v${String(i.version)}` };
    case 'agents.listArchived': {
      const items = archivedList.filter((a) => !i.artifactId || a.artifactId === i.artifactId);
      return { items, total: items.length };
    }
    case 'agents.getArchived':
      return archivedList.find((a) => a.id === i.agentId);
    case 'agents.deletePermanently':
      return { deleted: deleteConfirmed };
    case 'artifacts.previewUrl':
      return { url: i.version !== undefined ? `oide-artifact://${i.id}/__oide/v/${String(i.version)}/index.html` : `oide-artifact://${i.id}/index.html` };
    case 'artifacts.startAgent':
      return startAgent(i);
    case 'settings.forProject':
      if (!projectSettings) throw new Error('[not_implemented] settings.forProject');
      return projectSettings;
    case 'agents.events':
      return events;
    case 'agents.archive': {
      const live = useAgents.getState().byId[i.agentId as string] ?? agentSummary();
      return AgentSummary.parse({ ...live, status: live.status === 'running' ? 'stopped' : live.status, archived: { at: now, reason: 'archived-by-user', worktreeRemoved: false } });
    }
    case 'agents.unarchive': {
      const held = archivedList.find((a) => a.id === i.agentId) ?? agentSummary();
      const { archived: _gone, ...rest } = held;
      return AgentSummary.parse({ ...rest, status: 'stopped' });
    }
    case 'agents.send':
    case 'agents.setModel':
    case 'agents.setMode':
    case 'agents.compact':
    case 'agents.stop':
    case 'telemetry.track':
      return { ok: true };
    default:
      throw new Error(`[not_implemented] ${command}`);
  }
});
const calls = (command: string) => invoke.mock.calls.filter((c) => c[0] === command).map((c) => c[1] as Record<string, unknown>);

beforeEach(() => {
  arts['a-site'] = { meta: meta('a-site', 'Pricing page', 'design'), content: '<main><h2>Pricing that scales</h2></main>' };
  arts['a-doc'] = { meta: meta('a-doc', 'Retry design', 'doc'), content: DOC };
  arts['a-loose'] = { meta: meta('a-loose', 'Loose notes', 'doc', { projectId: undefined, location: 'app-data' }), content: '# Notes' };
  events = [];
  archivedList = [];
  versions = [{ version: 3, ts: now, author: 'user' }];
  storedPins = {};
  designFiles = undefined;
  designRules = undefined;
  designRefusals = [];
  designAssetsList = { blocks: [], images: [] };
  deleteConfirmed = true;
  projectSettings = undefined;
  useArchive.setState({ byId: {}, items: [], total: 0, count: 0, countScope: null });
  startAgent = () => agentSummary({ status: 'running' });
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
    list: [Project.parse({ id: 'oide', name: 'oide', path: '/code/oide', trusted: true, createdAt: now }), Project.parse({ id: 'docs', name: 'docs-site', path: '/code/docs', trusted: true, createdAt: now })],
    loaded: true,
  });
  useSettings.setState({ settings: { ...settingsFixture, claude: { ...settingsFixture.claude, allowBypass: false }, privacy: { ...settingsFixture.privacy, usageAnalytics: true } } });
  useScope.setState({ scope: 'all' });
  useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
  useAgents.setState({ byId: {}, order: [], events: {}, loaded: true });
  useFocusHistory.getState().reset(null);
  useUi.setState({ toasts: [] });
  useArtifactDrafts.getState().reset();
  useArtifactFeedback.getState().reset();
  localStorage.removeItem(PREVIEW_SIZE_KEY);
  localStorage.removeItem(CANVAS_LAYOUT_KEY);
  useCanvasLayouts.setState({ byArtifact: {} });
  usePreviewSizes.setState({ byArtifact: {}, compareLayout: 'side' });
  resetDrafts();
  const slot = document.createElement('div');
  document.body.appendChild(slot);
  useUi.getState().setHeaderSlot('actions', slot);
});

afterEach(() => {
  cleanup();
  useUi.getState().setHeaderSlot('actions', null);
  document.body.innerHTML = '';
});

async function open(title: RegExp) {
  render(<ArtifactsScreen />);
  const card = await screen.findByRole('button', { name: title });
  fireEvent.click(card);
  fireEvent.doubleClick(card);
  return screen.findByRole('region', { name: /\(open\)/ });
}

const panel = () => screen.getByRole('complementary', { name: 'Agent' });
const withAgent = (extra: Partial<AgentSummary> = {}) => {
  const a = agentSummary(extra);
  useAgents.setState({ byId: { [a.id]: a }, order: [a.id] });
  return a;
};

describe('Preview | Code', () => {
  it('opens on Preview and switches to Code (and back) from the keyboard', async () => {
    const viewer = await open(/Retry design/);
    // The heading has focus in the commit that opens the view, so it can't take focus back from a
    // key pressed straight after (this raced on a slow CI runner when it was a passive effect).
    expect(document.activeElement).toBe(within(viewer).getByRole('heading', { name: 'Retry design' }));
    const preview = within(viewer).getByRole('radio', { name: 'Preview' });
    expect(preview.getAttribute('aria-checked')).toBe('true');
    expect(within(viewer).getByRole('region', { name: 'Preview of Retry design' })).toBeTruthy();
    expect(within(viewer).queryByLabelText('Source of Retry design')).toBeNull();
    fireEvent.keyDown(preview, { key: 'ArrowRight' });
    expect(within(viewer).getByRole('radio', { name: 'Code' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(within(viewer).getByRole('radio', { name: 'Code' }));
    expect(await within(viewer).findByLabelText('Source of Retry design')).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(within(viewer).getByRole('region', { name: 'Preview of Retry design' })).toBeTruthy();
    // The choice is remembered for the next artifact opened.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(useArtifactFeedback.getState().view).toBe('code');
  });

  it('collapses the Agent panel to a strip and brings it back', async () => {
    await open(/Retry design/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Hide the agent panel' }));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Agent' })).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Show the agent panel' }));
    expect(await screen.findByRole('complementary', { name: 'Agent' })).toBeTruthy();
  });
});

describe('Starting the artifact agent', () => {
  it('shows the intro and sends the first direction with mode and model', async () => {
    await open(/Retry design/);
    expect(within(panel()).getByText(/It can edit, add and delete this artifact's files/)).toBeTruthy();
    fireEvent.change(within(panel()).getByRole('combobox', { name: 'Permission mode' }), { target: { value: 'acceptEdits' } });
    fireEvent.change(within(panel()).getByRole('combobox', { name: 'Model' }), { target: { value: 'sonnet' } });
    const box = within(panel()).getByLabelText('Message a new agent for this artifact');
    // Sketch sits next to Attach file (its wrapper carries the tooltip when it is disabled).
    expect(within(panel()).getByRole('button', { name: 'Sketch' }).parentElement!.previousElementSibling).toBe(within(panel()).getByRole('button', { name: 'Attach file' }));
    fireEvent.change(box, { target: { value: 'Shorten the intro' } });
    startAgent = (i) => agentSummary({ status: 'running', artifactId: i.id as string });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(calls('artifacts.startAgent')[0]).toMatchObject({ id: 'a-doc', text: 'Shorten the intro', mode: 'acceptEdits', model: { model: 'sonnet' } });
    // The returned summary is the agent: the panel switches to it.
    expect(await within(panel()).findByRole('region', { name: 'Agent transcript' })).toBeTruthy();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_agent_message', props: { kind: 'doc', feedback: 0, has_text: true } });
  });

  it('lays the new-agent composer out like the compact Composer: the text on its own row, the tools beneath it, Send last', async () => {
    await open(/Retry design/);
    const textarea = within(panel()).getByLabelText('Message a new agent for this artifact');
    const tools = within(panel()).getByRole('group', { name: 'Message tools' });
    expect(tools.contains(textarea)).toBe(false);
    expect(textarea.className).toContain(COMPACT_COMPOSER.text);
    // One column: the full-width text first, then the tools row.
    expect(textarea.parentElement).toBe(tools.parentElement);
    expect(textarea.parentElement!.className).toBe(COMPACT_COMPOSER.rows);
    expect(textarea.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(tools).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Attach file', 'Sketch', 'Attach artifact', 'Start the agent']);
    const send = within(tools).getByRole('button', { name: 'Start the agent' });
    expect(send.getAttribute('title')).toBe('Start the agent (Enter)');
    expect(send.className).toContain(COMPACT_COMPOSER.send);
  });

  it('keeps a typed first message and its attachments when the user leaves and comes back (per artifact)', async () => {
    const m = arts['a-doc']!.meta;
    const first = render(<AgentPanel meta={m} version={3} onCollapse={() => undefined} />);
    fireEvent.change(within(panel()).getByLabelText('Message a new agent for this artifact'), { target: { value: 'A long brief about retries' } });
    // An image pasted into the composer (read in the renderer, no main call).
    const file = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], 'sketch.png', { type: 'image/png' });
    fireEvent.paste(within(panel()).getByLabelText('Message a new agent for this artifact'), { clipboardData: { files: [file] } });
    await waitFor(() => expect(within(panel()).getAllByRole('button', { name: 'Remove sketch.png' }).length).toBeGreaterThan(0));
    first.unmount();

    // Another artifact starts empty.
    const other = render(<AgentPanel meta={arts['a-site']!.meta} version={3} onCollapse={() => undefined} />);
    expect((within(panel()).getByLabelText('Message a new agent for this artifact') as HTMLTextAreaElement).value).toBe('');
    other.unmount();

    render(<AgentPanel meta={m} version={3} onCollapse={() => undefined} />);
    expect((within(panel()).getByLabelText('Message a new agent for this artifact') as HTMLTextAreaElement).value).toBe('A long brief about retries');
    expect(within(panel()).getAllByRole('button', { name: 'Remove sketch.png' }).length).toBeGreaterThan(0);

    // Sent: text and attachments are gone, also after coming back.
    startAgent = (i) => agentSummary({ status: 'running', artifactId: i.id as string });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Start the agent' }));
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(calls('artifacts.startAgent')[0]).toMatchObject({ id: 'a-doc', text: 'A long brief about retries' });
    expect((calls('artifacts.startAgent')[0]!.attachments as unknown[]).length).toBe(1);
    await within(panel()).findByRole('region', { name: 'Agent transcript' });
    cleanup();
    useAgents.setState({ byId: {}, order: [] });
    render(<AgentPanel meta={m} version={3} onCollapse={() => undefined} />);
    expect((within(panel()).getByLabelText('Message a new agent for this artifact') as HTMLTextAreaElement).value).toBe('');
    expect(within(panel()).queryAllByRole('button', { name: 'Remove sketch.png' })).toHaveLength(0);
  });

  it('asks which project to run under when main answers needs_project, then starts with it', async () => {
    startAgent = (i) => {
      if (!i.projectId) throw new Error('[needs_project] Pick a project');
      return agentSummary({ artifactId: 'a-loose', projectId: i.projectId as string });
    };
    await open(/Loose notes/);
    const box = within(panel()).getByLabelText('Message a new agent for this artifact');
    fireEvent.change(box, { target: { value: 'Add a summary' } });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Start the agent' }));
    const select = await within(panel()).findByRole('combobox', { name: 'Run the agent under' });
    fireEvent.change(select, { target: { value: 'docs' } });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(2));
    expect(calls('artifacts.startAgent')[1]).toMatchObject({ id: 'a-loose', text: 'Add a summary', projectId: 'docs' });
    await waitFor(() => expect(within(panel()).queryByRole('combobox', { name: 'Run the agent under' })).toBeNull());
  });

  describe('Model preset (Claude Code: the lead and how subagents are used)', () => {
    const presetPicker = () => within(panel()).getByRole('combobox', { name: 'Model preset' }) as HTMLSelectElement;
    const optionNames = () => within(presetPicker()).getAllByRole('option').map((o) => o.textContent);
    const send = async (text: string) => {
      startAgent = (i) => agentSummary({ status: 'running', artifactId: i.id as string });
      fireEvent.change(within(panel()).getByLabelText('Message a new agent for this artifact'), { target: { value: text } });
      fireEvent.click(within(panel()).getByRole('button', { name: 'Start the agent' }));
      await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
      return calls('artifacts.startAgent')[0]!;
    };

    it("preselects the project's preset with a one-line summary, and starts on it", async () => {
      projectSettings = { defaultMode: 'auto', presetId: 'cheap', techniques: [] };
      await open(/Pricing page/);
      await waitFor(() => expect(presetPicker().value).toBe('cheap'));
      expect(optionNames()).toEqual(['Cheap', 'Balanced', 'Quality']);
      // The summary describes the picker (and is its accessible description).
      const summary = document.getElementById(presetPicker().getAttribute('aria-describedby')!)!;
      expect(summary.textContent).toMatch(/^Orchestrator Sonnet .*· subagents Haiku/);
      expect((within(panel()).getByRole('combobox', { name: 'Model' }) as HTMLSelectElement).value).toBe('sonnet');
      expect(await send('Tighten the hero')).toMatchObject({
        model: { model: 'sonnet', effort: 'medium' },
        strategy: { kind: 'subagent-model', lead: { model: 'sonnet', effort: 'medium' }, subagents: { model: 'haiku', effort: 'low' } },
      });
    });

    it('sends the preset picked as strategy; the Model picked changes only its lead', async () => {
      await open(/Pricing page/);
      // No project settings from main: Settings › Models' default (Balanced).
      expect(presetPicker().value).toBe('balanced');
      fireEvent.change(presetPicker(), { target: { value: 'quality' } });
      expect(presetPicker().value).toBe('quality');
      expect(document.getElementById(presetPicker().getAttribute('aria-describedby')!)!.textContent).toMatch(/^Opus .*for everything$/);
      fireEvent.change(presetPicker(), { target: { value: 'balanced' } });
      expect(document.getElementById(presetPicker().getAttribute('aria-describedby')!)!.textContent).toMatch(/^Orchestrator Opus .*· subagents routed Haiku \/ Sonnet \/ Opus$/);
      fireEvent.change(within(panel()).getByRole('combobox', { name: 'Model' }), { target: { value: 'sonnet' } });
      expect(presetPicker().value).toBe('balanced');
      expect(document.getElementById(presetPicker().getAttribute('aria-describedby')!)!.textContent).toMatch(/^Orchestrator Sonnet .*· subagents routed Haiku \/ Sonnet \/ Opus$/);
      const sent = await send('Add a FAQ');
      expect(sent.strategy).toEqual({
        kind: 'routed',
        lead: expect.objectContaining({ model: 'sonnet' }),
        simple: { model: 'haiku', effort: 'low' },
        standard: { model: 'sonnet', effort: 'medium' },
        complex: { model: 'opus', effort: 'high' },
      });
    });

    it('does not offer a routed preset when the CLI lacks --agents (the project preset falls back to the first it can run)', async () => {
      useCli.setState({ info: { found: true, inTestedRange: true, signedIn: 'yes', features: { agents: false, effort: true } }, detected: true });
      onTestFinished(() => useCli.setState({ info: null, detected: false }));
      projectSettings = { defaultMode: 'auto', presetId: 'balanced', techniques: [] };
      await open(/Pricing page/);
      await waitFor(() => expect(calls('settings.forProject')).toHaveLength(1));
      expect(optionNames()).toEqual(['Cheap', 'Quality']);
      expect(presetPicker().value).toBe('cheap');
      expect((await send('Add a FAQ')).strategy).toMatchObject({ kind: 'subagent-model' });
    });

    it('is not offered for Codex, which starts on one model', async () => {
      useCodex.setState({ info: { provider: 'codex', found: true, inTestedRange: true, signedIn: 'yes', features: {}, models: [{ id: 'gpt-5', label: 'GPT-5' }] }, detected: true });
      onTestFinished(() => useCodex.setState({ info: null, detected: false }));
      await open(/Pricing page/);
      expect(presetPicker()).toBeTruthy();
      fireEvent.change(within(panel()).getByRole('combobox', { name: 'Agent CLI' }), { target: { value: 'codex' } });
      expect(within(panel()).queryByRole('combobox', { name: 'Model preset' })).toBeNull();
      const sent = await send('Add a FAQ');
      expect(sent).toMatchObject({ provider: 'codex' });
      expect(sent).not.toHaveProperty('strategy');
    });
  });

  describe('Attach artifact (other artifacts with the first message)', () => {
    const box = () => within(panel()).getByLabelText('Message a new agent for this artifact');
    const pickTwo = async () => {
      fireEvent.click(within(panel()).getByRole('button', { name: 'Attach artifact' }));
      const dialog = await screen.findByRole('dialog', { name: 'Attach artifacts' });
      const options = await within(dialog).findAllByRole('option');
      // Its own artifact is not offered.
      expect(options.map((o) => o.textContent)).not.toContainEqual(expect.stringContaining('Pricing page'));
      fireEvent.click(within(dialog).getByRole('option', { name: /Retry design/ }));
      fireEvent.click(within(dialog).getByRole('option', { name: /Backlog/ }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Attach 2' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Attach artifacts' })).toBeNull());
    };
    const chips = () => within(within(panel()).getByRole('list', { name: 'Attached artifacts' })).getAllByRole('listitem').map((li) => li.textContent);

    beforeEach(() => {
      arts['a-board'] = { meta: meta('a-board', 'Backlog', 'board', { entry: 'board.json' }), content: '{}' };
    });
    afterEach(() => {
      delete arts['a-board'];
    });

    it('starts the agent with both picked artifacts as context, the draft keeping them until it starts', async () => {
      const m = arts['a-site']!.meta;
      const first = render(<AgentPanel meta={m} version={3} onCollapse={() => undefined} />);
      await pickTwo();
      expect(chips()).toEqual(['Retry design', 'Backlog']);
      first.unmount();

      // Back on the panel: the picked artifacts are still there.
      render(<AgentPanel meta={m} version={3} onCollapse={() => undefined} />);
      expect(chips()).toEqual(['Retry design', 'Backlog']);
      // No words needed when artifacts are attached.
      expect((within(panel()).getByRole('button', { name: 'Start the agent' }) as HTMLButtonElement).disabled).toBe(false);
      startAgent = (i) => agentSummary({ status: 'running', artifactId: i.id as string });
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
      expect(calls('artifacts.startAgent')[0]).toMatchObject({
        id: 'a-site',
        text: 'See the attached artifacts.',
        context: [
          { kind: 'artifact', id: 'a-doc', title: 'Retry design' },
          { kind: 'artifact', id: 'a-board', title: 'Backlog' },
        ],
      });
      await within(panel()).findByRole('region', { name: 'Agent transcript' });

      // Started: the chips are gone, also after coming back.
      cleanup();
      useAgents.setState({ byId: {}, order: [] });
      render(<AgentPanel meta={m} version={3} onCollapse={() => undefined} />);
      expect(within(panel()).queryByRole('list', { name: 'Attached artifacts' })).toBeNull();
    });

    it('keeps the chips when the start fails, and drops one with its remove button', async () => {
      render(<AgentPanel meta={arts['a-site']!.meta} version={3} onCollapse={() => undefined} />);
      await pickTwo();
      startAgent = () => {
        throw new Error('[invalid_input] Backlog belongs to another project: attach artifacts of this project only.');
      };
      fireEvent.change(box(), { target: { value: 'Build the pricing page' } });
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
      await waitFor(() => expect((box() as HTMLTextAreaElement).disabled).toBe(false));
      expect(chips()).toEqual(['Retry design', 'Backlog']);
      expect((box() as HTMLTextAreaElement).value).toBe('Build the pricing page');
      fireEvent.click(within(panel()).getByRole('button', { name: 'Remove Backlog' }));
      expect(chips()).toEqual(['Retry design']);
    });
  });
});

describe('Explore variations… (designs, artifacts.md › Variations)', () => {
  const TEMPLATE = 'Make 3 distinct variations of index.html exploring <what to explore>. Keep index.html as it is.';

  it('fills the new agent message with the template, the part to replace selected, and sends nothing by itself', async () => {
    await open(/Pricing page/);
    const box = within(panel()).getByLabelText('Message a new agent for this artifact') as HTMLTextAreaElement;
    fireEvent.click(within(panel()).getByRole('button', { name: 'Explore variations…' }));
    expect(box.value).toBe(TEMPLATE);
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('<what to explore>');
    expect(calls('artifacts.startAgent')).toEqual([]);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_variants', props: { action: 'requested', count: '2-5' } });
    // The person edits it and sends it like any message.
    fireEvent.change(box, { target: { value: TEMPLATE.replace('<what to explore>', 'the hero') } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls('artifacts.startAgent')[0]).toMatchObject({ id: 'a-site', text: 'Make 3 distinct variations of index.html exploring the hero. Keep index.html as it is.' }));
  });

  it("goes after what is typed in a running agent's composer", async () => {
    withAgent({ status: 'done' });
    await open(/Pricing page/);
    const box = within(panel()).getByLabelText('Message this agent') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Darker, please.' } });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Explore variations…' }));
    await waitFor(() => expect(box.value).toBe(`Darker, please.\n\n${TEMPLATE}`));
    await waitFor(() => expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('<what to explore>'));
    expect(calls('agents.send')).toEqual([]);
  });

  it('is offered for designs only', async () => {
    await open(/Retry design/);
    expect(within(panel()).queryByRole('button', { name: 'Explore variations…' })).toBeNull();
  });
});

describe("A board's empty state (Plan with an agent or the chat)", () => {
  let n = 0;
  const board = (): KanbanBoard => defaultBoard((p) => `${p}_${String(++n).padStart(10, '0')}`);
  const boardMeta = (extra: Partial<ArtifactMeta> = {}) => meta('a-board', 'Backlog', 'board', { entry: 'board.json', ...extra });
  const renderBoardPanel = (m: ArtifactMeta, b: KanbanBoard | null, onPlan = vi.fn()) => {
    render(<AgentPanel meta={m} version={3} board={b} onPlan={onPlan} onCollapse={() => undefined} />);
    return onPlan;
  };
  const planButton = () => within(panel()).getByRole('button', { name: 'Plan with an agent…' }) as HTMLButtonElement;

  it('points whole features to Plan with an agent… (naming its column) and keeps the chat for small board changes', () => {
    const onPlan = renderBoardPanel(boardMeta(), board());
    expect(panel().textContent).toMatch(/Planning a new feature, fix or improvement\? Use Plan with an agent…: it reads the project and adds cards to Proposed with acceptance criteria, priority, effort and blockers\./);
    expect(within(panel()).getByText(/For small changes to this board \(add, edit, sort or close cards, or change the columns and properties\), type below\./)).toBeTruthy();
    expect(within(panel()).queryByText(/Ask it to add, edit, sort or close tickets/)).toBeNull();
    expect(within(panel()).getByLabelText('Message a new agent for this artifact').getAttribute('placeholder')).toBe('A small change to this board…');
    expect(planButton().disabled).toBe(false);
    fireEvent.click(planButton());
    expect(onPlan).toHaveBeenCalledTimes(1);
  });

  it('disables the button, saying why, on a board without a project; the chat still works', async () => {
    const onPlan = renderBoardPanel(boardMeta({ projectId: undefined, location: 'app-data' }), board());
    expect(planButton().disabled).toBe(true);
    expect(planButton().title).toMatch(/This board belongs to no project/);
    fireEvent.click(planButton());
    expect(onPlan).not.toHaveBeenCalled();
    expect(within(panel()).getByText(/type below\./)).toBeTruthy();
    const box = within(panel()).getByLabelText('Message a new agent for this artifact');
    fireEvent.change(box, { target: { value: 'Close the done cards' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(calls('artifacts.startAgent')[0]).toMatchObject({ id: 'a-board', text: 'Close the done cards' });
  });

  it('disables the button when every column is the queue or done, and falls back to "the first column"', () => {
    const b = board();
    b.columns = b.columns.filter((c) => c.id === b.roles!.queue || b.roles!.done!.includes(c.id));
    renderBoardPanel(boardMeta(), b);
    expect(planButton().disabled).toBe(true);
    expect(planButton().title).toMatch(/Every column is the queue or done/);
    expect(panel().textContent).toMatch(/adds cards to the first column with/);
  });

  it('shows the board hint without a Plan button when the viewer gives no onPlan', () => {
    render(<AgentPanel meta={boardMeta()} version={3} onCollapse={() => undefined} />);
    expect(within(panel()).getByText('Ask it to add, edit, sort or close tickets, or to change the columns and properties.')).toBeTruthy();
    expect(within(panel()).queryByRole('button', { name: 'Plan with an agent…' })).toBeNull();
  });

  it("a doc's panel keeps today's hint and placeholder, with no Plan button", async () => {
    await open(/Retry design/);
    expect(within(panel()).getByText('Turn on Comment above the preview to point at what should change.')).toBeTruthy();
    expect(within(panel()).queryByRole('button', { name: 'Plan with an agent…' })).toBeNull();
    expect(within(panel()).queryByText(/type below/)).toBeNull();
    expect(within(panel()).getByLabelText('Message a new agent for this artifact').getAttribute('placeholder')).toBe('What should change?');
  });
});

describe('A research record (ADR 0056, screen-artifacts.md › Research records)', () => {
  const record = (extra: Partial<ArtifactMeta> = {}) => meta('a-research', 'Research: Should we add SSO?', 'doc', { research: { question: 'Should we add SSO?' }, ...extra });
  const plainDoc = () => meta('a-plain', 'Retry policy', 'doc');
  const box = () => within(panel()).getByLabelText('Message a new agent for this artifact');
  const modeNames = () => within(within(panel()).getByRole('combobox', { name: 'Permission mode' })).getAllByRole('option').map((o) => o.textContent ?? '');
  beforeEach(() => {
    // Every CLI found and Bypass allowed: a plain doc offers them all, so their absence on a record is the record's.
    useAgy.setState({ info: { provider: 'antigravity', found: true, inTestedRange: true, signedIn: 'yes', features: {} }, detected: true });
    useCodex.setState({ info: { provider: 'codex', found: true, inTestedRange: true, signedIn: 'yes', features: {}, models: [{ id: 'gpt-5', label: 'GPT-5' }] }, detected: true });
    useSettings.setState({ settings: { ...settingsFixture, claude: { ...settingsFixture.claude, allowBypass: true } } });
    onTestFinished(() => {
      useAgy.setState({ info: null, detected: false });
      useCodex.setState({ info: null, detected: false });
    });
  });

  it('says what to ask a research agent, with its own placeholder, and offers Claude Code only and no Bypass', async () => {
    render(<AgentPanel meta={record()} version={3} onCollapse={() => undefined} />);
    expect(within(panel()).getByText('Ask a follow-up or a new question about this research. When it is ready, ask what cards to create, or for a design or a doc.')).toBeTruthy();
    expect(within(panel()).queryByText(/Tell an agent what to change/)).toBeNull();
    expect(within(panel()).queryByText(/point at what should change/)).toBeNull();
    expect(box().getAttribute('placeholder')).toBe('A follow-up, or ask for cards, a design or a doc…');
    expect(within(panel()).queryByRole('combobox', { name: 'Agent CLI' })).toBeNull();
    expect(within(panel()).queryByText(/Antigravity|Codex/)).toBeNull();
    expect(modeNames().some((n) => /Bypass/.test(n))).toBe(false);

    fireEvent.change(box(), { target: { value: 'What about SAML?' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(calls('artifacts.startAgent')[0]).toMatchObject({ id: 'a-research', text: 'What about SAML?' });
    expect(calls('artifacts.startAgent')[0]).not.toHaveProperty('provider');
    expect(calls('artifacts.startAgent')[0]!.mode).not.toBe('bypassPermissions');
  });

  it("a plain doc keeps the usual intro, placeholder, CLI choice and Bypass", () => {
    render(<AgentPanel meta={plainDoc()} version={3} onCollapse={() => undefined} />);
    expect(within(panel()).getByText(/Tell an agent what to change/)).toBeTruthy();
    expect(within(panel()).getByText('Turn on Comment above the preview to point at what should change.')).toBeTruthy();
    expect(within(panel()).queryByText(/Ask a follow-up or a new question/)).toBeNull();
    expect(box().getAttribute('placeholder')).toBe('What should change?');
    const cli = within(panel()).getByRole('combobox', { name: 'Agent CLI' });
    expect(within(cli).getAllByRole('option').map((o) => o.textContent)).toEqual(['Claude Code', 'Antigravity', 'Codex']);
    expect(modeNames().some((n) => /Bypass/.test(n))).toBe(true);
  });

  it("a research conversation's composer and mode picker: the research placeholder, no Bypass", async () => {
    withAgent({ artifactId: 'a-research', purpose: 'research', mode: 'auto' });
    render(<AgentPanel meta={record()} version={3} onCollapse={() => undefined} />);
    await waitFor(() => expect(calls('agents.events')).toHaveLength(1));
    expect(within(panel()).getByLabelText('Message this agent').getAttribute('placeholder')).toBe('A follow-up, or ask for cards, a design or a doc…');
    expect(modeNames().some((n) => /Bypass/.test(n))).toBe(false);
  });
});

describe('With an agent', () => {
  it('shows its transcript, compacts through the dialog, and changes model, effort and mode', async () => {
    const a = withAgent();
    events = [
      AgentEvent.parse({ type: 'user-text', agentId: a.id, seq: 0, ts: now, text: 'Make the heading smaller' }),
      AgentEvent.parse({ type: 'assistant-text', agentId: a.id, seq: 1, ts: now, text: 'Done: the heading is 20px now.' }),
    ];
    await open(/Pricing page/);
    // Focus's own transcript pieces: the agent's event log, paged from agents.events (the rows are
    // virtualized, so jsdom, which has no layout, draws none of them).
    expect(within(panel()).getByRole('region', { name: 'Agent transcript' })).toBeTruthy();
    await waitFor(() => expect(calls('agents.events')).toEqual([{ agentId: 'ag-art', limit: 500 }]));
    await waitFor(() => expect(useFocusHistory.getState().events.map((e) => e.seq)).toEqual([0, 1]));
    expect(within(panel()).getByText('Done')).toBeTruthy();

    fireEvent.click(within(panel()).getByRole('button', { name: /Context 25% full/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Compact this session?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Compact' }));
    await waitFor(() => expect(calls('agents.compact')).toEqual([{ agentId: 'ag-art' }]));

    fireEvent.change(within(panel()).getByRole('combobox', { name: 'Model' }), { target: { value: 'sonnet' } });
    await waitFor(() => expect(calls('agents.setModel')).toEqual([{ agentId: 'ag-art', model: 'sonnet', effort: 'high' }]));
    expect(within(panel()).getByRole('combobox', { name: 'Model' }).getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.change(within(panel()).getByRole('combobox', { name: 'Effort' }), { target: { value: 'low' } });
    await waitFor(() => expect(calls('agents.setModel')[1]).toEqual({ agentId: 'ag-art', model: 'opus', effort: 'low' }));

    fireEvent.change(within(panel()).getByRole('combobox', { name: 'Permission mode' }), { target: { value: 'plan' } });
    await waitFor(() => expect(calls('agents.setMode')).toEqual([{ agentId: 'ag-art', mode: 'plan' }]));
  });

  it("shows a subagent of the conversation as a chip in its transcript; Open goes to Focus on that subagent", async () => {
    // jsdom has no layout: give elements a size so the virtualized transcript draws its (few) rows.
    const restore: Array<() => void> = [];
    for (const prop of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const) {
      // Some of these live on Element.prototype: put back the own property, or drop the stand-in.
      const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 800 });
      restore.push(() => (before ? Object.defineProperty(HTMLElement.prototype, prop, before) : delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop]));
    }
    const rect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () => ({ width: 800, height: 80, top: 0, left: 0, right: 800, bottom: 80, x: 0, y: 0, toJSON: () => ({}) });
    restore.push(() => (HTMLElement.prototype.getBoundingClientRect = rect));
    onTestFinished(() => restore.forEach((r) => r()));

    const a = withAgent({ status: 'running', subagents: [{ id: 'sa-1', agentId: 'ag-art', name: 'Scout', task: 'look around', status: 'running', startedAt: now, model: 'haiku' }] });
    events = [
      AgentEvent.parse({ type: 'user-text', agentId: a.id, seq: 0, ts: now, text: 'Restyle the pricing cards' }),
      AgentEvent.parse({ type: 'tool-use', agentId: a.id, seq: 1, ts: now, toolUseId: 'sa-1', name: 'Agent', input: { description: 'Scout', prompt: 'look around' } }),
    ];
    await open(/Pricing page/);
    const openSub = await within(panel()).findByRole('button', { name: 'Open subagent Scout' });
    fireEvent.click(openSub);
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'ag-art', subagentId: 'sa-1' } }));
  });

  it('offers Bypass only when Settings allow it (an artifact agent never works in the project folder)', async () => {
    withAgent();
    await open(/Pricing page/);
    const bypass = () => within(within(panel()).getByRole('combobox', { name: 'Permission mode' })).getByRole('option', { name: /Bypass/ }) as HTMLOptionElement;
    // Let the panel finish loading the agent's transcript first: on a slow CI runner the switch to Allow Bypass raced it.
    await waitFor(() => expect(calls('agents.events')).toHaveLength(1));
    expect(bypass().disabled).toBe(true);
    act(() => useSettings.setState({ settings: { ...settingsFixture, claude: { ...settingsFixture.claude, allowBypass: true } } }));
    await waitFor(() => expect(bypass().disabled).toBe(false));
  });

  it('hides the model picker for an agent on a custom model, and offers Stop while it works', async () => {
    withAgent({ model: 'my-local-llama', status: 'running' });
    await open(/Pricing page/);
    expect(within(panel()).queryByRole('combobox', { name: 'Model' })).toBeNull();
    expect(within(panel()).getByText('my-local-llama')).toBeTruthy();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(calls('agents.stop')).toEqual([{ agentId: 'ag-art' }]));
  });

  it("Attach artifact does not offer the conversation's own artifact, and sends the others picked in one message", async () => {
    withAgent();
    await open(/Pricing page/);
    // The panel's composer is compact: the tools sit on their own row beneath the text, Send last.
    const tools = within(panel()).getByRole('group', { name: 'Message tools' });
    expect(within(tools).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Attach file', 'Sketch', 'Attach artifact', 'Send']);
    expect(tools.contains(within(panel()).getByLabelText('Message this agent'))).toBe(false);
    fireEvent.click(within(tools).getByRole('button', { name: 'Attach artifact' }));
    const picker = await screen.findByRole('dialog', { name: 'Attach artifacts' });
    await waitFor(() => expect(within(picker).getAllByRole('option').length).toBeGreaterThan(0));
    const titles = within(picker).getAllByRole('option').map((o) => o.textContent ?? '');
    expect(titles.some((t) => t.includes('Pricing page'))).toBe(false);
    expect(titles.some((t) => t.includes('Retry design'))).toBe(true);
    fireEvent.click(within(picker).getByRole('option', { name: /Retry design/ }));
    fireEvent.click(within(picker).getByRole('option', { name: /Loose notes/ }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Attach 2' }));
    fireEvent.click(within(tools).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls('agents.send')).toEqual([{ agentId: 'ag-art', message: { kind: 'artifact', artifactIds: ['a-doc', 'a-loose'] } }]));
  });
});

describe("Answer on a research record's strip goes to the question", () => {
  const ASKING = 'Research: Should we add SSO?';
  const OTHER = 'Also compare SCIM';
  const conv = (extra: Partial<AgentSummary> = {}) =>
    agentSummary({ id: 'asking', title: ASKING, artifactId: 'a-research', purpose: 'research', status: 'has-question', createdAt: now - 2000, ...extra });
  const other = (extra: Partial<AgentSummary> = {}) => conv({ id: 'other', title: OTHER, status: 'done', createdAt: now - 1000, ...extra });
  const pending = (toolName: string, input: Record<string, unknown>) => ({
    status: 'needs-permission' as const,
    pendingPermission: { requestId: 'r1', agentId: 'asking', toolName, toolUseId: 't1', input, summary: toolName, createdAt: now },
  });
  const question = pending('AskUserQuestion', {
    questions: [{ question: 'Which part should it cover?', header: 'Scope', multiSelect: false, options: [{ label: 'The desktop app', description: '' }, { label: 'The website', description: '' }] }],
  });
  const setAgents = (...list: AgentSummary[]) => useAgents.setState({ byId: Object.fromEntries(list.map((a) => [a.id, a])), order: list.map((a) => a.id) });
  const answer = () => fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
  const composer = () => within(panel()).getByLabelText('Message this agent') as HTMLTextAreaElement;
  const form = () => within(panel()).getByRole('form', { name: 'Question from the agent' });
  const selectedTab = () => within(within(panel()).getByRole('tablist', { name: 'Conversations' })).getByRole('tab', { selected: true }).textContent;
  const openRecord = async () => {
    const viewer = await open(/Research: Should we add SSO/);
    await within(viewer).findByRole('button', { name: 'Answer' });
    return viewer;
  };
  const expectComposerFocused = () => {
    expect(selectedTab()).toContain(ASKING);
    expect(document.activeElement).toBe(composer());
    expect(useArtifactFeedback.getState().question).toBeNull();
  };
  beforeEach(() => {
    arts['a-research'] = { meta: meta('a-research', ASKING, 'doc', { research: { question: 'Should we add SSO?' } }), content: '# Research' };
    onTestFinished(() => void delete arts['a-research']);
  });

  it('the panel already open, the question in plain text: focuses the composer, keeps its draft and marks it a moment', async () => {
    setAgents(conv());
    await openRecord();
    fireEvent.change(composer(), { target: { value: 'Only the desk' } });
    expect(document.activeElement).not.toBe(composer());
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    answer();
    expectComposerFocused();
    expect(composer().value).toBe('Only the desk');
    expect(composer().closest('[data-marked]')?.className).toContain('outline-accent');
    act(() => void vi.advanceTimersByTime(2100));
    expect(composer().closest('[data-marked]')).toBeNull();
    expect(document.activeElement).toBe(composer());
    expect(calls('agents.send')).toEqual([]);
  });

  it("the panel already open, a question form: focuses its first control and picks nothing", async () => {
    setAgents(conv(question));
    await openRecord();
    answer();
    const radios = within(form()).getAllByRole('radio') as HTMLInputElement[];
    expect(document.activeElement).toBe(radios[0]);
    expect(radios.map((r) => r.checked)).toEqual([false, false]);
    expect(form().closest('[data-marked]')).toBeTruthy();
    expect(calls('agents.answerPermission')).toEqual([]);
  });

  it.each([
    ['a tool permission', pending('Bash', { command: 'ls' }), 'Permission request'],
    ['a plan', pending('ExitPlanMode', { plan: '# Plan\n\n- [ ] One' }), 'Plan approval'],
  ])('%s: focuses the prompt itself, not a button, and answers nothing', async (_what, extra, name) => {
    setAgents(conv(extra));
    await openRecord();
    answer();
    const prompt = within(panel()).getByRole('group', { name });
    expect(document.activeElement).toBe(prompt);
    fireEvent.keyDown(prompt, { key: 'Enter' });
    expect(calls('agents.answerPermission')).toEqual([]);
  });

  it('the panel hidden: opens it on the question', async () => {
    setAgents(conv());
    await openRecord();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Hide the agent panel' }));
    expect(screen.queryByRole('complementary', { name: 'Agent' })).toBeNull();
    answer();
    expectComposerFocused();
  });

  it('another conversation selected: selects the asking one', async () => {
    setAgents(conv(question), other());
    await openRecord();
    expect(selectedTab()).toContain(OTHER);
    answer();
    expect(selectedTab()).toContain(ASKING);
    expect(document.activeElement).toBe(within(form()).getAllByRole('radio')[0]);
  });

  it('a new conversation being written: leaves it for the asking one', async () => {
    setAgents(conv());
    await openRecord();
    fireEvent.click(within(panel()).getByRole('button', { name: 'New conversation' }));
    expect(selectedTab()).toBe('New conversation');
    answer();
    expectComposerFocused();
  });

  it('a past conversation shown: leaves it for the asking one', async () => {
    archivedList = [other({ id: 'old', title: 'An older look', archived: { at: now, reason: 'completed', worktreeRemoved: false } })];
    setAgents(conv());
    await openRecord();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    fireEvent.click(await within(panel()).findByRole('button', { name: /An older look.*started/ }));
    expect(await within(panel()).findByText('An earlier conversation, read-only.')).toBeTruthy();
    answer();
    expect(within(panel()).queryByText('An earlier conversation, read-only.')).toBeNull();
    expectComposerFocused();
  });

  it('History open: closes it', async () => {
    setAgents(conv());
    await openRecord();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    expect(await within(panel()).findByRole('region', { name: 'Conversation history' })).toBeTruthy();
    answer();
    expect(within(panel()).queryByRole('region', { name: 'Conversation history' })).toBeNull();
    expectComposerFocused();
  });

  it('a second click goes there again', async () => {
    setAgents(conv());
    await openRecord();
    answer();
    const elsewhere = within(panel()).getByRole('button', { name: 'Conversation history' });
    act(() => elsewhere.focus());
    expect(document.activeElement).toBe(elsewhere);
    answer();
    expectComposerFocused();
  });

  it('a handled ask does not take the focus again when the panel is hidden and shown, or the record reopened', async () => {
    setAgents(conv());
    const viewer = await openRecord();
    answer();
    expectComposerFocused();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Hide the agent panel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show the agent panel' }));
    expect(document.activeElement).not.toBe(composer());
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull());
    fireEvent.doubleClick(await within(screen.getByRole('tabpanel', { name: 'Artifacts' })).findByRole('button', { name: /Research: Should we add SSO/ }));
    await screen.findByRole('region', { name: /\(open\)/ });
    expect(selectedTab()).toContain(ASKING);
    expect(document.activeElement).not.toBe(composer());
  });

  it('scrolls the transcript back to its latest message', async () => {
    setAgents(conv());
    await openRecord();
    const log = within(panel()).getByRole('region', { name: 'Agent transcript' });
    Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 400 });
    log.scrollTop = 100;
    fireEvent.scroll(log);
    expect(within(panel()).getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
    answer();
    expect(log.scrollTop).toBe(2000);
    expect(within(panel()).queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  });
});

describe('Several conversations at once (the switcher)', () => {
  const two = () => {
    const chat = agentSummary({
      id: 'chat',
      title: 'Make the prices bigger',
      status: 'ready-for-review',
      createdAt: now - 2000,
    });
    const plan = agentSummary({
      id: 'plan',
      title: 'Rework the hero',
      status: 'running',
      createdAt: now - 1000,
      mode: 'auto',
    });
    useAgents.setState({ byId: { chat, plan }, order: ['chat', 'plan'] });
    return { chat, plan };
  };
  const tabs = () =>
    within(within(panel()).getByRole('tablist', { name: 'Conversations' })).getAllByRole('tab');
  const tab = (name: RegExp) =>
    within(within(panel()).getByRole('tablist', { name: 'Conversations' })).getByRole('tab', { name });

  it('shows every live conversation with its status, the newest selected; switching shows its own transcript and composer, and a message goes to it only', async () => {
    two();
    const detach = keymap.attach(window);
    try {
      await open(/Pricing page/);
      // Oldest at the left; the newest is selected by default.
      expect(tabs().map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
        ['Make the prices bigger, Ready for review', 'false'],
        ['Rework the hero, Running', 'true'],
      ]);
      expect(tab(/Rework the hero/).getAttribute('title')).toMatch(
        /^Rework the hero: Running \(Ctrl Alt ← \/ Ctrl Alt → to switch\)$/,
      );
      await waitFor(() => expect(calls('agents.events')).toContainEqual({ agentId: 'plan', limit: 500 }));
      expect(within(panel()).getByRole('combobox', { name: 'Permission mode' })).toHaveProperty(
        'value',
        'auto',
      );

      fireEvent.click(tab(/Make the prices bigger/));
      expect(tab(/Make the prices bigger/).getAttribute('aria-selected')).toBe('true');
      expect(useArtifactFeedback.getState().conversation['a-site']).toBe('chat');
      await waitFor(() => expect(calls('agents.events')).toContainEqual({ agentId: 'chat', limit: 500 }));
      expect(within(panel()).getByRole('combobox', { name: 'Permission mode' })).toHaveProperty(
        'value',
        'acceptEdits',
      );
      const box = await within(panel()).findByLabelText('Message this agent');
      fireEvent.change(box, { target: { value: 'Also the yearly price' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
      expect(calls('agents.send')[0]).toMatchObject({
        agentId: 'chat',
        message: { kind: 'text', text: 'Also the yearly price' },
      });

      // Ctrl/Cmd+Alt+→ / ← switch (from the composer too), wrapping around; ← / → on a tab too.
      fireEvent.keyDown(box, { key: 'ArrowRight', ctrlKey: true, altKey: true });
      expect(tab(/Rework the hero/).getAttribute('aria-selected')).toBe('true');
      fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true, altKey: true });
      expect(tab(/Make the prices bigger/).getAttribute('aria-selected')).toBe('true');
      fireEvent.keyDown(tab(/Make the prices bigger/), { key: 'ArrowLeft' });
      expect(tab(/Rework the hero/).getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(tab(/Rework the hero/));
      // Only the selected tab is in the Tab order.
      expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0]);
    } finally {
      detach();
    }
  });

  it('marks a conversation that needs you while another is selected, shows its prompt once selected, and a notification selects it', async () => {
    const { plan } = two();
    await open(/Pricing page/);
    fireEvent.click(tab(/Make the prices bigger/));
    expect(within(panel()).queryByTestId('conversation-needs-you')).toBeNull();
    act(() =>
      useAgents
        .getState()
        .applySummary(
          AgentSummary.parse({
            ...plan,
            status: 'needs-permission',
            pendingPermission: {
              requestId: 'r1',
              agentId: 'plan',
              toolName: 'Bash',
              toolUseId: 't1',
              input: { command: 'ls' },
              summary: 'Run ls',
              createdAt: now,
            },
          }),
        ),
    );
    const marked = tab(/Rework the hero/);
    expect(within(marked).getByTestId('conversation-needs-you')).toBeTruthy();
    expect(marked.textContent).toContain('needs you');
    expect(within(panel()).queryByRole('button', { name: /Allow/ })).toBeNull();
    // The desktop notification about it (main's artifacts.openRequested) opens the artifact with it selected.
    const detach = connectArtifactOpenRequests();
    try {
      act(() =>
        listeners.get('artifacts.openRequested')?.forEach((fn) => fn({ id: 'a-site', agentId: 'plan' })),
      );
    } finally {
      detach();
    }
    expect(tab(/Rework the hero/).getAttribute('aria-selected')).toBe('true');
    expect(within(panel()).queryByTestId('conversation-needs-you')).toBeNull();
    expect((await within(panel()).findAllByRole('button', { name: /Allow/ })).length).toBeGreaterThan(0);
  });

  it('New conversation starts another alongside: the others keep going and the new one is selected', async () => {
    two();
    startAgent = () => agentSummary({ id: 'third', title: 'Add a FAQ', status: 'running', createdAt: now });
    await open(/Pricing page/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'New conversation' }));
    // Nothing stops or ends; a "New conversation" tab with the first-message composer.
    expect(calls('agents.stop')).toEqual([]);
    expect(calls('agents.archive')).toEqual([]);
    expect(tab(/^New conversation$/).getAttribute('aria-selected')).toBe('true');
    // The draft tab has no ×; the live ones keep theirs.
    expect(within(panel()).queryByRole('button', { name: 'End New conversation' })).toBeNull();
    expect(within(panel()).getAllByRole('button', { name: /^End / })).toHaveLength(2);
    const box =within(panel()).getByLabelText('Message a new agent for this artifact');
    fireEvent.change(box, { target: { value: 'Add a FAQ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    await waitFor(() => expect(tab(/Add a FAQ/).getAttribute('aria-selected')).toBe('true'));
    expect(tabs()).toHaveLength(3);
    expect(useAgents.getState().byId.plan?.status).toBe('running');
    // At the cap: New conversation is off, saying which one to end.
    const button = within(panel()).getByRole('button', { name: 'New conversation' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toMatch(
      /already has 3 live conversations, the most at once\. End one first \("Make the prices bigger", for example\)/,
    );
  });

  it("a tab's × ends it (to History without Archived) without selecting it first; Undo brings it back as a live tab", async () => {
    two();
    await open(/Pricing page/);
    // No ⋯ menu box next to the tabs any more: only the tabs and New conversation.
    expect(within(panel()).queryByRole('button', { name: /Conversation menu/ })).toBeNull();
    expect(tab(/Rework the hero/).getAttribute('aria-selected')).toBe('true');
    const close = within(panel()).getByRole('button', { name: 'End Make the prices bigger' });
    expect(close.title).toBe('End conversation: it goes to History; you can continue it later.');
    fireEvent.click(close);
    await waitFor(() => expect(calls('agents.archive')).toEqual([{ agentId: 'chat' }]));
    expect(calls('agents.stop')).toEqual([]);
    await waitFor(() => expect(tabs().map((t) => t.textContent)).toEqual(['Rework the hero, Running']));
    // The other one is shown now.
    expect(tab(/Rework the hero/).getAttribute('aria-selected')).toBe('true');
    const t = useUi
      .getState()
      .toasts.find((x) => x.message === 'Ended "Make the prices bigger". It is in History');
    expect(t?.action?.label).toBe('Undo');
    expect(useUi.getState().toasts.some((x) => /Archived|on the Agents screen/.test(x.message))).toBe(false);

    archivedList = [
      AgentSummary.parse({
        ...agentSummary({ id: 'chat', title: 'Make the prices bigger', createdAt: now - 2000 }),
        archived: { at: now, reason: 'archived-by-user', worktreeRemoved: false },
      }),
    ];
    await act(async () => t!.action!.run());
    await waitFor(() => expect(calls('agents.unarchive')).toEqual([{ agentId: 'chat' }]));
    // Back as a live tab (selected), next to the one that kept going; nothing else ended.
    await waitFor(() => expect(tab(/Make the prices bigger/).getAttribute('aria-selected')).toBe('true'));
    expect(tabs()).toHaveLength(2);
    expect(calls('agents.archive')).toHaveLength(1);
    expect(useUi.getState().toasts.some((x) => x.message === '"Make the prices bigger" is back')).toBe(true);
  });

  it('End conversation on one that works asks to stop it first, then stops and ends it', async () => {
    two();
    await open(/Pricing page/);
    const close = within(panel()).getByRole('button', { name: 'End Rework the hero' });
    expect(close.title).toMatch(/^End conversation: stops its turn first\./);
    fireEvent.click(close);
    const dialog = await screen.findByRole('dialog', { name: 'Stop it and end the conversation?' });
    expect(calls('agents.stop')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop and end the conversation' }));
    await waitFor(() => expect(calls('agents.archive')).toEqual([{ agentId: 'plan' }]));
    expect(
      invoke.mock.calls.map((c) => c[0]).filter((c) => c === 'agents.stop' || c === 'agents.archive'),
    ).toEqual(['agents.stop', 'agents.archive']);
  });

  it('a middle click on a tab ends it like its × (no autoscroll): at once when idle, Stop first while it works', async () => {
    two();
    await open(/Pricing page/);
    const middle = (el: HTMLElement) => {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 });
      fireEvent(el, down);
      expect(down.defaultPrevented).toBe(true);
      fireEvent.mouseUp(el, { button: 1 });
      fireEvent(el, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    };
    // A right click (button 2) on a tab ends nothing.
    fireEvent(tab(/Make the prices bigger/), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 }));
    expect(calls('agents.archive')).toEqual([]);
    // Working: Stop first.
    middle(tab(/Rework the hero/));
    const dialog = await screen.findByRole('dialog', { name: 'Stop it and end the conversation?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop it and end the conversation?' })).toBeNull());
    expect(calls('agents.stop')).toEqual([]);
    expect(calls('agents.archive')).toEqual([]);
    // Idle: it ends at once, and the selection does not move to it.
    middle(tab(/Make the prices bigger/));
    await waitFor(() => expect(calls('agents.archive')).toEqual([{ agentId: 'chat' }]));
    expect(calls('agents.stop')).toEqual([]);
    await waitFor(() => expect(tabs().map((t) => t.textContent)).toEqual(['Rework the hero, Running']));
    expect(tab(/Rework the hero/).getAttribute('aria-selected')).toBe('true');
  });

  it('the last conversation ended: the panel is ready for a new one', async () => {
    withAgent({ status: 'done' });
    await open(/Pricing page/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'End Edit Pricing page' }));
    await waitFor(() => expect(calls('agents.archive')).toEqual([{ agentId: 'ag-art' }]));
    expect(await within(panel()).findByLabelText('Message a new agent for this artifact')).toBeTruthy();
    expect(within(panel()).queryByRole('tablist')).toBeNull();
  });
});

describe('History (the artifact\'s conversations)', () => {
  const H = 3_600_000;
  const ended = (id: string, title: string, at: number) =>
    agentSummary({ id, title, artifactId: 'a-doc', status: 'done', createdAt: at, updatedAt: at + 60_000, archived: { at: at + 120_000, reason: 'completed', worktreeRemoved: false } });
  const setup = () => {
    archivedList = [ended('c1', 'Add a summary', now - 3 * H), ended('c3', 'Fix the limits list', now - 1 * H), ended('c2', 'Shorten the intro', now - 2 * H)];
    versions = [
      { version: 7, ts: now, author: 'agent:c3' },
      { version: 6, ts: now, author: 'agent:c3' },
      { version: 5, ts: now, author: 'user' },
      { version: 4, ts: now, author: 'agent:c2' },
      { version: 3, ts: now, author: 'agent:c1' },
      { version: 2, ts: now, author: 'agent:c1' },
      { version: 1, ts: now, author: 'user' },
    ];
    arts['a-doc'] = { meta: meta('a-doc', 'Retry design', 'doc', { version: 7 }), content: DOC };
  };
  const rowsOf = async () => within(await within(panel()).findByRole('region', { name: 'Conversation history' })).findAllByRole('button', { name: /started/ });

  it('lists every conversation newest first, titled from its first message, with the versions it wrote; keyboard only', async () => {
    setup();
    const detach = keymap.attach(window);
    try {
      await open(/Retry design/);
      const button = within(panel()).getByRole('button', { name: 'Conversation history' });
      expect(button.getAttribute('title')).toMatch(/^Conversation history \(.*Shift.*H\)$/);
      // The shortcut opens it (from anywhere in the view, the composer too).
      fireEvent.keyDown(window, { key: 'H', ctrlKey: true, shiftKey: true });
      const rows = await rowsOf();
      expect(calls('agents.listArchived')).toContainEqual({ artifactId: 'a-doc', limit: 200 });
      expect(rows.map((r) => r.querySelector('[title]')?.textContent)).toEqual(['Fix the limits list', 'Shorten the intro', 'Add a summary']);
      expect(rows[0]!.textContent).toContain('Wrote v6–v7');
      expect(rows[1]!.textContent).toContain('Wrote v4');
      expect(rows[2]!.textContent).toContain('Wrote v2–v3');
      expect(rows[0]!.textContent).toMatch(/Ended · started 1h ago · active 58m ago · Opus/);
      // Arrow keys, Home / End move between rows; the newest has focus first.
      await waitFor(() => expect(document.activeElement).toBe(rows[0]));
      fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(rows[1]);
      fireEvent.keyDown(rows[1]!, { key: 'End' });
      expect(document.activeElement).toBe(rows[2]);
      fireEvent.keyDown(rows[2]!, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(rows[1]);
      fireEvent.keyDown(rows[1]!, { key: 'Home' });
      expect(document.activeElement).toBe(rows[0]);
      // Esc closes it and gives focus back to the button; the view stays open.
      fireEvent.keyDown(rows[0]!, { key: 'Escape' });
      await waitFor(() => expect(within(panel()).queryByRole('region', { name: 'Conversation history' })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(screen.getByRole('region', { name: /\(open\)/ })).toBeTruthy();
      // The shortcut toggles it.
      fireEvent.keyDown(window, { key: 'H', ctrlKey: true, shiftKey: true });
      await rowsOf();
      fireEvent.keyDown(window, { key: 'H', ctrlKey: true, shiftKey: true });
      await waitFor(() => expect(within(panel()).queryByRole('region', { name: 'Conversation history' })).toBeNull());
    } finally {
      detach();
    }
  });

  it('lists live conversations at the top; opening a live one selects its tab', async () => {
    setup();
    withAgent({
      id: 'live',
      title: 'Make it shorter',
      artifactId: 'a-doc',
      status: 'ready-for-review',
      createdAt: now - 5 * H,
    });
    useAgents
      .getState()
      .applySummary(
        agentSummary({
          id: 'live2',
          title: 'Fix the title',
          artifactId: 'a-doc',
          status: 'running',
          createdAt: now - 4 * H,
        }),
      );
    await open(/Retry design/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    const rows = await rowsOf();
    expect(rows.map((r) => r.querySelector('[title]')?.textContent)).toEqual([
      'Fix the title',
      'Make it shorter',
      'Fix the limits list',
      'Shorten the intro',
      'Add a summary',
    ]);
    fireEvent.click(rows[1]!);
    await waitFor(() =>
      expect(within(panel()).queryByRole('region', { name: 'Conversation history' })).toBeNull(),
    );
    expect(
      within(within(panel()).getByRole('tablist', { name: 'Conversations' }))
        .getByRole('tab', { name: /Make it shorter/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('opens an earlier conversation read-only; Continue brings it back alongside the live one (nothing ends), and the next message goes to it', async () => {
    setup();
    withAgent({
      id: 'live',
      title: 'Make it shorter',
      artifactId: 'a-doc',
      status: 'running',
      createdAt: now,
    });
    await open(/Retry design/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    const rows = await rowsOf();
    expect(rows).toHaveLength(4);
    expect(rows[0]!.textContent).toMatch(/Make it shorter.*Live/);
    expect(rows[0]!.getAttribute('aria-current')).toBe('true');
    fireEvent.click(rows[2]!);
    // Its transcript, read-only (no composer).
    expect(await within(panel()).findByRole('region', { name: 'Earlier conversation transcript' })).toBeTruthy();
    await waitFor(() => expect(calls('agents.events')).toContainEqual(expect.objectContaining({ agentId: 'c2' })));
    expect(within(panel()).getByRole('heading', { name: 'Shorten the intro' })).toBeTruthy();
    expect(within(panel()).queryByLabelText('Message this agent')).toBeNull();
    expect(within(panel()).getByText(/comes back as a tab next to the live conversations/)).toBeTruthy();

    fireEvent.click(within(panel()).getByRole('button', { name: 'Continue this conversation' }));
    await waitFor(() => expect(calls('agents.unarchive')).toEqual([{ agentId: 'c2' }]));
    // Nothing stopped or ended: the running one keeps going.
    expect(calls('agents.stop')).toEqual([]);
    expect(calls('agents.archive')).toEqual([]);
    await waitFor(() =>
      expect(useUi.getState().toasts.some((x) => x.message === 'Continuing "Shorten the intro"')).toBe(true),
    );

    // The panel shows it live and selected: the next message goes to that same agent (its CLI session).
    const tablist = within(panel()).getByRole('tablist', { name: 'Conversations' });
    await waitFor(() =>
      expect(
        within(tablist)
          .getByRole('tab', { name: /Shorten the intro/ })
          .getAttribute('aria-selected'),
      ).toBe('true'),
    );
    expect(within(tablist).getAllByRole('tab')).toHaveLength(2);
    const box = await within(panel()).findByLabelText('Message this agent');
    fireEvent.change(box, { target: { value: 'Also shorten the limits' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    expect(calls('agents.send')[0]).toMatchObject({ agentId: 'c2', message: { kind: 'text', text: 'Also shorten the limits' } });
  });

  it('Continue is off at the cap, saying which conversation to end first', async () => {
    setup();
    const live = Array.from({ length: MAX_LIVE_ARTIFACT_CONVERSATIONS }, (_, i) =>
      agentSummary({
        id: `l${i}`,
        title: `Live ${i}`,
        artifactId: 'a-doc',
        status: 'running',
        createdAt: now - i,
      }),
    );
    useAgents.setState({
      byId: Object.fromEntries(live.map((a) => [a.id, a])),
      order: live.map((a) => a.id),
    });
    await open(/Retry design/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    fireEvent.click((await rowsOf())[MAX_LIVE_ARTIFACT_CONVERSATIONS]!);
    const button = (await within(panel()).findByRole('button', {
      name: 'Continue this conversation',
    })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(
      within(panel()).getByText(
        /already has 3 live conversations, the most at once\. End one first \("Live 2", for example\)/,
      ),
    ).toBeTruthy();
  });

  it("Compare on a row opens the view's Compare between the version before the conversation and its last one", async () => {
    setup();
    await open(/Retry design/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    await rowsOf();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Compare v3 with v4 (Shorten the intro)' }));
    const viewer = screen.getByRole('region', { name: /\(open\)/ });
    await waitFor(() => expect(within(viewer).getByRole('radio', { name: 'Compare' }).getAttribute('aria-checked')).toBe('true'));
    // Compare is a lazy chunk.
    expect(((await within(viewer).findByRole('combobox', { name: 'From' }, { timeout: 5000 })) as HTMLSelectElement).value).toBe('3');
    expect((within(viewer).getByRole('combobox', { name: 'To' }) as HTMLSelectElement).value).toBe('4');
    expect(within(panel()).queryByRole('region', { name: 'Conversation history' })).toBeNull();
    // A conversation that wrote from v2 compares v1 with its last.
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    await rowsOf();
    expect(within(panel()).getByRole('button', { name: 'Compare v1 with v3 (Add a summary)' })).toBeTruthy();
  });

  it("on a design, a row's Compare opens Visual: both versions rendered, and it is counted", async () => {
    setup();
    archivedList = archivedList.map((a) => ({ ...a, artifactId: 'a-site' }));
    arts['a-site'] = { meta: meta('a-site', 'Pricing page', 'design', { version: 7 }), content: '<main><h2>Pricing that scales</h2></main>' };
    const viewer = await open(/Pricing page/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    await rowsOf();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Compare v3 with v4 (Shorten the intro)' }));
    const as = await within(viewer).findByRole('radiogroup', { name: 'Compare as' }, { timeout: 5000 });
    expect(within(as).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(within(viewer).getByTitle('Preview of Pricing page, v3').getAttribute('src')).toBe('oide-artifact://a-site/__oide/v/3/index.html'));
    expect(within(viewer).getByTitle('Preview of Pricing page, v4').getAttribute('src')).toBe('oide-artifact://a-site/__oide/v/4/index.html');
    expect(within(viewer).getByTestId('compare-to').textContent).toMatch(/^To v4 · .+ agent$/);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_compare_opened', props: { view: 'visual', kind: 'design' } });
    // From Code, another row's Compare opens Visual again.
    fireEvent.click(within(as).getByRole('radio', { name: 'Code' }));
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_compare_opened', props: { view: 'code', kind: 'design' } });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    await rowsOf();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Compare v1 with v3 (Add a summary)' }));
    await waitFor(() => expect(within(within(viewer).getByRole('radiogroup', { name: 'Compare as' })).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true'));
  });

  it('Delete on an ended row deletes it permanently once main confirms, and says so', async () => {
    setup();
    await open(/Retry design/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    await rowsOf();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Delete Add a summary permanently…' }));
    await waitFor(() => expect(calls('agents.deletePermanently')).toEqual([{ agentId: 'c1' }]));
    await waitFor(async () => expect(await rowsOf()).toHaveLength(2));
    expect(useUi.getState().toasts.map((t) => t.message)).toContain('Deleted the conversation "Add a summary".');
    expect(document.activeElement).toBe(within(panel()).getByRole('region', { name: 'Conversation history' }));
  });

  it('Delete keeps the conversation when the confirm is cancelled (one click never deletes)', async () => {
    setup();
    deleteConfirmed = false;
    await open(/Retry design/);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Conversation history' }));
    const before = (await rowsOf()).length;
    fireEvent.click(within(panel()).getByRole('button', { name: 'Delete Add a summary permanently…' }));
    await waitFor(() => expect(calls('agents.deletePermanently')).toEqual([{ agentId: 'c1' }]));
    expect(await rowsOf()).toHaveLength(before);
    expect(useUi.getState().toasts).toEqual([]);
  });
});

describe('Preview size (designs)', () => {
  /** Every element measures `w` x `h` (jsdom lays nothing out): the preview pane's size. */
  const paneOf = (w: number, h: number) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(w);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(h);
  };
  afterEach(() => vi.restoreAllMocks());

  async function openDesign() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    return { viewer, frame };
  }

  it('renders the frame at 390px for Mobile, remembers it across Code and back, and reports the size', async () => {
    paneOf(1000, 700);
    const { viewer, frame } = await openDesign();
    const sizes = within(viewer).getByRole('radiogroup', { name: 'Size' });
    expect(within(sizes).getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
    expect(within(viewer).getByText('1000 px')).toBeTruthy();
    fireEvent.click(within(sizes).getByRole('radio', { name: 'Mobile 390' }));
    expect(frame.style.width).toBe('390px');
    expect(frame.style.transform).toBe('');
    // Centred in the 1000px pane.
    expect(frame.style.left).toBe('305px');
    expect(within(viewer).getByText('390 px')).toBeTruthy();
    expect(within(viewer).queryByText(/Scaled to/)).toBeNull();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_preview_size', props: { size: 'mobile', landscape: false, where: 'preview', via: 'click' } });

    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    expect(await within(viewer).findByLabelText('Source of Pricing page')).toBeTruthy();
    expect(within(viewer).queryByRole('radiogroup', { name: 'Size' })).toBeNull();
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Preview' }));
    const back = within(viewer).getByRole('radiogroup', { name: 'Size' });
    expect(within(back).getByRole('radio', { name: 'Mobile 390' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(viewer.querySelector('iframe')?.style.width).toBe('390px'));
    expect(usePreviewSizes.getState().byArtifact['a-site']?.size).toBe('mobile');
  });

  it('moves with the arrow keys and Home like the View switch', async () => {
    paneOf(1000, 700);
    const { viewer } = await openDesign();
    const sizes = within(viewer).getByRole('radiogroup', { name: 'Size' });
    fireEvent.keyDown(within(sizes).getByRole('radio', { name: 'Fit' }), { key: 'ArrowRight' });
    expect(within(sizes).getByRole('radio', { name: 'Desktop 1440' }).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(within(sizes).getByRole('radio', { name: 'Desktop 1440' }));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(within(sizes).getByRole('radio', { name: 'Custom' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(within(sizes).getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
  });

  it('scales a size wider than the pane down, says so, and places a pick and its pin on the clicked element', async () => {
    paneOf(576, 600);
    const { viewer, frame } = await openDesign();
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Tablet 768' }));
    expect(frame.style.width).toBe('768px');
    expect(frame.style.transform).toBe('scale(0.75)');
    // The scaled frame still fills the pane's height: 600 / 0.75.
    expect(frame.style.height).toBe('800px');
    expect(within(viewer).getByRole('note').textContent).toBe('Scaled to 75%');

    const toggle = within(viewer).getByRole('button', { name: 'Comment' });
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(toggle);
    // The picker reports in the frame's own CSS pixels (a 768 x 800 viewport).
    const picked = { type: 'oide-picked', selector: 'main > h2', tag: 'h2', text: 'Pricing that scales', page: 'index.html', rect: { x: 200, y: 100, w: 100, h: 40 }, viewport: { w: 768, h: 800 } };
    act(() => void window.dispatchEvent(new MessageEvent('message', { data: picked, source: frame.contentWindow })));
    const form = await within(viewer).findByRole('dialog', { name: 'Comment on the preview' });
    // At 75%: the element is at (150, 75) and 30px high in the pane; the form goes just below it.
    expect(form.style.left).toBe('150px');
    expect(form.style.top).toBe('111px');
    fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: 'Stack the columns.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(useArtifactFeedback.getState().pins['a-site']?.[0]).toMatchObject({ n: 1, selector: 'main > h2', width: 768 });
  });

  it('sets a Custom width or width × height, turns it to landscape, and keeps it across a restart', async () => {
    paneOf(2000, 900);
    const { viewer, frame } = await openDesign();
    const sizes = within(viewer).getByRole('radiogroup', { name: 'Size' });
    const landscape = within(viewer).getByRole('button', { name: 'Landscape' }) as HTMLButtonElement;
    expect(landscape.disabled).toBe(true);
    fireEvent.click(within(sizes).getByRole('radio', { name: 'Custom' }));
    const field = within(viewer).getByRole('textbox', { name: /Custom size/ }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: '1440' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(frame.style.width).toBe('1440px');
    // Out of bounds or not a size: marked, not used.
    fireEvent.change(field, { target: { value: '99999' } });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.blur(field);
    expect(frame.style.width).toBe('1440px');
    fireEvent.change(field, { target: { value: '375×667' } });
    fireEvent.blur(field);
    expect(frame.style.width).toBe('375px');
    expect(landscape.disabled).toBe(false);
    fireEvent.click(landscape);
    expect(landscape.getAttribute('aria-pressed')).toBe('true');
    expect(frame.style.width).toBe('667px');
    expect(within(viewer).getByText('667 px')).toBeTruthy();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_preview_size', props: { size: 'custom', landscape: true, where: 'preview', via: 'click' } });
    // Kept on this computer, never with the design; a fresh store (as after a restart) reads it back.
    const stored = JSON.parse(localStorage.getItem(PREVIEW_SIZE_KEY) ?? '{}') as Record<string, unknown>;
    expect(stored['a-site']).toEqual({ size: 'custom', custom: { w: 375, h: 667 }, landscape: true });
    usePreviewSizes.setState({ byArtifact: readPreviewSizes() });
    expect(usePreviewSizes.getState().byArtifact['a-site']).toEqual({ size: 'custom', custom: { w: 375, h: 667 }, landscape: true });
  });

  it('has a shortcut per size (0 Fit, 1 Desktop, 2 Tablet, 3 Mobile, 4 Custom) and Shift+R for landscape', async () => {
    paneOf(2000, 900);
    const { viewer, frame } = await openDesign();
    const detach = keymap.attach(window);
    onTestFinished(detach);
    const sizes = within(viewer).getByRole('radiogroup', { name: 'Size' });
    fireEvent.keyDown(document.body, { key: '3' });
    expect(within(sizes).getByRole('radio', { name: 'Mobile 390' }).getAttribute('aria-checked')).toBe('true');
    expect(frame.style.width).toBe('390px');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_preview_size', props: { size: 'mobile', landscape: false, where: 'preview', via: 'key' } });
    fireEvent.keyDown(document.body, { key: 'R', shiftKey: true });
    // Mobile turned: 844 x 390.
    expect(frame.style.width).toBe('844px');
    fireEvent.keyDown(document.body, { key: '2' });
    expect(frame.style.width).toBe('1024px');
    fireEvent.keyDown(document.body, { key: 'R', shiftKey: true });
    expect(frame.style.width).toBe('768px');
    fireEvent.keyDown(document.body, { key: '1' });
    expect(frame.style.width).toBe('1440px');
    fireEvent.keyDown(document.body, { key: '4' });
    expect(within(sizes).getByRole('radio', { name: 'Custom' }).getAttribute('aria-checked')).toBe('true');
    expect(frame.style.width).toBe('1280px');
    // Not while typing in the Custom field.
    const field = within(viewer).getByRole('textbox', { name: /Custom size/ });
    fireEvent.keyDown(field, { key: '0' });
    expect(within(sizes).getByRole('radio', { name: 'Custom' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(document.body, { key: '0' });
    expect(within(sizes).getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
  });

  it('opens a custom-width Canvas frame in Preview at its width (Custom), a named one at its size', async () => {
    paneOf(2000, 900);
    useCanvasLayouts.getState().setLayout('a-site', {
      frames: [
        { id: 'c', page: 'index.html', width: 1000, x: 0, y: 0 },
        { id: 'm', page: 'index.html', width: 390, x: 1200, y: 0 },
      ],
    });
    const { viewer } = await openDesign();
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Canvas' }));
    fireEvent.doubleClick(await within(viewer).findByText('index.html · 1000 px'));
    const sizes = await within(viewer).findByRole('radiogroup', { name: 'Size' });
    expect(within(sizes).getByRole('radio', { name: 'Custom' }).getAttribute('aria-checked')).toBe('true');
    expect((within(viewer).getByRole('textbox', { name: /Custom size/ }) as HTMLInputElement).value).toBe('1000');
    await waitFor(() => expect(viewer.querySelector('iframe')?.style.width).toBe('1000px'));
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_preview_size', props: { size: 'custom', landscape: false, where: 'canvas', via: 'click' } });

    fireEvent.click(within(viewer).getByRole('radio', { name: 'Canvas' }));
    fireEvent.doubleClick(await within(viewer).findByText('index.html · Mobile'));
    const again = await within(viewer).findByRole('radiogroup', { name: 'Size' });
    expect(within(again).getByRole('radio', { name: 'Mobile 390' }).getAttribute('aria-checked')).toBe('true');
    // The Custom width is kept for the next time Custom is picked.
    expect(usePreviewSizes.getState().byArtifact['a-site']).toEqual({ size: 'mobile', custom: { w: 1000 }, landscape: false });
  });

  it('is not offered for docs', async () => {
    const viewer = await open(/Retry design/);
    expect(within(viewer).getByRole('radiogroup', { name: 'View' })).toBeTruthy();
    expect(within(viewer).queryByRole('radiogroup', { name: 'Size' })).toBeNull();
  });
});

describe('Comment pins kept across restarts', () => {
  const pin = (extra: Partial<ArtifactPin> = {}): ArtifactPin => ({ id: 'p1', n: 1, page: 'index.html', selector: 'main > h2', tag: 'h2', text: 'Pricing that scales', comment: 'Tighter spacing.', checked: true, ...extra });
  /** Quit and start oIDE again: the in-memory pins are gone, main's database is not. */
  const restart = () => {
    cleanup();
    useArtifactFeedback.getState().reset();
  };

  it('reads the stored pins when the artifact opens, keeps new ones, and still has them after a restart', async () => {
    storedPins['a-site'] = [pin()];
    await open(/Pricing page/);
    const tray = await within(panel()).findByRole('region', { name: 'Feedback' });
    expect(within(tray).getByText('Tighter spacing.')).toBeTruthy();
    expect(within(tray).getByRole('button', { name: 'Send 1 to agent' })).toBeTruthy();
    act(() => void useArtifactFeedback.getState().add('a-site', { page: 'index.html', selector: 'main > p', tag: 'p', text: 'Some words', comment: 'Drop this.' }));
    // The new pin numbers on after the stored one and is written with it.
    await waitFor(() => expect(storedPins['a-site']?.map((p) => [p.n, p.comment])).toEqual([[1, 'Tighter spacing.'], [2, 'Drop this.']]));

    restart();
    await open(/Pricing page/);
    const again = await within(panel()).findByRole('region', { name: 'Feedback' });
    expect(within(again).getByText('Tighter spacing.')).toBeTruthy();
    expect(within(again).getByText('Drop this.')).toBeTruthy();
    expect(within(again).getByRole('button', { name: 'Send 2 to agent' })).toBeTruthy();
  });

  it("offers Resolve and Reopen once the agent's next version lands; Reopen makes it sendable again", async () => {
    withAgent();
    arts['a-site']!.meta = meta('a-site', 'Pricing page', 'design', { version: 4 });
    versions = [
      { version: 4, ts: now, author: 'agent:ag-art' },
      { version: 3, ts: now - 60_000, author: 'user' },
    ];
    storedPins['a-site'] = [
      pin({ checked: false, sent: { version: 3, agentId: 'ag-art', at: now - 30_000 } }),
      pin({ id: 'p2', n: 2, comment: 'Darker footer.', checked: false, sent: { version: 3, agentId: 'ag-art', at: now - 30_000 } }),
    ];
    await open(/Pricing page/);
    const tray = await within(panel()).findByRole('region', { name: 'Feedback' });
    expect(within(tray).getAllByText('Addressed in v4?')).toHaveLength(2);
    expect(within(tray).queryByRole('button', { name: /Send \d+ to agent/ })).toBeNull();

    fireEvent.click(within(tray).getByRole('button', { name: 'Resolve comment 1' }));
    expect(within(tray).queryByText('Tighter spacing.')).toBeNull();
    const show = within(tray).getByRole('button', { name: 'Show 1 resolved' });
    await waitFor(() => expect(storedPins['a-site']?.[0]?.resolved).toBe(true));

    // Reopen: back to not sent, ticked, and sent with the next Send.
    fireEvent.click(within(tray).getByRole('button', { name: 'Reopen comment 2' }));
    fireEvent.click(show);
    expect(within(tray).getByText('Tighter spacing.')).toBeTruthy();
    fireEvent.click(within(tray).getByRole('button', { name: 'Send 1 to agent' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    expect((calls('agents.send')[0]!.message as { text: string }).text).toContain('Darker footer.');
    await waitFor(() => expect(storedPins['a-site']?.find((p) => p.id === 'p2')?.sent).toMatchObject({ version: 4, agentId: 'ag-art' }));
  });

  it('keeps a sent pin as Sent while only someone else has saved since', async () => {
    withAgent();
    arts['a-site']!.meta = meta('a-site', 'Pricing page', 'design', { version: 4 });
    versions = [
      { version: 4, ts: now, author: 'user' },
      { version: 3, ts: now - 60_000, author: 'user' },
    ];
    storedPins['a-site'] = [pin({ checked: false, sent: { version: 3, agentId: 'ag-art', at: now - 30_000 } })];
    await open(/Pricing page/);
    const tray = await within(panel()).findByRole('region', { name: 'Feedback' });
    expect(within(tray).getByRole('button', { name: /Sent · v3/ })).toBeTruthy();
    expect(within(tray).queryByText(/Addressed in/)).toBeNull();
  });
});

describe('Point and comment', () => {
  const picked = (extra: Record<string, unknown> = {}) => ({
    type: 'oide-picked',
    selector: 'main > h2',
    tag: 'h2',
    text: 'Pricing that scales',
    page: 'index.html',
    rect: { x: 40, y: 30, w: 300, h: 40 },
    viewport: { w: 1000, h: 700 },
    ...extra,
  });
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));

  async function commentOnDesign() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    const toggle = within(viewer).getByRole('button', { name: 'Comment' });
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-pick-mode', on: true }, '*'));
    return { viewer, frame, toFrame };
  }

  it("opens the comment form for a pick from the preview's own frame, and ignores other sources and bad messages", async () => {
    const { viewer, frame } = await commentOnDesign();
    post(picked(), window);
    post(picked(), null);
    post({ type: 'oide-picked', selector: 'h2' }, frame.contentWindow);
    post({ type: 'something-else' }, frame.contentWindow);
    expect(within(viewer).queryByRole('dialog', { name: 'Comment on the preview' })).toBeNull();

    post(picked(), frame.contentWindow);
    const form = await within(viewer).findByRole('dialog', { name: 'Comment on the preview' });
    expect(within(form).getByText('index.html › `main > h2`')).toBeTruthy();
    fireEvent.keyDown(within(form).getByLabelText('What should change here?'), { key: 'Escape' });
    expect(within(viewer).queryByRole('dialog', { name: 'Comment on the preview' })).toBeNull();
  });

  it('pins two comments, sends only the ticked one, and tells the frame where the markers go', async () => {
    withAgent();
    const { viewer, frame, toFrame } = await commentOnDesign();
    for (const [selector, comment] of [
      ['main > h2', 'Make this heading smaller and left-aligned.'],
      ['main > p', 'Drop this paragraph.'],
    ] as const) {
      post(picked({ selector, text: selector === 'main > h2' ? 'Pricing that scales' : 'Some words' }), frame.contentWindow);
      const form = await within(viewer).findByRole('dialog', { name: 'Comment on the preview' });
      fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: comment } });
      fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    }
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-pins', pins: [{ n: 1, selector: 'main > h2' }, { n: 2, selector: 'main > p' }] }, '*'));
    // The picker reloads (a save, another page): it gets the mode and the pins again.
    toFrame.mockClear();
    post({ type: 'oide-picker-ready', page: 'index.html' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-pick-mode', on: true }, '*');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-pins', pins: [{ n: 1, selector: 'main > h2' }, { n: 2, selector: 'main > p' }] }, '*');

    const tray = within(panel()).getByRole('region', { name: 'Feedback' });
    fireEvent.click(within(tray).getByRole('checkbox', { name: 'Send comment 2' }));
    fireEvent.click(within(tray).getByRole('button', { name: 'Send 1 to agent' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    const text = (calls('agents.send')[0]!.message as { text: string }).text;
    expect(text).toBe('Feedback on the preview of Pricing page (v3):\n\n1. index.html › `main > h2` ("Pricing that scales"): Make this heading smaller and left-aligned.\n\nChange the artifact to address this point.');
    expect(text).not.toContain('Drop this paragraph');
    // The sent one stays, marked sent on the version shown (Sent · v3, collapsed); the unticked one stays to send later.
    await waitFor(() => expect(useArtifactFeedback.getState().pins['a-site']?.map((p) => [p.comment, p.sent?.version, p.sent?.agentId])).toEqual([
      ['Make this heading smaller and left-aligned.', 3, 'ag-art'],
      ['Drop this paragraph.', undefined, undefined],
    ]));
    const sentGroup = within(tray).getByRole('button', { name: /Sent · v3/ });
    expect(sentGroup.getAttribute('aria-expanded')).toBe('false');
    expect(within(tray).queryByText('Make this heading smaller and left-aligned.')).toBeNull();
    fireEvent.click(sentGroup);
    expect(within(tray).getByText('Make this heading smaller and left-aligned.')).toBeTruthy();
    expect(within(tray).getByRole('button', { name: 'Send 0 to agent' })).toBeTruthy();
    // Kept in main's database for the next start.
    await waitFor(() => expect(storedPins['a-site']?.[0]?.sent).toMatchObject({ version: 3, agentId: 'ag-art' }));
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_agent_message', props: { kind: 'design', feedback: 1, has_text: false } });
  });

  it('starts the agent with the comments when there is none yet', async () => {
    const { viewer, frame } = await commentOnDesign();
    post(picked(), frame.contentWindow);
    const form = await within(viewer).findByRole('dialog', { name: 'Comment on the preview' });
    fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: 'Bigger.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    fireEvent.change(within(panel()).getByLabelText('Message a new agent for this artifact'), { target: { value: 'Keep the colours.' } });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Send 1 to agent' }));
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(calls('artifacts.startAgent')[0]!.text).toBe('Feedback on the preview of Pricing page (v3):\n\n1. index.html › `main > h2` ("Pricing that scales"): Bigger.\n\nKeep the colours.\n\nChange the artifact to address this point.');
  });

  it('turns Comment off with Esc from the frame', async () => {
    const { viewer, frame } = await commentOnDesign();
    post({ type: 'oide-pick-cancel' }, frame.contentWindow);
    expect(within(viewer).getByRole('button', { name: 'Comment' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('picks a block of a doc by click, with the heading above it, and marks it', async () => {
    const viewer = await open(/Retry design/);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Comment' }));
    const region = within(viewer).getByRole('region', { name: 'Preview of Retry design' });
    fireEvent.click(within(region).getByText('Five attempts'));
    const form = await within(viewer).findByRole('dialog', { name: 'Comment on the preview' });
    expect(within(form).getByText('Under "Limits" › list item')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: 'Say three.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(within(region).getByText('Five attempts').getAttribute('data-oide-pin')).toBe('1');
    const tray = within(panel()).getByRole('region', { name: 'Feedback' });
    expect(within(tray).getByText('Say three.')).toBeTruthy();
    fireEvent.click(within(tray).getByRole('button', { name: 'Remove comment 1' }));
    expect(within(panel()).queryByRole('region', { name: 'Feedback' })).toBeNull();
    expect(within(region).getByText('Five attempts').getAttribute('data-oide-pin')).toBeNull();
  });

  it("pins a picked table on its box (the scrolling box inside would clip the badge) and a heading on itself", async () => {
    arts['a-doc'] = { meta: meta('a-doc', 'Retry design', 'doc'), content: `${DOC}\n\n| Attempt | Wait |\n| --- | --- |\n| 1 | \`packages/agent-core/src/retry.ts\` |` };
    const viewer = await open(/Retry design/);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Comment' }));
    const region = within(viewer).getByRole('region', { name: 'Preview of Retry design' });
    const addComment = async (text: string) => {
      const form = await within(viewer).findByRole('dialog', { name: 'Comment on the preview' });
      fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: text } });
      fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    };
    fireEvent.click(within(region).getByText('Wait'));
    expect(await within(viewer).findByText('Under "Limits" › table')).toBeTruthy();
    await addComment('Add a column.');
    const table = within(region).getByRole('table');
    expect(table.getAttribute('data-oide-pin')).toBeNull();
    expect(table.closest('.oide-md-table')?.getAttribute('data-oide-pin')).toBe('1');
    fireEvent.click(within(region).getByRole('heading', { name: 'Limits' }));
    await addComment('Rename.');
    expect(within(region).getByRole('heading', { name: 'Limits' }).getAttribute('data-oide-pin')).toBe('2');
  });

  it('cannot comment on a design preview that main does not serve (no picker in srcdoc)', async () => {
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command: string, input: unknown) => (command === 'artifacts.previewUrl' ? null : base(command, input)));
    const viewer = await open(/Pricing page/);
    const toggle = within(viewer).getByRole('button', { name: 'Comment' }) as HTMLButtonElement;
    await waitFor(() => expect(viewer.querySelector('iframe[srcdoc]')).toBeTruthy());
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-describedby')).toBeTruthy();
    invoke.mockImplementation(base);
  });
});

describe('Outline (docs)', () => {
  const LONG = '# Design rules\n\nIntro.\n\n## 1. Colours\n\n### Surfaces (ground)\n\nText.\n\n## 2. Type\n\nMore.\n\n## 2. Type\n\nAgain.';

  it('lists the headings of a doc with three or more and scrolls to the one picked', async () => {
    arts['a-doc'] = { meta: meta('a-doc', 'Retry design', 'doc'), content: LONG };
    const scrolled: string[] = [];
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const before = proto.scrollIntoView;
    proto.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.id);
    };
    try {
      const viewer = await open(/Retry design/);
      fireEvent.click(within(viewer).getByRole('button', { name: 'Outline' }));
      const menu = within(viewer).getByRole('menu', { name: 'Outline' });
      expect(within(menu).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Design rules', '1. Colours', 'Surfaces (ground)', '2. Type', '2. Type']);
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Surfaces (ground)' }));
      expect(scrolled).toEqual(['oide-h-surfaces-ground']);
      const region = within(viewer).getByRole('region', { name: 'Preview of Retry design' });
      expect(document.activeElement).toBe(within(region).getByRole('heading', { name: 'Surfaces (ground)' }));
      // A repeated heading has its own id, and picking the same one twice scrolls twice.
      fireEvent.click(within(viewer).getByRole('button', { name: 'Outline' }));
      fireEvent.click(within(viewer).getAllByRole('menuitem', { name: '2. Type' })[1]!);
      fireEvent.click(within(viewer).getByRole('button', { name: 'Outline' }));
      fireEvent.click(within(viewer).getAllByRole('menuitem', { name: '2. Type' })[1]!);
      expect(scrolled.slice(1)).toEqual(['oide-h-2-type-1', 'oide-h-2-type-1']);
      expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'doc_outline_jump', props: { headings: '2-5' } });
      // Code has no Outline.
      fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
      expect(within(viewer).queryByRole('button', { name: 'Outline' })).toBeNull();
    } finally {
      proto.scrollIntoView = before;
    }
  });

  it('shows no Outline on a doc with fewer than three headings', async () => {
    const viewer = await open(/Retry design/);
    expect(within(viewer).getByRole('region', { name: 'Preview of Retry design' })).toBeTruthy();
    expect(within(viewer).queryByRole('button', { name: 'Outline' })).toBeNull();
  });
});

describe('Select and Design panel', () => {
  const selected = (extra: Record<string, unknown> = {}) => ({
    type: 'oide-selected',
    selector: 'main.hero > h2.title',
    tag: 'h2',
    text: 'Pricing that scales',
    page: 'index.html',
    rect: { x: 16, y: 8, w: 320, h: 48 },
    viewport: { w: 1000, h: 700 },
    box: { margin: { top: 4, right: 0, bottom: 6, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 } },
    style: { display: 'block', fontFamily: 'Inter, sans-serif', fontSize: '24px', fontWeight: '600', lineHeight: '32px', letterSpacing: 'normal', textAlign: 'start', color: 'rgb(122, 162, 247)', backgroundColor: 'rgba(0, 0, 0, 0)', borderRadius: '10px', boxShadow: 'none', opacity: '1' },
    path: [
      { tag: 'body', label: '' },
      { tag: 'main', label: '.hero' },
    ],
    nav: { parent: true, child: false, prev: false, next: true },
    ...extra,
  });
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const designPanel = () => screen.queryByRole('complementary', { name: 'Design' });

  async function selectOnDesign() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    const select = within(viewer).getByRole('button', { name: 'Select' });
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(select);
    expect(select.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-mode', on: true }, '*'));
    return { viewer, frame, toFrame };
  }

  it("shows the selection from the preview's own frame in the Design panel, and ignores other sources and bad messages", async () => {
    const { frame } = await selectOnDesign();
    expect(within(designPanel()!).getByText(/Click an element in the preview/)).toBeTruthy();
    post(selected(), window);
    post(selected(), null);
    post({ ...selected(), rect: { x: 0, y: 0, w: -5, h: 1 } }, frame.contentWindow);
    post({ ...selected(), style: { fontSize: 'x'.repeat(400) } }, frame.contentWindow);
    post({ type: 'oide-selected', selector: 'h2' }, frame.contentWindow);
    expect(within(designPanel()!).getByText(/Click an element in the preview/)).toBeTruthy();

    post(selected(), frame.contentWindow);
    const panelEl = designPanel()!;
    const value = (name: string) => (within(panelEl).getByLabelText(name, { selector: 'input, select' }) as HTMLInputElement).value;
    expect(value('Width')).toBe('320px');
    expect(value('Height')).toBe('48px');
    expect(value('Font size')).toBe('24px');
    expect(value('Font weight')).toBe('600');
    expect(value('Text colour: hex')).toBe('#7AA2F7');
    expect(value('Margin top (Alt: all sides)')).toBe('4');
    expect(value('Margin bottom (Alt: all sides)')).toBe('6');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_select_used', props: { action: 'select' } });

    // Alt over another element: the distances, until Alt goes up.
    post({ type: 'oide-measure', tag: 'p', distances: { bottom: 24 } }, frame.contentWindow);
    const distance = within(panelEl).getByRole('region', { name: 'Distance' });
    expect(within(distance).getByText('p')).toBeTruthy();
    expect(within(distance).getByText('Down', { selector: 'dt' }).nextElementSibling?.textContent).toBe('24px');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_select_used', props: { action: 'measure' } });
    post({ type: 'oide-measure-end' }, frame.contentWindow);
    expect(within(panelEl).queryByRole('region', { name: 'Distance' })).toBeNull();
  });

  it('moves the selection from the panel: Shift+Enter selects the parent, the breadcrumb an ancestor', async () => {
    const { frame, toFrame } = await selectOnDesign();
    post(selected(), frame.contentWindow);
    const header = within(designPanel()!).getByRole('group', { name: 'Selected: h2, 320 × 48' });
    fireEvent.keyDown(header, { key: 'Enter', shiftKey: true });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-nav', to: 'parent' }, '*');
    // Tab goes to the next sibling; there is no child or previous one, so Enter and Shift+Tab are left alone.
    expect(fireEvent.keyDown(header, { key: 'Tab' })).toBe(false);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-nav', to: 'next' }, '*');
    toFrame.mockClear();
    expect(fireEvent.keyDown(header, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(header, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(toFrame).not.toHaveBeenCalled();
    const crumbs = within(designPanel()!).getByRole('navigation', { name: 'Ancestors' });
    fireEvent.click(within(crumbs).getByRole('button', { name: 'body' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-nav', to: 'up', levels: 2 }, '*');
  });

  it('Copy CSS and Copy as Tailwind put the selection on the clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { frame } = await selectOnDesign();
    post(selected(), frame.contentWindow);
    fireEvent.click(within(designPanel()!).getByRole('button', { name: 'Copy CSS' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenLastCalledWith(
      ['/* main.hero > h2.title */', 'width: 320px;', 'height: 48px;', 'margin: 4px 0 6px;', 'font-family: Inter, sans-serif;', 'font-size: 24px;', 'font-weight: 600;', 'line-height: 32px;', 'color: #7AA2F7;', 'border-radius: 10px;'].join('\n'),
    );
    fireEvent.click(within(designPanel()!).getByRole('button', { name: 'Copy as Tailwind' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenLastCalledWith("w-80 h-12 mt-1 mb-1.5 font-['Inter'] text-2xl font-semibold leading-8 text-[#7AA2F7] rounded-[10px]");
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_select_used', props: { action: 'copy_css' } });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_select_used', props: { action: 'copy_tailwind' } });
  });

  it('Comment and Select are one switch: at most one is on, and Esc leaves either', async () => {
    const { viewer, frame, toFrame } = await selectOnDesign();
    const detach = keymap.attach(window);
    try {
      const selectBtn = within(viewer).getByRole('button', { name: 'Select' });
      const commentBtn = within(viewer).getByRole('button', { name: 'Comment' });
      post(selected(), frame.contentWindow);
      toFrame.mockClear();
      fireEvent.click(commentBtn);
      expect(commentBtn.getAttribute('aria-pressed')).toBe('true');
      expect(selectBtn.getAttribute('aria-pressed')).toBe('false');
      expect(designPanel()).toBeNull();
      expect(toFrame.mock.calls.map((c) => c[0]).filter((m) => (m as { type: string }).type !== 'oide-tree-watch')).toEqual([
        { type: 'oide-select-mode', on: false },
        { type: 'oide-pick-mode', on: true },
      ]);
      // Select off and Layers closed: the frame stops reporting its tree.
      expect(toFrame).toHaveBeenCalledWith({ type: 'oide-tree-watch', on: false }, '*');
      // A selection while commenting is ignored.
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(commentBtn.getAttribute('aria-pressed')).toBe('false');
      expect(within(viewer).getByRole('heading', { name: 'Pricing page' })).toBeTruthy();

      // V and C from the keyboard, and from inside the frame.
      fireEvent.keyDown(document.body, { key: 'v' });
      expect(selectBtn.getAttribute('aria-pressed')).toBe('true');
      post({ type: 'oide-tool', tool: 'comment' }, frame.contentWindow);
      expect(commentBtn.getAttribute('aria-pressed')).toBe('true');
      fireEvent.keyDown(document.body, { key: 'v' });
      expect(selectBtn.getAttribute('aria-pressed')).toBe('true');
      expect(commentBtn.getAttribute('aria-pressed')).toBe('false');
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(selectBtn.getAttribute('aria-pressed')).toBe('false');
      // Esc pressed inside the frame leaves Select too.
      fireEvent.keyDown(document.body, { key: 'v' });
      post({ type: 'oide-pick-cancel' }, frame.contentWindow);
      expect(selectBtn.getAttribute('aria-pressed')).toBe('false');
      expect(designPanel()).toBeNull();
      // Off: a selection from the frame shows nothing.
      post(selected(), frame.contentWindow);
      expect(designPanel()).toBeNull();
    } finally {
      detach();
    }
  });

  it('Esc with a selection clears it and keeps Select on (the panel shows Styles); Esc again turns Select off', async () => {
    const { viewer, frame, toFrame } = await selectOnDesign();
    const detach = keymap.attach(window);
    try {
      const selectBtn = within(viewer).getByRole('button', { name: 'Select' });
      const header = () => within(designPanel()!).queryByRole('group', { name: /^Selected:/ });
      // Esc with focus outside the frame: the frame is told to clear its selection, Select stays on.
      post(selected(), frame.contentWindow);
      expect(header()).toBeTruthy();
      expect(within(designPanel()!).getByText(/Escape clears the selection; Escape again stops selecting\./)).toBeTruthy();
      toFrame.mockClear();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-clear' }, '*');
      expect(selectBtn.getAttribute('aria-pressed')).toBe('true');
      expect(header()).toBeNull();
      expect(within(designPanel()!).getByText(/Esc or a click on the empty page clears it\./)).toBeTruthy();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(selectBtn.getAttribute('aria-pressed')).toBe('false');

      // Esc inside the frame: the frame clears its selection and says so; its next Esc leaves Select.
      fireEvent.click(selectBtn);
      post(selected(), frame.contentWindow);
      expect(header()).toBeTruthy();
      post({ type: 'oide-deselected' }, frame.contentWindow);
      expect(header()).toBeNull();
      expect(selectBtn.getAttribute('aria-pressed')).toBe('true');
      post({ type: 'oide-pick-cancel' }, frame.contentWindow);
      expect(selectBtn.getAttribute('aria-pressed')).toBe('false');
    } finally {
      detach();
    }
  });

  it('is offered for designs only', async () => {
    const viewer = await open(/Retry design/);
    expect(within(viewer).getByRole('button', { name: 'Comment' })).toBeTruthy();
    expect(within(viewer).queryByRole('button', { name: 'Select' })).toBeNull();
  });
});

describe('Direct edits (Design panel)', () => {
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const designPanel = () => screen.getByRole('complementary', { name: 'Design' });
  const selected = (extra: Record<string, unknown> = {}) => ({
    type: 'oide-selected',
    selector: 'main > h2',
    tag: 'h2',
    text: 'Pricing that scales',
    page: 'index.html',
    rect: { x: 16, y: 8, w: 320, h: 48 },
    viewport: { w: 1000, h: 700 },
    box: { margin: { top: 0, right: 0, bottom: 0, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 } },
    style: { display: 'block', fontFamily: 'Inter, sans-serif', fontSize: '24px', fontWeight: '600', color: 'rgb(122, 162, 247)', backgroundColor: 'rgba(0, 0, 0, 0)', opacity: '1' },
    path: [{ tag: 'main', label: '' }],
    nav: { parent: true, child: false, prev: false, next: false },
    src: 'index.html:6',
    textOnly: true,
    ...extra,
  });
  const field = (name: string) => within(designPanel()).getByLabelText(name, { selector: 'input, select' }) as HTMLInputElement;
  const type = (name: string, value: string) => {
    fireEvent.change(field(name), { target: { value } });
    fireEvent.keyDown(field(name), { key: 'Enter' });
  };

  async function editDesign(sel = selected()) {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    const select = within(viewer).getByRole('button', { name: 'Select' });
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(select);
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    post(sel, frame.contentWindow);
    return { viewer, frame, toFrame };
  }

  it('a field change goes to the frame at once and makes the view dirty; Ctrl+Z puts it back, Shift+Ctrl+Z again', async () => {
    const { viewer, toFrame } = await editDesign();
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    type('Font size', '32');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: '32px' }] }, '*');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    expect(within(designPanel()).getByText('1 to save')).toBeTruthy();

    toFrame.mockClear();
    fireEvent.keyDown(designPanel(), { key: 'z', ctrlKey: true });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: null }] }, '*');
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    fireEvent.keyDown(designPanel(), { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: '32px' }] }, '*');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    // Undo from inside the frame (oide-history) works the same way.
    post({ type: 'oide-history', redo: false }, (viewer.querySelector('iframe') as HTMLIFrameElement).contentWindow);
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: null }] }, '*');
  });

  it('Ctrl+S saves the pending edits with artifacts.applyDesignEdits as one version', async () => {
    const { viewer, frame } = await editDesign();
    type('Font size', '32');
    type('Text colour: hex', '#1E2430');
    post({ type: 'oide-text-edited', selector: 'main > h2', page: 'index.html', src: 'index.html:6', text: 'Prices that scale' }, frame.contentWindow);
    expect(within(designPanel()).getByText('3 to save')).toBeTruthy();
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toEqual({
      id: 'a-site',
      baseVersion: 3,
      edits: [
        { kind: 'style', src: 'index.html:6', prop: 'font-size', value: '32px' },
        { kind: 'style', src: 'index.html:6', prop: 'color', value: '#1E2430' },
        { kind: 'text', src: 'index.html:6', prop: 'text', value: 'Prices that scale' },
      ],
    });
    await waitFor(() => expect(within(viewer).queryByText('Unsaved changes')).toBeNull());
    await waitFor(() => expect(useUi.getState().toasts.some((x) => x.message === 'Saved Pricing page as v4')).toBe(true));
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_edit', props: { section: 'text', outcome: 'saved', count: '2-5' } });
    // Saving from inside the frame (oide-save) with nothing pending writes nothing more.
    post({ type: 'oide-save' }, (viewer.querySelector('iframe') as HTMLIFrameElement).contentWindow);
    expect(calls('artifacts.applyDesignEdits')).toHaveLength(1);
  });

  it('a refused edit is never dropped: it stays as a request for the agent, named and listed with why', async () => {
    designRefusals = [{ index: 1, reason: 'moved' }];
    const { viewer } = await editDesign();
    type('Font size', '32');
    type('Line height', '40');
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(useUi.getState().toasts.map((x) => x.message)).toContain(
        "One change couldn't be saved: line-height on h2 (the page changed there since you selected it). It stays in the Design panel as a request for the agent.",
      ),
    );
    await waitFor(() => expect(within(viewer).queryByText('Unsaved changes')).toBeNull());
    expect(calls('telemetry.track')).toContainEqual(expect.objectContaining({ name: 'design_edit', props: expect.objectContaining({ outcome: 'refused', count: '1' }) }));
    fireEvent.click(within(designPanel()).getByRole('button', { name: '1 for the agent' }));
    const list = within(designPanel()).getByRole('list', { name: 'Pending changes' });
    expect(within(list).getByText('Not saved: the page changed there since you selected it')).toBeTruthy();
    expect(within(designPanel()).getByRole('button', { name: 'Ask the agent (1)' })).toBeTruthy();
  });

  it('auto layout controls show only for flex containers, and write flex-direction, gap, align-items and justify-content', async () => {
    const { frame, toFrame } = await editDesign(selected({ nav: { parent: true, child: true, prev: false, next: false } }));
    expect(within(designPanel()).queryByRole('group', { name: 'Auto layout' })).toBeNull();
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Add auto layout' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'display', value: 'flex' }, { prop: 'flex-direction', value: 'column' }] }, '*');

    post(selected({ style: { display: 'flex', flexDirection: 'row', justifyContent: 'normal', alignItems: 'normal', rowGap: 'normal', columnGap: 'normal' } }), frame.contentWindow);
    const layout = within(designPanel()).getByRole('group', { name: 'Auto layout' });
    toFrame.mockClear();
    fireEvent.click(within(layout).getByRole('radio', { name: 'Vertical' }));
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'flex-direction', value: 'column' }] }, '*');
    type('Gap', '24');
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'gap', value: '24px' }] }, '*');
    fireEvent.click(within(layout).getByRole('button', { name: 'Align bottom right' }));
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'justify-content', value: 'flex-end' }, { prop: 'align-items', value: 'flex-end' }] }, '*');
  });

  it('an element the source map cannot edit becomes a request: Ask the agent sends the exact change', async () => {
    withAgent();
    const { viewer, toFrame } = await editDesign(selected({ src: undefined, selector: 'main > h2' }));
    expect(within(designPanel()).getByRole('note').textContent).toMatch(/goes to the agent as a request|go to the agent as a request/);
    type('Font size', '32');
    type('Text colour: hex', '#1E2430');
    // Shown live by selector; not something Save writes.
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', selector: 'main > h2', styles: [{ prop: 'font-size', value: '32px' }] }, '*');
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    expect(within(designPanel()).getByRole('button', { name: '2 for the agent' })).toBeTruthy();
    // The request is shown first, editable, with where it goes; nothing is sent yet.
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Ask the agent (2)' }));
    const form = within(designPanel()).getByRole('group', { name: 'Ask the agent' });
    expect((within(form).getByLabelText('Request for the agent') as HTMLTextAreaElement).value).toBe('On index.html › `main > h2`: set font-size 32px, color #1E2430');
    expect(within(form).getByText(/Send goes to Edit Pricing page/)).toBeTruthy();
    expect(calls('agents.send')).toEqual([]);
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    expect(calls('agents.send')[0]).toEqual({ agentId: 'ag-art', message: { kind: 'text', text: 'On index.html › `main > h2`: set font-size 32px, color #1E2430' } });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_edit', props: { section: 'text', outcome: 'via_agent', count: '2-5' } });
    await waitFor(() => expect(within(designPanel()).queryByRole('button', { name: /Ask the agent/ })).toBeNull());
  });

  it('marks a changed field, and its dot puts that field alone back to the page value (Undo brings it again)', async () => {
    const { toFrame } = await editDesign();
    expect(within(designPanel()).queryByRole('button', { name: /changed\. Reset/ })).toBeNull();
    type('Font size', '32');
    type('Line height', '40');
    expect(within(designPanel()).getByText('2 to save')).toBeTruthy();
    toFrame.mockClear();
    fireEvent.click(within(designPanel()).getByRole('button', { name: "Font size: changed. Reset to the page's value" }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: null }] }, '*');
    expect(within(designPanel()).getByText('1 to save')).toBeTruthy();
    expect(within(designPanel()).queryByRole('button', { name: "Font size: changed. Reset to the page's value" })).toBeNull();
    expect(within(designPanel()).getByRole('button', { name: "Line height: changed. Reset to the page's value" })).toBeTruthy();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_field_action', props: { action: 'reset' } });
    fireEvent.keyDown(designPanel(), { key: 'z', ctrlKey: true });
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: '32px' }] }, '*');
    expect(within(designPanel()).getByText('2 to save')).toBeTruthy();
  });

  it('a refused value says why on the field and the field shows the last good value again', async () => {
    const { toFrame } = await editDesign();
    toFrame.mockClear();
    type('Font size', '2{px');
    const alert = within(designPanel()).getByRole('alert');
    expect(alert.textContent).toMatch(/Use a length like 24px, 1\.5rem or 50%\./);
    expect(field('Font size').value).toBe('24px');
    expect(field('Font size').getAttribute('aria-invalid')).toBe('true');
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-apply-style' }), '*');
    expect(useUi.getState().toasts.some((x) => x.message === 'That value cannot be used here.')).toBe(false);
    // The same text again is checked again (not swallowed), and a good value clears the message.
    type('Font size', '2{px');
    expect(within(designPanel()).getByRole('alert').textContent).toMatch(/Use a length/);
    type('Font size', '30');
    expect(field('Font size').getAttribute('aria-invalid')).toBeNull();
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: '30px' }] }, '*');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_field_action', props: { action: 'refused' } });
  });

  it('Edit text and F2 start editing the text in place in the frame', async () => {
    const { toFrame } = await editDesign();
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Edit the text in the preview (F2)' }));
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-edit-text' }, '*');
    toFrame.mockClear();
    fireEvent.keyDown(within(designPanel()).getByRole('group', { name: /^Selected: h2/ }), { key: 'F2' });
    expect(toFrame).toHaveBeenLastCalledWith({ type: 'oide-edit-text' }, '*');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_field_action', props: { action: 'edit_text' } });
    // Not while typing in a field: F2 stays there.
    toFrame.mockClear();
    fireEvent.keyDown(field('Font size'), { key: 'F2' });
    fireEvent.keyDown(within(designPanel()).getByLabelText('Shadow'), { key: 'F2' });
    expect(toFrame).not.toHaveBeenCalledWith({ type: 'oide-edit-text' }, '*');
  });

  it('shows where the selection is written, and Show in Code opens Code with the cursor at the element', async () => {
    arts['a-site'] = { meta: meta('a-site', 'Pricing page', 'design'), content: '<main>\n  <h2>Pricing that scales</h2>\n</main>' };
    const { viewer } = await editDesign(selected({ src: 'index.html:9' }));
    // The line counted in the saved page: `<h2>` at offset 9 is on line 2.
    expect(within(designPanel()).getByText('index.html:2')).toBeTruthy();
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Show in Code' }));
    await waitFor(() => expect(within(viewer).getByRole('radio', { name: 'Code' }).getAttribute('aria-checked')).toBe('true'));
    expect(within(viewer).getByLabelText('Source of Pricing page').getAttribute('data-reveal')).toBe('{"offset":9}');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_field_action', props: { action: 'show_in_code' } });
    // Back to Preview and Code again: the cursor is not moved again.
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Preview' }));
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    expect(within(viewer).getByLabelText('Source of Pricing page').getAttribute('data-reveal')).toBeNull();
  });

  it('a reset that leaves nothing to save leaves the design clean: Code is editable, nothing to save; Undo brings the edit back', async () => {
    const { viewer } = await editDesign();
    type('Font size', '32');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(within(designPanel()).getByRole('button', { name: "Font size: changed. Reset to the page's value" }));
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    expect(within(designPanel()).getByText('No pending changes')).toBeTruthy();
    expect(hasDesignEdits(useArtifactDrafts.getState(), 'a-site')).toBe(false);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    expect(await within(viewer).findByLabelText('Source of Pricing page')).toBeTruthy();
    expect(within(viewer).queryByText(/The code is read-only while the Design panel has unsaved edits/)).toBeNull();
    // Undo of the reset: the edit is pending again.
    act(() => void useArtifactDrafts.getState().undoDesign('a-site'));
    expect(hasDesignEdits(useArtifactDrafts.getState(), 'a-site')).toBe(true);
    expect(within(viewer).getByText(/The code is read-only while the Design panel has unsaved edits/)).toBeTruthy();
  });

  it('a reset text puts back the page\'s text', async () => {
    const { frame, toFrame } = await editDesign();
    post({ type: 'oide-text-edited', selector: 'main > h2', page: 'index.html', src: 'index.html:6', text: 'Prices that scale' }, frame.contentWindow);
    toFrame.mockClear();
    fireEvent.click(within(designPanel()).getByRole('button', { name: "Text: changed. Reset to the page's value" }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [], text: null }, '*');
    expect(within(designPanel()).getByText('No pending changes')).toBeTruthy();
  });

  it('Spacing lists the changed sides, and each resets alone', async () => {
    const { toFrame } = await editDesign();
    type('Padding top (Alt: all sides)', '8');
    type('Margin left (Alt: all sides)', '4');
    const row = within(designPanel()).getByRole('group', { name: 'Changed spacing' });
    expect(within(row).getAllByRole('button').map((b) => b.textContent?.replace(/[^a-z ]/g, '').trim())).toEqual(['margin left', 'padding top']);
    toFrame.mockClear();
    fireEvent.click(within(row).getByRole('button', { name: "padding top: changed. Reset to the page's value" }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'padding-top', value: null }] }, '*');
    expect(within(designPanel()).getAllByRole('button', { name: /^(margin|padding) .*: changed/ }).map((b) => b.getAttribute('aria-label'))).toEqual(["margin left: changed. Reset to the page's value"]);
  });

  it('with several elements selected, a field change edits all of them and the panel says so', async () => {
    const { frame, toFrame } = await editDesign();
    const item = (src: string, selector: string) => ({ selector, tag: 'h2', src, rect: { x: 0, y: 0, w: 100, h: 40 }, position: 'static', left: 0, top: 0 });
    post({ type: 'oide-multi-selected', page: 'index.html', items: [item('index.html:40', 'main > h2:nth-of-type(2)'), item('index.html:6', 'main > h2')] }, frame.contentWindow);
    expect(within(designPanel()).getByText('Fields edit all 2')).toBeTruthy();
    toFrame.mockClear();
    type('Font size', '32');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:40', styles: [{ prop: 'font-size', value: '32px' }] }, '*');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: '32px' }] }, '*');
    expect(within(designPanel()).getByText('2 to save')).toBeTruthy();
    // A reset is made on every selected element too.
    toFrame.mockClear();
    fireEvent.click(within(designPanel()).getByRole('button', { name: "Font size: changed. Reset to the page's value" }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:40', styles: [{ prop: 'font-size', value: null }] }, '*');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: null }] }, '*');
    expect(within(designPanel()).getByText('No pending changes')).toBeTruthy();
  });

  describe('a design of several files', () => {
    beforeEach(() => {
      designFiles = {
        'index.html': '<link rel="stylesheet" href="styles.css"><main><h2>Pricing that scales</h2></main>',
        'about.html': '<link rel="stylesheet" href="styles.css">\n<main>\n<h2>About</h2></main>',
        'styles.css': ':root {\n  --accent: #7AA2F7;\n  --ink: #E6E8EB;\n}\nh2 { color: var(--accent); }\n',
      };
      arts['a-site'] = { meta: meta('a-site', 'Pricing page', 'design', { fileCount: 3 }), content: designFiles['index.html']! };
    });

    it('Show in Code opens the element\'s own file with the cursor at it', async () => {
      const { viewer } = await editDesign(selected({ src: 'about.html:49', page: 'about.html' }));
      // Not the entry page: its file only (no line counted).
      expect(within(designPanel()).getByText('about.html')).toBeTruthy();
      fireEvent.click(within(designPanel()).getByRole('button', { name: 'Show in Code' }));
      const editor = await within(viewer).findByLabelText('Source of about.html');
      expect(editor.getAttribute('data-reveal')).toBe('{"offset":49}');
      expect(within(viewer).queryByLabelText('Source of Pricing page')).toBeNull();
    });

    it('Stroke (like Fill and Text) offers the colour variables and writes var(--name)', async () => {
      const { toFrame } = await editDesign(selected({ style: { display: 'block', color: 'rgb(122, 162, 247)', borderColor: 'rgb(0, 0, 0)', borderStyle: 'solid', backgroundColor: 'rgba(0, 0, 0, 0)', opacity: '1' } }));
      const stroke = await within(designPanel()).findByRole('group', { name: "Stroke colour: the design's colour variables" });
      expect(within(designPanel()).getByRole('group', { name: "Fill: the design's colour variables" })).toBeTruthy();
      // The text colour is --accent: its swatch is pressed there.
      const text = within(designPanel()).getByRole('group', { name: "Text colour: the design's colour variables" });
      expect(within(text).getByRole('button', { name: 'Use var(--accent), #7AA2F7' }).getAttribute('aria-pressed')).toBe('true');
      toFrame.mockClear();
      fireEvent.click(within(stroke).getByRole('button', { name: 'Use var(--ink), #E6E8EB' }));
      expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'border-color', value: 'var(--ink)' }] }, '*');
      expect(within(designPanel()).getByRole('button', { name: "Stroke colour: changed. Reset to the page's value" })).toBeTruthy();
      expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_field_action', props: { action: 'use_variable' } });
    });
  });

  it('the summary names both kinds; the list groups the changes by element, selects one and takes one back', async () => {
    const { frame, toFrame } = await editDesign();
    type('Font size', '32');
    type('Text colour: hex', '#1E2430');
    // Text of an element the source map cannot edit: a request for the agent.
    post({ type: 'oide-text-edited', selector: 'main > p', page: 'index.html', text: 'Fine print' }, frame.contentWindow);
    const summary = within(designPanel()).getByRole('button', { name: '2 to save · 1 for the agent' });
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(summary);
    const list = within(designPanel()).getByRole('list', { name: 'Pending changes' });
    expect(within(list).getByRole('button', { name: 'index.html › main > h2' })).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'index.html › main > p' })).toBeTruthy();
    expect(within(list).getByText('font-size 32px')).toBeTruthy();
    expect(within(list).getByText('set the text to "Fine print"')).toBeTruthy();

    toFrame.mockClear();
    fireEvent.click(within(list).getByRole('button', { name: 'index.html › main > h2' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-node', index: -1, src: 'index.html:6' }, '*');
    fireEvent.click(within(list).getByRole('button', { name: 'index.html › main > p' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-highlight', selector: 'main > p' }, '*');

    fireEvent.click(within(list).getByRole('button', { name: 'Undo this change: font-size 32px' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: null }] }, '*');
    expect(within(designPanel()).getByRole('button', { name: '1 to save · 1 for the agent' })).toBeTruthy();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_edit', props: { section: 'text', outcome: 'reverted', count: '1' } });
  });

  it('Discard puts the frame back and offers Undo discard, which brings every change back', async () => {
    const { viewer, toFrame } = await editDesign();
    type('Font size', '32');
    type('Line height', '40');
    toFrame.mockClear();
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Discard' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: null }, { prop: 'line-height', value: null }] }, '*');
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    const t = useUi.getState().toasts.find((x) => x.message === 'Discarded 2 changes.');
    expect(t?.action?.label).toBe('Undo discard');
    const before = viewer.querySelector('iframe');
    act(() => t!.action!.run());
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    // The page loads again, and plays the changes brought back.
    const reloaded = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f || f === before) throw new Error('not reloaded yet');
      return f;
    });
    const again = vi.spyOn(reloaded.contentWindow!, 'postMessage');
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, reloaded.contentWindow);
    expect(again).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:6', styles: [{ prop: 'font-size', value: '32px' }, { prop: 'line-height', value: '40' }] }, '*');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_edit', props: { section: 'text', outcome: 'restored', count: '2-5' } });
  });

  it('Ask the agent can add the edited request to Feedback instead of sending it', async () => {
    withAgent();
    await editDesign(selected({ src: undefined }));
    type('Font size', '32');
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Ask the agent (1)' }));
    const form = within(designPanel()).getByRole('group', { name: 'Ask the agent' });
    fireEvent.change(within(form).getByLabelText('Request for the agent'), { target: { value: 'Make the heading 32px on every page' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add to Feedback' }));
    expect(calls('agents.send')).toEqual([]);
    expect(useArtifactFeedback.getState().pins['a-site']?.map((p) => p.comment)).toEqual(['Make the heading 32px on every page']);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_edit', props: { section: 'text', outcome: 'queued', count: '1' } });
    await waitFor(() => expect(within(designPanel()).queryByRole('button', { name: /Ask the agent/ })).toBeNull());
  });

  it('Ask the agent sends only the requests in the form; one made while it is open stays, and the form says so', async () => {
    withAgent();
    await editDesign(selected({ src: undefined }));
    type('Font size', '32');
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Ask the agent (1)' }));
    // The fields stay usable: a colour change while the form is open is not in its message.
    type('Text colour: hex', '#000000');
    const form = within(designPanel()).getByRole('group', { name: 'Ask the agent' });
    expect(within(form).getByRole('note').textContent).toBe('One more request was made since this opened: it is not in this message and stays in the list.');
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    expect(calls('agents.send')[0]).toMatchObject({ message: { kind: 'text', text: 'On index.html › `main > h2`: set font-size 32px' } });
    await waitFor(() => expect(useUi.getState().toasts.map((x) => x.message)).toContain('Asked the agent to make the change.'));
    expect(within(designPanel()).getByRole('button', { name: '1 for the agent' })).toBeTruthy();
    fireEvent.click(within(designPanel()).getByRole('button', { name: '1 for the agent' }));
    expect(within(within(designPanel()).getByRole('list', { name: 'Pending changes' })).getByText('color #000000')).toBeTruthy();
  });

  it('a request undone while the Ask form is open makes the message wait until it is rebuilt', async () => {
    withAgent();
    await editDesign(selected({ src: undefined }));
    type('Font size', '32');
    type('Text colour: hex', '#000000');
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Ask the agent (2)' }));
    fireEvent.keyDown(designPanel(), { key: 'z', ctrlKey: true });
    const form = within(designPanel()).getByRole('group', { name: 'Ask the agent' });
    expect(within(form).getByRole('note').textContent).toMatch(/^One request in this message was undone or taken back since it opened/);
    expect((within(form).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(form).getByRole('button', { name: 'Add to Feedback' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(form).getByRole('button', { name: 'Rebuild the message' }));
    const again = within(designPanel()).getByRole('group', { name: 'Ask the agent' });
    expect((within(again).getByLabelText('Request for the agent') as HTMLTextAreaElement).value).toBe('On index.html › `main > h2`: set font-size 32px');
    fireEvent.click(within(again).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    expect(calls('agents.send')[0]).toMatchObject({ message: { kind: 'text', text: 'On index.html › `main > h2`: set font-size 32px' } });
  });

  it('switching to Code keeps the field edits; its notice saves them', async () => {
    const { viewer } = await editDesign();
    type('Font size', '32');
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    const note = within(viewer).getByRole('note', { name: 'Design panel edits' });
    expect(useArtifactDrafts.getState().design['a-site']?.steps).toHaveLength(1);
    fireEvent.click(within(note).getByRole('button', { name: 'Save the Design panel edits' }));
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toMatchObject({ edits: [{ kind: 'style', src: 'index.html:6', prop: 'font-size', value: '32px' }] });
    await waitFor(() => expect(within(viewer).queryByRole('note', { name: 'Design panel edits' })).toBeNull());
  });

  it('is read-only while Code has unsaved edits', async () => {
    const viewer = await open(/Pricing page/);
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    fireEvent.change(await within(viewer).findByLabelText('Source of Pricing page'), { target: { value: '<main><h2>Changed</h2></main>' } });
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Preview' }));
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const select = within(viewer).getByRole('button', { name: 'Select' });
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(select);
    post(selected(), frame.contentWindow);
    expect(within(designPanel()).getByRole('note').textContent).toMatch(/Save or discard your changes in Code first/);
    expect(field('Font size').disabled).toBe(true);
    // The saved page's line is not where Code's draft has the element: Show in Code waits for Save or Discard.
    const show = within(designPanel()).getByRole('button', { name: 'Show in Code' }) as HTMLButtonElement;
    expect(show.disabled).toBe(true);
    expect(show.title).toMatch(/^Code has unsaved changes to this page/);
  });

  it('steps every change of which was reset, on an older version, raise no conflict banner on open', async () => {
    const e = { src: 'index.html:6', writable: true, selector: 'h2', page: 'index.html', kind: 'style' as const, prop: 'color', value: 'red', section: 'fill' as const };
    act(() => useArtifactDrafts.getState().setDesign('a-site', { baseVersion: 2, steps: [{ edits: [e] }, { edits: [{ ...e, value: '', reset: true }] }], redo: [] }));
    const viewer = await open(/Pricing page/);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(viewer).queryByRole('button', { name: 'Keep mine' })).toBeNull();
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
  });
});

describe('Styles (Design panel with nothing selected)', () => {
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const CSS = ':root {\n  --accent: #7AA2F7;\n}\nh2 { color: var(--accent); }\n.btn { background: #0E1013; padding: 8px; }\n';

  const designPanel = () => screen.getByRole('complementary', { name: 'Design' });

  async function openStyles() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    const select = within(viewer).getByRole('button', { name: 'Select' });
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(select);
    const styles = await screen.findByRole('region', { name: 'Styles' });
    await within(styles).findByRole('textbox', { name: 'Value of --accent' });
    return { viewer, frame, toFrame, styles };
  }

  beforeEach(() => {
    designFiles = {
      'index.html': '<link rel="stylesheet" href="styles.css"><main><h2>Pricing that scales</h2></main>',
      'about.html': '<link rel="stylesheet" href="styles.css"><main><h2>About</h2></main>',
      'styles.css': CSS,
    };
    arts['a-site'] = { meta: meta('a-site', 'Pricing page', 'design', { fileCount: 3 }), content: designFiles['index.html']! };
  });

  it('editing a variable shows it live in the frame (again on each page it loads), and Save writes one version', async () => {
    const { frame, toFrame, styles } = await openStyles();
    expect(within(styles).getByText('#0E1013')).toBeTruthy();
    expect(within(styles).getByText('1 use in 1 file')).toBeTruthy();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-set-vars', vars: [{ name: '--accent', value: '#FF0000' }] }, '*');
    // An invalid value is not sent, and Save waits for a valid one.
    toFrame.mockClear();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: 'red; x' } });
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-set-vars' }), '*');
    expect((within(designPanel()).getByRole('button', { name: 'Save variable changes' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    // Another page loads in the frame: the edit is sent again.
    toFrame.mockClear();
    post({ type: 'oide-picker-ready', page: 'about.html' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-set-vars', vars: [{ name: '--accent', value: '#FF0000' }] }, '*');

    const urls = calls('artifacts.previewUrl').length;
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Save variable changes' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toEqual({ id: 'a-site', files: [{ path: 'styles.css', encoding: 'utf8', data: CSS.replace('#7AA2F7', '#FF0000') }], note: 'Changed --accent', baseVersion: 3 });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_styles_action', props: { action: 'edit_var' } });
    // The preview reloads on the new version, which reads --accent: #FF0000 for every page.
    await waitFor(() => expect(calls('artifacts.previewUrl').length).toBe(urls + 1));
    const after = await screen.findByRole('region', { name: 'Styles' });
    await waitFor(() => expect((within(after).getByRole('textbox', { name: 'Value of --accent' }) as HTMLInputElement).value).toBe('#FF0000'));
    expect(within(designPanel()).queryByRole('button', { name: 'Save variable changes' })).toBeNull();
    expect(screen.queryByText(/Updated by/)).toBeNull();
  });

  it('Discard sends the saved value back to the frame and writes nothing; Undo discard brings the edit back', async () => {
    const { toFrame, styles } = await openStyles();
    fireEvent.change(within(styles).getByLabelText('Pick --accent'), { target: { value: '#00ff00' } });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-set-vars', vars: [{ name: '--accent', value: '#00FF00' }] }, '*');
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Discard variable changes' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-set-vars', vars: [{ name: '--accent', value: null }] }, '*');
    expect((within(styles).getByRole('textbox', { name: 'Value of --accent' }) as HTMLInputElement).value).toBe('#7AA2F7');
    expect(calls('artifacts.writeFiles')).toEqual([]);
    const t = useUi.getState().toasts.find((x) => x.message === 'Discarded 1 variable change.');
    expect(t?.action?.label).toBe('Undo discard');
    toFrame.mockClear();
    act(() => t!.action!.run());
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-set-vars', vars: [{ name: '--accent', value: '#00FF00' }] }, '*');
    expect((within(styles).getByRole('textbox', { name: 'Value of --accent' }) as HTMLInputElement).value).toBe('#00FF00');
  });

  it('saves a variable declared in @layer, and leaves a dark-theme override alone (the row says so)', async () => {
    const css = '@layer base { :root { --accent: #7AA2F7; } }\n@media (prefers-color-scheme: dark) { :root { --accent: #9DBBFA; } }\nh2 { color: var(--accent); }\n';
    designFiles!['styles.css'] = css;
    const { styles } = await openStyles();
    expect((within(styles).getByRole('textbox', { name: 'Value of --accent' }) as HTMLInputElement).value).toBe('#7AA2F7');
    expect(within(styles).getByText('Also overridden inside @media or @supports; Save leaves that override as it is.')).toBeTruthy();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Save variable changes' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toMatchObject({ files: [{ path: 'styles.css', encoding: 'utf8', data: css.replace('#7AA2F7', '#FF0000') }] });
  });

  it('turning Select off keeps the unsaved edits: live in the frame, Unsaved in the header, back in Styles', async () => {
    const { viewer, frame, toFrame, styles } = await openStyles();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    toFrame.mockClear();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Select' }));
    expect(screen.queryByRole('region', { name: 'Styles' })).toBeNull();
    expect(toFrame).not.toHaveBeenCalledWith({ type: 'oide-set-vars', vars: [{ name: '--accent', value: null }] }, '*');
    expect(useUi.getState().toasts.map((t) => t.message).filter((m) => /Discarded/.test(m))).toEqual([]);
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    // Another page: still shown there.
    post({ type: 'oide-picker-ready', page: 'about.html' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-set-vars', vars: [{ name: '--accent', value: '#FF0000' }] }, '*');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Select' }));
    const again = await screen.findByRole('region', { name: 'Styles' });
    expect(((await within(again).findByRole('textbox', { name: 'Value of --accent' })) as HTMLInputElement).value).toBe('#FF0000');
    expect(within(designPanel()).getByText('1 variable change')).toBeTruthy();
    expect(calls('artifacts.writeFiles')).toEqual([]);
  });

  it('keeps Save and Discard for variable edits in the footer while an element is selected', async () => {
    const { frame, styles } = await openStyles();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    post(
      {
        type: 'oide-selected',
        selector: 'main > h2',
        tag: 'h2',
        text: 'Pricing that scales',
        page: 'index.html',
        rect: { x: 0, y: 0, w: 320, h: 48 },
        viewport: { w: 1000, h: 700 },
        box: { margin: { top: 0, right: 0, bottom: 0, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 } },
        style: { fontSize: '24px' },
        path: [],
        nav: { parent: true, child: false, prev: false, next: false },
      },
      frame.contentWindow,
    );
    expect(screen.queryByRole('region', { name: 'Styles' })).toBeNull();
    const strip = within(designPanel()).getByRole('group', { name: 'Variable changes' });
    expect(within(strip).getByText('1 variable change')).toBeTruthy();
    fireEvent.click(within(strip).getByRole('button', { name: 'Save variable changes' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toMatchObject({ note: 'Changed --accent', baseVersion: 3 });
    await waitFor(() => expect(within(designPanel()).queryByRole('group', { name: 'Variable changes' })).toBeNull());
  });

  it('closing the view with variable edits asks first, and Keep as draft keeps them', async () => {
    const { viewer, styles } = await openStyles();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Artifacts' }));
    const confirm = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep as draft' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /\(open\)/ })).toBeNull());
    expect(useArtifactDrafts.getState().designVars['a-site']?.edits).toEqual({ '--accent': '#FF0000' });
    expect(await screen.findByText('Unsaved')).toBeTruthy();
  });

  it('Code is read-only with variable edits pending; its notice saves, discards (with Undo) or shows the Design panel', async () => {
    const { viewer, styles } = await openStyles();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    const note = within(viewer).getByRole('note', { name: 'Design panel edits' });
    expect(note.textContent).toMatch(/read-only while the Design panel has unsaved edits/);
    fireEvent.click(within(note).getByRole('button', { name: 'Discard the Design panel edits' }));
    expect(useArtifactDrafts.getState().designVars['a-site']).toBeUndefined();
    expect(within(viewer).queryByRole('note', { name: 'Design panel edits' })).toBeNull();
    act(() => useUi.getState().toasts.find((x) => x.message === 'Discarded 1 variable change.')!.action!.run());
    const back = within(viewer).getByRole('note', { name: 'Design panel edits' });
    fireEvent.click(within(back).getByRole('button', { name: 'Show in Design panel' }));
    expect(within(viewer).getByRole('radio', { name: 'Preview' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(within(viewer).getByRole('button', { name: 'Select' }).getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    fireEvent.click(within(within(viewer).getByRole('note', { name: 'Design panel edits' })).getByRole('button', { name: 'Save the Design panel edits' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toMatchObject({ files: [{ path: 'styles.css', encoding: 'utf8', data: CSS.replace('#7AA2F7', '#FF0000') }], note: 'Changed --accent' });
    await waitFor(() => expect(within(viewer).queryByRole('note', { name: 'Design panel edits' })).toBeNull());
  });

  /** Select the heading (with its source, on a page with the map) and set its font size: a field edit to save. */
  function editHeading(frame: HTMLIFrameElement) {
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    post(
      {
        type: 'oide-selected',
        selector: 'main > h2',
        tag: 'h2',
        text: 'Pricing that scales',
        page: 'index.html',
        rect: { x: 0, y: 0, w: 320, h: 48 },
        viewport: { w: 1000, h: 700 },
        box: { margin: { top: 0, right: 0, bottom: 0, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 } },
        style: { display: 'block', fontSize: '24px' },
        path: [],
        nav: { parent: true, child: false, prev: false, next: false },
        src: 'index.html:6',
        textOnly: true,
      },
      frame.contentWindow,
    );
    const size = within(designPanel()).getByLabelText('Font size', { selector: 'input, select' });
    fireEvent.change(size, { target: { value: '32' } });
    fireEvent.keyDown(size, { key: 'Enter' });
  }

  it("the strip's Save says when it saves the other changes too, and saves them first", async () => {
    const { frame, styles } = await openStyles();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    expect(within(designPanel()).getByRole('button', { name: 'Save variable changes' })).toBeTruthy();
    editHeading(frame);
    const strip = within(designPanel()).getByRole('group', { name: 'Variable changes' });
    expect(within(strip).queryByRole('button', { name: 'Save variable changes' })).toBeNull();
    expect(within(strip).getByText('Save all also saves the 1 other change below, first.')).toBeTruthy();
    fireEvent.click(within(strip).getByRole('button', { name: 'Save all Design panel changes' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')).toHaveLength(1);
    const order = invoke.mock.calls.map((c) => c[0]).filter((c) => c === 'artifacts.applyDesignEdits' || c === 'artifacts.writeFiles');
    expect(order).toEqual(['artifacts.applyDesignEdits', 'artifacts.writeFiles']);
  });

  it('Undo discard after the design was saved meanwhile brings the edits back behind the conflict banner', async () => {
    const { viewer, frame, styles } = await openStyles();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Value of --accent' }), { target: { value: '#FF0000' } });
    editHeading(frame);
    // Discard the field edit (the variable edit stays), then save the variable: v4.
    fireEvent.click(within(within(designPanel()).getByRole('group', { name: 'Design panel edits' })).getByRole('button', { name: 'Discard' }));
    const undo = useUi.getState().toasts.find((x) => x.message === 'Discarded 1 change.')!;
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Save variable changes' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    await waitFor(() => expect(within(designPanel()).queryByRole('group', { name: 'Variable changes' })).toBeNull());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(viewer).queryByRole('button', { name: 'Keep mine' })).toBeNull();
    act(() => undo.action!.run());
    expect(useArtifactDrafts.getState().design['a-site']).toMatchObject({ baseVersion: 3 });
    expect(await within(viewer).findByRole('button', { name: 'Keep mine' })).toBeTruthy();
  });

  it('a variable the newer version no longer declares is never dropped: Save writes the others and keeps it, with Ask the agent', async () => {
    withAgent();
    const { styles } = await openStyles();
    // Typed on an older version that still declared --brand.
    act(() => useArtifactDrafts.getState().setDesignVars('a-site', { baseVersion: 2, edits: { '--accent': '#FF0000', '--brand': '#0000FF' } }));
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Save variable changes' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toMatchObject({ files: [{ path: 'styles.css', encoding: 'utf8', data: CSS.replace('#7AA2F7', '#FF0000') }], note: 'Changed --accent' });
    await waitFor(() => expect(useArtifactDrafts.getState().designVars['a-site']?.edits).toEqual({ '--brand': '#0000FF' }));
    expect(useUi.getState().toasts.map((t) => t.message)).toContain(
      "Couldn't write --brand: no file of v3 declares it where Save can write. It stays in the Styles tab (the Design panel with nothing selected), where Ask the agent can make it.",
    );
    const row = await within(await screen.findByRole('region', { name: 'Styles' })).findByRole('group', { name: '--brand, not saved' });
    expect(styles).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Ask the agent to set --brand' }));
    const form = within(row).getByRole('group', { name: 'Ask the agent' });
    expect((within(form).getByLabelText('Request for the agent') as HTMLTextAreaElement).value).toMatch(/^Set the CSS variable --brand to #0000FF on :root/);
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    await waitFor(() => expect(useArtifactDrafts.getState().designVars['a-site']).toBeUndefined());
  });

  it('Use theirs drops the field edits (with Undo discard) and keeps the variable edits, which Save writes on the newest version', async () => {
    act(() => {
      useArtifactDrafts.getState().setDesign('a-site', { baseVersion: 2, steps: [{ edits: [{ src: 'index.html:6', writable: true, selector: 'h2', page: 'index.html', kind: 'style', prop: 'color', value: 'red', section: 'fill' }] }], redo: [] });
      useArtifactDrafts.getState().setDesignVars('a-site', { baseVersion: 2, edits: { '--accent': '#FF0000' } });
    });
    const viewer = await open(/Pricing page/);
    fireEvent.click(await within(viewer).findByRole('button', { name: 'Use theirs' }));
    expect(useArtifactDrafts.getState().design['a-site']).toBeUndefined();
    expect(useArtifactDrafts.getState().designVars['a-site']?.edits).toEqual({ '--accent': '#FF0000' });
    expect(within(viewer).queryByRole('button', { name: 'Keep mine' })).toBeNull();
    act(() => useUi.getState().toasts.find((t) => t.message === 'Discarded 1 change.')!.action!.run());
    expect(await within(viewer).findByRole('button', { name: 'Keep mine' })).toBeTruthy();
  });

  it('Make a variable previews the uses and files, then writes the declaration and the replacements as one version', async () => {
    const { styles } = await openStyles();
    fireEvent.click(within(styles).getByRole('button', { name: 'Make a variable from #0E1013' }));
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Variable name' }), { target: { value: 'accent' } });
    expect(within(styles).getByText('--accent already exists.')).toBeTruthy();
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Variable name' }), { target: { value: 'ground' } });
    expect(within(styles).getByText('Replaces 1 use of #0E1013 with var(--ground) in styles.css (1), and declares --ground in styles.css.')).toBeTruthy();
    fireEvent.click(within(styles).getByRole('button', { name: 'Make variable' }));
    await waitFor(() => expect(calls('artifacts.writeFiles')).toHaveLength(1));
    expect(calls('artifacts.writeFiles')[0]).toEqual({
      id: 'a-site',
      files: [{ path: 'styles.css', encoding: 'utf8', data: ':root {\n  --ground: #0E1013;\n  --accent: #7AA2F7;\n}\nh2 { color: var(--accent); }\n.btn { background: var(--ground); padding: 8px; }\n' }],
      note: 'Made --ground from #0E1013',
      baseVersion: 3,
    });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_styles_action', props: { action: 'make_var' } });
  });

  it('lists the design rules colours it does not use, flags a value that differs, and Fill and Text name the variable first', async () => {
    arts['a-rules'] = { meta: meta('a-rules', 'Style guide', 'doc'), content: '# Colours\n\n- `--accent: #7AA2F8` brand blue\n- Needs-you amber `#F2C078`\n- Ground `#0E1013`' };
    designRules = { own: { source: 'artifact', artifactId: 'a-rules' }, effective: { rules: { source: 'artifact', artifactId: 'a-rules' }, projectDefault: false, label: 'Style guide' }, hasProject: true };
    const { frame, styles } = await openStyles();
    const fromRules = await within(styles).findByRole('group', { name: 'From design rules' });
    expect(within(fromRules).getByText('#F2C078')).toBeTruthy();
    expect(within(fromRules).getByText('#7AA2F8')).toBeTruthy();
    // #0E1013 is in use already: not offered again.
    expect(within(fromRules).queryByText('#0E1013')).toBeNull();
    expect(within(styles).getByText(/Design rules: #7AA2F8/)).toBeTruthy();
    fireEvent.click(within(styles).getByRole('button', { name: 'Use it' }));
    expect((within(styles).getByRole('textbox', { name: 'Value of --accent' }) as HTMLInputElement).value).toBe('#7AA2F8');
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Discard variable changes' }));

    // A selection whose colour is a variable's value: Fill and Text show var(--accent) before the hex.
    post(
      {
        type: 'oide-selected',
        selector: 'main > h2',
        tag: 'h2',
        text: 'Pricing that scales',
        page: 'index.html',
        rect: { x: 0, y: 0, w: 320, h: 48 },
        viewport: { w: 1000, h: 700 },
        box: { margin: { top: 0, right: 0, bottom: 0, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 } },
        style: { fontSize: '24px', color: 'rgb(122, 162, 247)', backgroundColor: 'rgb(122, 162, 247)' },
        path: [],
        nav: { parent: true, child: false, prev: false, next: false },
      },
      frame.contentWindow,
    );
    const panelEl = screen.getByRole('complementary', { name: 'Design' });
    expect(within(panelEl).getAllByText('var(--accent)')).toHaveLength(2);
  });

  it('a Tailwind React design asks its agent to make the variable', async () => {
    designFiles = { 'App.jsx': 'export default () => <h2 className="text-[#7AA2F7]" style={{ color: "#7AA2F7" }}>Hi</h2>;' };
    arts['a-site'] = { meta: meta('a-site', 'Pricing page', 'design', { entry: 'App.jsx' }), content: designFiles['App.jsx']! };
    const viewer = await open(/Pricing page/);
    const select = within(viewer).getByRole('button', { name: 'Select' });
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(select);
    const styles = await screen.findByRole('region', { name: 'Styles' });
    fireEvent.click(await within(styles).findByRole('button', { name: 'Make a variable from #7AA2F7' }));
    fireEvent.change(within(styles).getByRole('textbox', { name: 'Variable name' }), { target: { value: 'brand' } });
    expect(within(styles).queryByRole('button', { name: 'Make variable' })).toBeNull();
    fireEvent.click(within(styles).getByRole('button', { name: 'Ask the agent' }));
    // The same Ask the agent as the Design panel's requests: the request first, then Send or Add to Feedback.
    const form = within(styles).getByRole('group', { name: 'Ask the agent' });
    expect((within(form).getByLabelText('Request for the agent') as HTMLTextAreaElement).value).toMatch(/^Make a CSS variable --brand with the value #7AA2F7/);
    expect(useArtifactFeedback.getState().pins['a-site'] ?? []).toEqual([]);
    fireEvent.click(within(form).getByRole('button', { name: 'Add to Feedback' }));
    const pins = useArtifactFeedback.getState().pins['a-site']!;
    expect(pins).toHaveLength(1);
    expect(pins[0]!.comment).toMatch(/^Make a CSS variable --brand with the value #7AA2F7 and use it wherever that colour is used/);
    expect(calls('artifacts.writeFiles')).toEqual([]);
    expect(calls('agents.send')).toEqual([]);
  });
});

describe('Design checks', () => {
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const result = (extra: Record<string, unknown> = {}) => ({
    type: 'oide-check-result',
    id: 1,
    page: 'index.html',
    findings: [
      { rule: 'contrast', selector: 'main > p.muted', tag: 'p', text: 'Fine print', ratio: 2.8, need: 4.5 },
      { rule: 'name', selector: 'header > button', tag: 'button', text: '' },
      { rule: 'overflow', selector: '#hero', tag: 'div', text: '', w: 2000, by: 976, viewport: 1024 },
    ],
    truncated: false,
    viewport: { w: 1024, h: 700 },
    ...extra,
  });

  async function startCheck() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    const button = within(viewer).getByRole('button', { name: 'Check' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-check', id: 1 }, '*'));
    const list = within(viewer).getByRole('region', { name: 'Design check' });
    expect(within(list).getByText('Checking the preview…')).toBeTruthy();
    return { viewer, frame, toFrame, list };
  }

  it("ignores results from other windows, malformed ones and answers to another check", async () => {
    const { frame, list } = await startCheck();
    post(result(), window);
    post(result(), null);
    post(result({ findings: [{ rule: 'contrast', selector: 'p' }] }), frame.contentWindow);
    post(result({ findings: [{ rule: 'lasers', selector: 'p', tag: 'p' }] }), frame.contentWindow);
    post(result({ findings: Array.from({ length: 101 }, () => ({ rule: 'alt', selector: 'img', tag: 'img' })) }), frame.contentWindow);
    post(result({ id: 2 }), frame.contentWindow);
    post({ type: 'oide-check-result' }, frame.contentWindow);
    expect(within(list).getByText('Checking the preview…')).toBeTruthy();
    expect(within(list).queryByRole('list', { name: 'Findings' })).toBeNull();
    expect(calls('telemetry.track').filter((t) => t.name === 'artifact_design_check')).toEqual([]);

    post(result(), frame.contentWindow);
    expect(within(list).getByText('3 problems found at 1024 px.')).toBeTruthy();
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
  });

  it('lists the findings, outlines one in the frame, and sends added ones to the agent', async () => {
    withAgent();
    const { frame, toFrame, list } = await startCheck();
    post(result(), frame.contentWindow);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_design_check', props: { contrast: '1', alt: '0', name: '1', tap_size: '0', overflow: '1', truncated: false, draft: false } });
    const rows = within(list).getAllByRole('listitem');
    // Rule in words and an icon, never colour alone.
    expect(within(rows[0]!).getByText('Contrast 2.8:1, needs 4.5:1')).toBeTruthy();
    expect(within(rows[0]!).getByText('main > p.muted')).toBeTruthy();
    fireEvent.click(within(rows[2]!).getByText('#hero'));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-highlight', selector: '#hero' }, '*');

    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Add to feedback: Contrast 2.8:1, needs 4.5:1' }));
    expect(within(rows[0]!).getByRole('button', { name: 'Added: Contrast 2.8:1, needs 4.5:1' })).toHaveProperty('disabled', true);
    expect(useArtifactFeedback.getState().pins['a-site']).toHaveLength(1);
    fireEvent.click(within(list).getByRole('button', { name: 'Add all' }));
    expect(useArtifactFeedback.getState().pins['a-site']?.map((p) => p.n)).toEqual([1, 2, 3]);
    expect(within(list).queryByRole('button', { name: 'Add all' })).toBeNull();

    const tray = within(panel()).getByRole('region', { name: 'Feedback' });
    fireEvent.click(within(tray).getByRole('button', { name: 'Send 3 to agent' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    const text = (calls('agents.send')[0]!.message as { text: string }).text;
    expect(text).toContain('1. index.html › `main > p.muted` ("Fine print"): Contrast 2.8:1, needs 4.5:1.');
    expect(text).toContain('2. index.html › `header > button`: Accessible name missing: this button has no text, aria-label or title.');
    expect(text).toContain('3. index.html › `#hero`: Overflow: 2000 px wide, 976 px past the 1024 px page.');

    fireEvent.click(within(list).getByRole('button', { name: 'Close design check' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-highlight', selector: null }, '*');
  });

  it('says so when the page is clean', async () => {
    const { frame, list } = await startCheck();
    post(result({ findings: [] }), frame.contentWindow);
    expect(within(list).getByText('No problems found at 1024 px.')).toBeTruthy();
  });
});

describe('Layers panel (designs)', () => {
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const layers = () => screen.getByRole('complementary', { name: 'Layers' });
  const row = (name: RegExp) => within(layers()).getByRole('treeitem', { name });
  const TREE = {
    type: 'oide-tree',
    page: 'index.html',
    nodes: [
      { tag: 'header', name: 'top', kind: 'frame', depth: 0, src: 'index.html:10' },
      { tag: 'h1', name: 'Brand', kind: 'text', depth: 1, src: 'index.html:30' },
      { tag: 'section', name: 'hero', kind: 'frame', depth: 0, src: 'index.html:60' },
      { tag: 'h2', name: 'Hero', kind: 'text', depth: 1, src: 'index.html:90' },
      { tag: 'section', name: 'pricing', kind: 'frame', depth: 0, src: 'index.html:160' },
      { tag: 'img', name: '', kind: 'image', depth: 1, src: 'index.html:190' },
    ],
    truncated: false,
  };
  const selected = (node: number, extra: Record<string, unknown> = {}) => ({
    type: 'oide-selected',
    selector: 'body > section#pricing',
    tag: 'section',
    text: '',
    page: 'index.html',
    rect: { x: 0, y: 0, w: 100, h: 100 },
    viewport: { w: 1000, h: 700 },
    box: { margin: { top: 0, right: 0, bottom: 0, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 } },
    style: { display: 'block' },
    path: [],
    nav: { parent: true, child: true, prev: true, next: false },
    src: TREE.nodes[node]!.src,
    node,
    ...extra,
  });

  async function openLayers() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    const button = within(viewer).getByRole('button', { name: 'Layers' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-tree-watch', on: true }, '*');
    post(TREE, frame.contentWindow);
    return { viewer, frame, toFrame };
  }

  it('renders the tree from the frame: names, kinds, levels, and collapses and expands', async () => {
    await openLayers();
    const tree = within(layers()).getByRole('tree', { name: 'Layers' });
    expect(within(tree).getAllByRole('treeitem').map((r) => r.getAttribute('aria-label'))).toEqual(['top, frame', 'Brand, text', 'hero, frame', 'Hero, text', 'pricing, frame', 'img, image']);
    expect(row(/^hero, frame/).getAttribute('aria-level')).toBe('1');
    expect(row(/^Hero, text/).getAttribute('aria-level')).toBe('2');
    // Left collapses an open frame, Right opens it again.
    fireEvent.keyDown(row(/^hero, frame/), { key: 'ArrowLeft' });
    expect(within(layers()).queryByRole('treeitem', { name: /^Hero, text/ })).toBeNull();
    expect(row(/^hero, frame/).getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(row(/^hero, frame/), { key: 'ArrowRight' });
    expect(row(/^Hero, text/)).toBeTruthy();
  });

  it('syncs the selection both ways with the Select tool', async () => {
    const { viewer, frame, toFrame } = await openLayers();
    // A row picked here: Select turns on and the frame selects that element.
    fireEvent.click(row(/^pricing, frame/));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-node', index: 4, src: 'index.html:160' }, '*');
    expect(within(viewer).getByRole('button', { name: 'Select' }).getAttribute('aria-pressed')).toBe('true');
    post(selected(4), frame.contentWindow);
    expect(row(/^pricing, frame/).getAttribute('aria-selected')).toBe('true');
    // A click in the preview marks its row.
    post(selected(1, { tag: 'h1', selector: 'header > h1' }), frame.contentWindow);
    expect(row(/^Brand, text/).getAttribute('aria-selected')).toBe('true');
    expect(row(/^pricing, frame/).getAttribute('aria-selected')).toBe('false');
  });

  it('moves with the arrow keys and renames with F2 (a pending data-name edit)', async () => {
    const { viewer, toFrame } = await openLayers();
    const nodesSelected = () => toFrame.mock.calls.map((c) => c[0] as { type: string; index?: number }).filter((m) => m.type === 'oide-select-node').map((m) => m.index);
    fireEvent.keyDown(row(/^top, frame/), { key: 'ArrowDown' });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-node', index: 1, src: 'index.html:30' }, '*');
    fireEvent.keyDown(row(/^Brand, text/), { key: 'End' });
    fireEvent.keyDown(row(/^img, image/), { key: 'ArrowLeft' });
    fireEvent.keyDown(row(/^pricing, frame/), { key: 'Home' });
    expect(nodesSelected()).toEqual([1, 5, 4, 0]);

    fireEvent.keyDown(row(/^hero, frame/), { key: 'F2' });
    const input = within(layers()).getByRole('textbox', { name: 'Rename hero' });
    fireEvent.change(input, { target: { value: 'Hero banner' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'rename', src: 'index.html:60', name: 'Hero banner' }, '*');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toMatchObject({ edits: [{ kind: 'rename', src: 'index.html:60', value: 'Hero banner' }] });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_layers_action', props: { action: 'rename' } });
  });

  it('dragging a section above another sends the move, and Ctrl+S saves it', async () => {
    const { viewer, toFrame } = await openLayers();
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(row(/^pricing, frame/), { dataTransfer });
    // The top quarter of the hero row: before it (an accent line marks the drop point).
    fireEvent.dragOver(row(/^hero, frame/), { dataTransfer, clientY: 0 });
    expect(within(layers()).getByTestId('layers-drop-line')).toBeTruthy();
    fireEvent.drop(row(/^hero, frame/), { dataTransfer, clientY: 0 });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'move', src: 'index.html:160', beforeSrc: 'index.html:60' }, '*');
    expect(within(layers()).queryByTestId('layers-drop-line')).toBeNull();
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toEqual({ id: 'a-site', baseVersion: 3, edits: [{ kind: 'move', src: 'index.html:160', beforeSrc: 'index.html:60' }] });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_layers_action', props: { action: 'drag' } });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_edit', props: { section: 'layers', outcome: 'saved', count: '1' } });
  });

  it('a drop into itself is refused', async () => {
    const { toFrame } = await openLayers();
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(row(/^hero, frame/), { dataTransfer });
    fireEvent.dragOver(row(/^Hero, text/), { dataTransfer, clientY: 0 });
    fireEvent.drop(row(/^Hero, text/), { dataTransfer, clientY: 0 });
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-structure' }), '*');
  });

  it('Hide shows in the preview only: no pending edit, nothing saved', async () => {
    const { viewer, frame, toFrame } = await openLayers();
    fireEvent.click(within(layers()).getByRole('button', { name: 'Hide hero in preview' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-hide', index: 2, src: 'index.html:60', hidden: true }, '*');
    post({ ...TREE, nodes: TREE.nodes.map((n, i) => (i === 2 ? { ...n, hidden: true } : n)) }, frame.contentWindow);
    expect(row(/^hero, frame, hidden in preview/)).toBeTruthy();
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    expect(useArtifactDrafts.getState().design['a-site']).toBeUndefined();
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    expect(calls('artifacts.applyDesignEdits')).toHaveLength(0);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_layers_action', props: { action: 'hide' } });
  });

  it('hidden rows stay hidden after the page loads again, until Show all', async () => {
    const { frame, toFrame } = await openLayers();
    fireEvent.click(within(layers()).getByRole('button', { name: 'Hide hero in preview' }));
    post({ ...TREE, nodes: TREE.nodes.map((n, i) => (i === 2 ? { ...n, hidden: true } : n)) }, frame.contentWindow);
    expect(within(layers()).getByText('1 hidden in the preview')).toBeTruthy();
    // A reload (an Undo of a structural edit): the frame forgot; the list is sent again.
    toFrame.mockClear();
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-hide', index: 2, src: 'index.html:60', hidden: true }, '*');
    post({ ...TREE, nodes: TREE.nodes.map((n, i) => (i === 2 ? { ...n, hidden: true } : n)) }, frame.contentWindow);
    fireEvent.click(within(layers()).getByRole('button', { name: 'Show all' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-hide', index: 2, src: 'index.html:60', hidden: false }, '*');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_layers_action', props: { action: 'show_all' } });
    toFrame.mockClear();
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-hide' }), '*');
  });

  it('filters rows by name (with their frames), Shift+click selects a range, Ctrl+click adds one, Alt+click on a chevron closes every branch', async () => {
    const { frame, toFrame } = await openLayers();
    const filter = within(layers()).getByRole('searchbox', { name: 'Filter layers' });
    fireEvent.change(filter, { target: { value: 'brand' } });
    expect(within(layers()).getAllByRole('treeitem').map((r) => r.getAttribute('aria-label'))).toEqual(['top, frame', 'Brand, text']);
    fireEvent.change(filter, { target: { value: 'nothing like it' } });
    expect(within(layers()).getByText('No layers match “nothing like it”.')).toBeTruthy();
    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(within(layers()).getAllByRole('treeitem')).toHaveLength(6);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_layers_action', props: { action: 'filter' } });

    const picks = () => toFrame.mock.calls.map((c) => c[0] as { type: string; index?: number; add?: boolean }).filter((m) => m.type === 'oide-select-node').map((m) => `${m.index}${m.add ? '+' : ''}`);
    fireEvent.click(row(/^top, frame/));
    post(selected(0, { tag: 'header' }), frame.contentWindow);
    fireEvent.click(row(/^hero, frame/), { shiftKey: true });
    expect(picks()).toEqual(['0', '0', '1+', '2+']);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_layers_action', props: { action: 'range_select' } });
    fireEvent.click(row(/^img, image/), { ctrlKey: true });
    expect(picks().at(-1)).toBe('5+');

    fireEvent.click(row(/^top, frame/).querySelector('[title^="Close"]')!, { altKey: true });
    expect(within(layers()).getAllByRole('treeitem').map((r) => r.getAttribute('aria-label'))).toEqual(['top, frame', 'hero, frame', 'pricing, frame']);
    fireEvent.keyDown(row(/^hero, frame/), { key: 'ArrowRight', altKey: true });
    expect(within(layers()).getAllByRole('treeitem')).toHaveLength(6);
  });

  it('Ctrl+Z undoes a structural edit before Save: the frame loads the page again with the edits left', async () => {
    const { viewer, frame, toFrame } = await openLayers();
    fireEvent.click(row(/^pricing, frame/));
    post(selected(4), frame.contentWindow);
    // Duplicate from the canvas's keys (oide-layers-key), then Delete from the panel's.
    post({ type: 'oide-layers-key', action: 'duplicate' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'duplicate', src: 'index.html:160', newId: 'n1' }, '*');
    fireEvent.keyDown(row(/^top, frame/), { key: 'Delete' });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'delete', src: 'index.html:10' }, '*');
    expect(useArtifactDrafts.getState().design['a-site']?.steps).toHaveLength(2);

    fireEvent.keyDown(layers(), { key: 'z', ctrlKey: true });
    expect(useArtifactDrafts.getState().design['a-site']?.steps).toHaveLength(1);
    const reloaded = viewer.querySelector('iframe')!;
    expect(reloaded).not.toBe(frame);
    // The new page plays the step left: the duplicate, and not the delete.
    const again = vi.spyOn(reloaded.contentWindow!, 'postMessage');
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, reloaded.contentWindow);
    expect(again).toHaveBeenCalledWith({ type: 'oide-structure', op: 'duplicate', src: 'index.html:160', newId: 'n1' }, '*');
    expect(again).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'delete' }), '*');
    expect(again).toHaveBeenCalledWith({ type: 'oide-tree-watch', on: true }, '*');

    fireEvent.keyDown(layers(), { key: 'z', ctrlKey: true });
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    expect(calls('artifacts.applyDesignEdits')).toHaveLength(0);
  });

  it("the preview's Layers keys act on the selection with the panel closed (the frame reports its tree while Select is on)", async () => {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    const select = within(viewer).getByRole('button', { name: 'Select' });
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(select);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-tree-watch', on: true }, '*');
    expect(screen.queryByRole('complementary', { name: 'Layers' })).toBeNull();
    post(TREE, frame.contentWindow);
    post(selected(3, { tag: 'h2' }), frame.contentWindow);
    post({ type: 'oide-layers-key', action: 'group' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'wrap', srcs: ['index.html:90'], ref: 'index.html:n1' }, '*');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
  });

  it('Alt+1 shows and hides the panel, from the view and from inside the frame', async () => {
    const detach = keymap.attach(window);
    try {
      const { viewer, frame } = await openLayers();
      post({ type: 'oide-layers-toggle' }, frame.contentWindow);
      expect(screen.queryByRole('complementary', { name: 'Layers' })).toBeNull();
      fireEvent.keyDown(within(viewer).getByRole('button', { name: 'Layers' }), { key: '1', code: 'Digit1', altKey: true });
      expect(screen.getByRole('complementary', { name: 'Layers' })).toBeTruthy();
    } finally {
      detach();
    }
  });
  it('with three selected, Ctrl+D, Ctrl+G and Del from the frame act on all three as one step each; what is not supported says why', async () => {
    const { viewer, frame, toFrame } = await openLayers();
    const item = (node: number) => ({ selector: `s${node}`, tag: TREE.nodes[node]!.tag, src: TREE.nodes[node]!.src, node, rect: { x: 0, y: node * 10, w: 10, h: 10 }, position: 'static', left: 0, top: 0 });
    const multi = (...nodes: number[]) => post({ type: 'oide-multi-selected', page: 'index.html', items: nodes.map(item), parent: { selector: 'body', tag: 'body', display: 'block', flexDirection: 'row', flexWrap: 'nowrap' } }, frame.contentWindow);
    const steps = () => useArtifactDrafts.getState().design['a-site']?.steps ?? [];
    const toasts = () => useUi.getState().toasts.map((t) => t.message);
    fireEvent.click(row(/^pricing, frame/));
    post(selected(4), frame.contentWindow);
    multi(0, 2, 4);
    expect(['top', 'hero', 'pricing'].map((n) => row(new RegExp(`^${n}, frame`)).getAttribute('aria-selected'))).toEqual(['true', 'true', 'true']);

    post({ type: 'oide-layers-key', action: 'duplicate' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'duplicate', src: 'index.html:10', newId: 'n1' }, '*');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'duplicate', src: 'index.html:60', newId: 'n2' }, '*');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'duplicate', src: 'index.html:160', newId: 'n3' }, '*');
    expect(steps()).toHaveLength(1);
    expect(steps()[0]!.edits).toHaveLength(3);

    post({ type: 'oide-layers-key', action: 'group' }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'wrap', srcs: ['index.html:10', 'index.html:60', 'index.html:160'], ref: 'index.html:n4' }, '*');
    expect(steps()).toHaveLength(2);

    // Moving several up or down is not supported yet: nothing changes, a toast says so.
    post({ type: 'oide-layers-key', action: 'move_up' }, frame.contentWindow);
    expect(steps()).toHaveLength(2);
    expect(toasts()).toContain('Moving several layers up or down isn’t supported yet. Select one, or drag them in Layers.');

    post({ type: 'oide-layers-key', action: 'delete' }, frame.contentWindow);
    for (const src of ['index.html:10', 'index.html:60', 'index.html:160']) expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'delete', src }, '*');
    expect(steps()).toHaveLength(3);
    expect(steps()[2]!.edits).toHaveLength(3);
    // The deleted selection is gone from the panel.
    expect(row(/^pricing, frame/).getAttribute('aria-selected')).toBe('false');
    expect(row(/^top, frame/).getAttribute('aria-selected')).toBe('false');

    // Layers in different frames: Group says why instead of wrapping one of them.
    toFrame.mockClear();
    post(selected(3, { tag: 'h2' }), frame.contentWindow);
    multi(1, 3);
    post({ type: 'oide-layers-key', action: 'group' }, frame.contentWindow);
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-structure' }), '*');
    expect(toasts()).toContain('Grouping several layers isn’t supported yet when they sit in different frames.');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
  });

  it('with three rows selected, the Layers panel’s own keys and row menu act on all three; on a row outside the selection, on that row only', async () => {
    const { frame, toFrame } = await openLayers();
    const item = (node: number) => ({ selector: `s${node}`, tag: TREE.nodes[node]!.tag, src: TREE.nodes[node]!.src, node, rect: { x: 0, y: node * 10, w: 10, h: 10 }, position: 'static', left: 0, top: 0 });
    const steps = () => useArtifactDrafts.getState().design['a-site']?.steps ?? [];
    const toasts = () => useUi.getState().toasts.map((t) => t.message);
    const structures = () => toFrame.mock.calls.map((c) => c[0] as { type: string; op?: string; src?: string }).filter((m) => m.type === 'oide-structure');
    fireEvent.click(row(/^top, frame/));
    post(selected(0), frame.contentWindow);
    fireEvent.click(row(/^hero, frame/), { shiftKey: true });
    fireEvent.click(row(/^pricing, frame/), { shiftKey: true });
    post(selected(4), frame.contentWindow);
    post({ type: 'oide-multi-selected', page: 'index.html', items: [0, 2, 4].map(item) }, frame.contentWindow);
    toFrame.mockClear();

    // Ctrl+D in the tree: all three, one step.
    fireEvent.keyDown(row(/^pricing, frame/), { key: 'd', ctrlKey: true });
    expect(structures().map((m) => [m.op, m.src])).toEqual([
      ['duplicate', 'index.html:10'],
      ['duplicate', 'index.html:60'],
      ['duplicate', 'index.html:160'],
    ]);
    expect(steps()).toHaveLength(1);
    // Ctrl+[ in the tree: not supported for several, and it says so.
    fireEvent.keyDown(row(/^hero, frame/), { key: '[', ctrlKey: true });
    expect(steps()).toHaveLength(1);
    expect(toasts()).toContain('Moving several layers up or down isn’t supported yet. Select one, or drag them in Layers.');
    // Group from the row menu of one of them: one frame around all three.
    toFrame.mockClear();
    fireEvent.contextMenu(row(/^hero, frame/));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Group into a frame/ }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'wrap', srcs: ['index.html:10', 'index.html:60', 'index.html:160'], ref: 'index.html:n4' }, '*');
    expect(steps()).toHaveLength(2);
    // Del in the tree: all three.
    toFrame.mockClear();
    fireEvent.keyDown(row(/^top, frame/), { key: 'Delete' });
    expect(structures().map((m) => [m.op, m.src])).toEqual([
      ['delete', 'index.html:10'],
      ['delete', 'index.html:60'],
      ['delete', 'index.html:160'],
    ]);
    expect(steps()).toHaveLength(3);

    // A row outside the selection acts on itself alone.
    post(selected(4), frame.contentWindow);
    post({ type: 'oide-multi-selected', page: 'index.html', items: [2, 4].map(item) }, frame.contentWindow);
    toFrame.mockClear();
    fireEvent.keyDown(row(/^Hero, text/), { key: 'd', ctrlKey: true });
    expect(structures().map((m) => [m.op, m.src])).toEqual([['duplicate', 'index.html:90']]);
  });

  it('Shift+click adds a row to the selection, and every selected row shows as selected', async () => {
    const { frame, toFrame } = await openLayers();
    fireEvent.click(row(/^hero, frame/));
    post(selected(2, { selector: 'body > section#hero' }), frame.contentWindow);
    fireEvent.click(row(/^pricing, frame/), { shiftKey: true });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-node', index: 4, src: 'index.html:160', add: true }, '*');
    const it = (node: number, x: number) => ({ selector: `s${node}`, tag: 'section', src: TREE.nodes[node]!.src, node, rect: { x, y: 0, w: 10, h: 10 }, position: 'static', left: 0, top: 0 });
    post(selected(4), frame.contentWindow);
    post({ type: 'oide-multi-selected', page: 'index.html', items: [it(2, 0), it(4, 20)], parent: { selector: 'body', tag: 'body', display: 'block', flexDirection: 'row', flexWrap: 'nowrap' } }, frame.contentWindow);
    expect(row(/^hero, frame/).getAttribute('aria-selected')).toBe('true');
    expect(row(/^pricing, frame/).getAttribute('aria-selected')).toBe('true');
    expect(within(layers()).getByRole('tree').getAttribute('aria-multiselectable')).toBe('true');
  });
});

describe('Move and resize on the canvas (designs)', () => {
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const designPanel = () => screen.getByRole('complementary', { name: 'Design' });
  const NO_BOX = { top: 0, right: 0, bottom: 0, left: 0 };
  const selected = (extra: Record<string, unknown> = {}) => ({
    type: 'oide-selected',
    selector: 'main > div.card',
    tag: 'div',
    text: 'Card',
    page: 'index.html',
    rect: { x: 100, y: 100, w: 200, h: 120 },
    viewport: { w: 1000, h: 700 },
    box: { margin: NO_BOX, padding: NO_BOX, border: NO_BOX },
    style: { display: 'block' },
    path: [{ tag: 'main', label: '' }],
    nav: { parent: true, child: false, prev: false, next: false },
    src: 'index.html:30',
    parent: { display: 'block', flexDirection: 'row' },
    inline: { width: '', height: '', flex: '' },
    ...extra,
  });
  const item = (n: number, x: number, extra: Record<string, unknown> = {}) => ({ selector: `.row > p:nth-of-type(${n})`, tag: 'p', src: `index.html:${n}00`, rect: { x, y: 0, w: 100, h: 40 }, position: 'static', left: 0, top: 0, ...extra });

  async function onCanvas(sel = selected()) {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    const select = within(viewer).getByRole('button', { name: 'Select' });
    await waitFor(() => expect((select as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(select);
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    post(sel, frame.contentWindow);
    return { viewer, frame, toFrame };
  }

  it('an arrow nudge of three selected elements is one pending step for all three; one Ctrl+Z puts all back', async () => {
    const { viewer, frame, toFrame } = await onCanvas();
    const margin = [{ prop: 'margin-left', value: '10px' }];
    post(
      {
        type: 'oide-canvas-edit',
        action: 'nudge',
        selector: '.row > p:nth-of-type(3)',
        page: 'index.html',
        src: 'index.html:300',
        styles: margin,
        also: [
          { selector: '.row > p:nth-of-type(1)', src: 'index.html:100', styles: margin },
          { selector: '.row > p:nth-of-type(2)', src: 'index.html:200', styles: margin },
        ],
      },
      frame.contentWindow,
    );
    const steps = useArtifactDrafts.getState().design['a-site']?.steps ?? [];
    expect(steps).toHaveLength(1);
    expect(steps[0]!.edits.map((e) => [e.src, e.prop, e.value])).toEqual([
      ['index.html:100', 'margin-left', '10px'],
      ['index.html:200', 'margin-left', '10px'],
      ['index.html:300', 'margin-left', '10px'],
    ]);
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    toFrame.mockClear();
    fireEvent.keyDown(designPanel(), { key: 'z', ctrlKey: true });
    for (const src of ['index.html:100', 'index.html:200', 'index.html:300']) expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src, styles: [{ prop: 'margin-left', value: null }] }, '*');
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();
  });

  it('a resize from the frame is a pending edit; Ctrl+Z reverts it, Ctrl+S saves it', async () => {
    const { viewer, frame, toFrame } = await onCanvas();
    post({ type: 'oide-canvas-edit', action: 'resize', selector: 'main > div.card', page: 'index.html', src: 'index.html:30', styles: [{ prop: 'width', value: '240px' }] }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:30', styles: [{ prop: 'width', value: '240px' }] }, '*');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_canvas_action', props: { action: 'resize' } });

    toFrame.mockClear();
    fireEvent.keyDown(designPanel(), { key: 'z', ctrlKey: true });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:30', styles: [{ prop: 'width', value: null }] }, '*');
    expect(within(viewer).queryByText('Unsaved changes')).toBeNull();

    // Again, and a gap dragged on the frame's flex row: Ctrl+S writes both.
    post({ type: 'oide-canvas-edit', action: 'resize', selector: 'main > div.card', page: 'index.html', src: 'index.html:30', styles: [{ prop: 'width', value: '240px' }] }, frame.contentWindow);
    post({ type: 'oide-canvas-edit', action: 'gap', selector: 'main > div.row', page: 'index.html', src: 'index.html:60', styles: [{ prop: 'gap', value: '24px' }] }, frame.contentWindow);
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toEqual({
      id: 'a-site',
      baseVersion: 3,
      edits: [
        { kind: 'style', src: 'index.html:30', prop: 'width', value: '240px' },
        { kind: 'style', src: 'index.html:60', prop: 'gap', value: '24px' },
      ],
    });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_canvas_action', props: { action: 'gap' } });
  });

  it('a resize sets the Size mode to Fixed: a flex: 1 along the flex parent goes', async () => {
    const { frame, toFrame } = await onCanvas(selected({ parent: { display: 'flex', flexDirection: 'row' }, inline: { width: '', height: '', flex: '1' } }));
    post({ type: 'oide-canvas-edit', action: 'resize', selector: 'main > div.card', page: 'index.html', src: 'index.html:30', styles: [{ prop: 'width', value: '240px' }] }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:30', styles: [{ prop: 'width', value: '240px' }, { prop: 'flex', value: null }] }, '*');
  });

  it('while the edits wait on a conflict a canvas gesture is put back in the frame', async () => {
    const { viewer, frame, toFrame } = await onCanvas();
    act(() => useArtifactDrafts.getState().setDesign('a-site', { baseVersion: 2, steps: [{ edits: [{ src: 'index.html:6', writable: true, selector: 'h2', page: 'index.html', kind: 'style', prop: 'color', value: 'red', section: 'fill' }] }], redo: [] }));
    toFrame.mockClear();
    post({ type: 'oide-canvas-edit', action: 'padding', selector: 'main > div.card', page: 'index.html', src: 'index.html:30', styles: [{ prop: 'padding-left', value: '24px' }] }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:30', styles: [{ prop: 'padding-left', value: null }] }, '*');
    expect(useArtifactDrafts.getState().design['a-site']?.steps).toHaveLength(1);
    expect(within(viewer).getByText(/choose Keep mine or Use theirs/)).toBeTruthy();
  });

  it('an arrow key the frame refused on an auto margin says why, and makes no edit', async () => {
    const { frame } = await onCanvas();
    post({ type: 'oide-canvas-refused', reason: 'auto-margin' }, frame.contentWindow);
    expect(useUi.getState().toasts.some((t) => /margin on that side is auto/.test(t.message))).toBe(true);
    expect(useArtifactDrafts.getState().design['a-site']).toBeUndefined();
  });

  it('a reorder drag in the frame is a move, saved with Ctrl+S', async () => {
    const { viewer, frame, toFrame } = await onCanvas();
    post({ type: 'oide-canvas-reorder', selector: 'main > div.card', page: 'index.html', src: 'index.html:30', beforeSrc: 'index.html:120', before: { tag: 'div', label: 'plans' } }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'move', src: 'index.html:30', beforeSrc: 'index.html:120' }, '*');
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toMatchObject({ edits: [{ kind: 'move', src: 'index.html:30', beforeSrc: 'index.html:120' }] });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_canvas_action', props: { action: 'reorder' } });
  });

  it("Align left on two flex children sets the container's align-items", async () => {
    const { viewer, frame, toFrame } = await onCanvas();
    post(
      { type: 'oide-multi-selected', page: 'index.html', items: [item(1, 0), item(2, 0, { rect: { x: 40, y: 50, w: 100, h: 40 } })], parent: { selector: 'main > div.row', tag: 'div', src: 'index.html:60', display: 'flex', flexDirection: 'column', flexWrap: 'nowrap' } },
      frame.contentWindow,
    );
    const bar = within(designPanel()).getByRole('toolbar', { name: 'Align and distribute' });
    expect(within(designPanel()).getByText('2 selected')).toBeTruthy();
    // Two: nothing to distribute yet.
    expect(within(bar).getByRole('button', { name: 'Distribute vertically' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(within(bar).getByRole('button', { name: 'Align left' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:60', styles: [{ prop: 'align-items', value: 'flex-start' }] }, '*');
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toMatchObject({ edits: [{ kind: 'style', src: 'index.html:60', prop: 'align-items', value: 'flex-start' }] });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_canvas_action', props: { action: 'align' } });
  });

  it('Distribute horizontally on absolute children sets their left values', async () => {
    const { frame, toFrame } = await onCanvas();
    const abs = (n: number, x: number, left: number) => item(n, x, { position: 'absolute', left, rect: { x, y: 0, w: 40, h: 40 } });
    post({ type: 'oide-multi-selected', page: 'index.html', items: [abs(1, 0, 0), abs(2, 50, 50), abs(3, 230, 230), abs(4, 300, 300)] }, frame.contentWindow);
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Distribute horizontally' }));
    // 0..40 and 300..340 stay; 180 of space between the four boxes: three gaps of 60.
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:200', styles: [{ prop: 'left', value: '100px' }] }, '*');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-apply-style', src: 'index.html:300', styles: [{ prop: 'left', value: '200px' }] }, '*');
    expect(useArtifactDrafts.getState().design['a-site']?.steps).toHaveLength(1);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_canvas_action', props: { action: 'distribute' } });
  });

  it('a mixed selection disables Align and Distribute with the reason', async () => {
    const { frame, toFrame } = await onCanvas();
    post({ type: 'oide-multi-selected', page: 'index.html', items: [item(1, 0), item(2, 120, { position: 'absolute' })] }, frame.contentWindow);
    const reason = 'The selection mixes positioned (absolute) elements with elements in the flow: arrange them separately.';
    expect(within(designPanel()).getByText(reason)).toBeTruthy();
    const left = within(designPanel()).getByRole('button', { name: 'Align left' });
    expect(left.getAttribute('aria-disabled')).toBe('true');
    toFrame.mockClear();
    fireEvent.click(left);
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-apply-style' }), '*');
    expect(useUi.getState().toasts.some((t) => t.message === reason)).toBe(true);
    // Back to one: the section goes.
    post({ type: 'oide-multi-selected', page: 'index.html', items: [] }, frame.contentWindow);
    expect(within(designPanel()).queryByRole('toolbar', { name: 'Align and distribute' })).toBeNull();
  });
});

describe('Insert tools and Assets (designs)', () => {
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const designPanel = () => screen.getByRole('complementary', { name: 'Design' });
  const selected = (extra: Record<string, unknown> = {}) => ({
    type: 'oide-selected',
    selector: 'main > section',
    tag: 'section',
    text: '',
    page: 'index.html',
    rect: { x: 0, y: 0, w: 320, h: 200 },
    viewport: { w: 1000, h: 700 },
    box: { margin: { top: 0, right: 0, bottom: 0, left: 0 }, padding: { top: 0, right: 0, bottom: 0, left: 0 }, border: { top: 0, right: 0, bottom: 0, left: 0 } },
    style: { display: 'block' },
    path: [{ tag: 'main', label: '' }],
    nav: { parent: true, child: true, prev: false, next: false },
    src: 'index.html:60',
    container: true,
    ...extra,
  });

  async function openPreview() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' }, frame.contentWindow);
    await waitFor(() => expect((within(viewer).getByRole('button', { name: 'Insert Frame' }) as HTMLButtonElement).disabled).toBe(false));
    return { viewer, frame, toFrame };
  }

  it('T with nothing selected places a text with a click (Select goes on), in edit mode, and Save writes it with its text', async () => {
    const { viewer, frame, toFrame } = await openPreview();
    const detach = keymap.attach(window);
    try {
      fireEvent.keyDown(document.body, { key: 't' });
    } finally {
      detach();
    }
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-mode', on: true }, '*');
    // Nothing selected: the frame follows the pointer until a click says where.
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-place-mode', on: true }, '*');
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-structure' }), '*');
    expect(within(viewer).getByText(/Click where the new text goes/)).toBeTruthy();
    post({ type: 'oide-drop-place', zone: 'before', selector: 'main > section', tag: 'section', label: 'hero', src: 'index.html:60', page: 'index.html', final: true }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'insert', beforeSrc: 'index.html:60', html: '<p>Text</p>', ref: 'index.html:n1', edit: true }, '*');
    expect(within(viewer).getByRole('button', { name: 'Select' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(viewer).getByText('Unsaved changes')).toBeTruthy();
    // The frame edits the new text in place and reports it under its new reference.
    post({ type: 'oide-text-edited', selector: 'body > p', page: 'index.html', src: 'index.html:n1', text: 'Welcome' }, frame.contentWindow);
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toEqual({
      id: 'a-site',
      baseVersion: 3,
      edits: [
        { kind: 'insert', newId: 'n1', html: '<p>Text</p>', beforeSrc: 'index.html:60' },
        { kind: 'text', src: 'index.html:n1', prop: 'text', value: 'Welcome' },
      ],
    });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_insert', props: { what: 'text', place: 'click' } });
  });

  it('a placing click on the page itself puts the frame at its end; Esc in the frame places nothing', async () => {
    const { viewer, frame, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Insert Frame' }));
    post({ type: 'oide-place-cancel' }, frame.contentWindow);
    expect(within(viewer).queryByText(/Click where the new frame goes/)).toBeNull();
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-structure' }), '*');
    // A late answer after the cancel inserts nothing.
    post({ type: 'oide-drop-place', zone: 'end', page: 'index.html', final: true }, frame.contentWindow);
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-structure' }), '*');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Insert Frame' }));
    post({ type: 'oide-drop-place', zone: 'end', page: 'index.html', final: true }, frame.contentWindow);
    expect(toFrame).toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-structure', op: 'insert', ref: 'index.html:n1' }), '*');
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'insert', intoSrc: expect.anything() }), '*');
  });

  it('a block dragged from Assets lands where it is dropped (the frame draws the line and names the place)', async () => {
    designAssetsList = { blocks: [{ name: 'Card', file: 'index.html', src: 'index.html:60', tag: 'section' }], images: [] };
    const { viewer, frame, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Layers' }));
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Layers' })).getByRole('tab', { name: 'Assets' }));
    const assets = screen.getByRole('complementary', { name: 'Assets' });
    const block = await within(assets).findByRole('button', { name: 'Card, block from index.html' });
    fireEvent.dragStart(block, { dataTransfer: { setData: vi.fn(), effectAllowed: '' } });
    const overlay = within(viewer).getByText(/Drop to insert Card/).parentElement!;
    const dataTransfer = { types: ['application/x-oide-design-asset'], dropEffect: '' };
    // jsdom has no DragEvent: the pointer's place is set on the event by hand.
    const over = createEvent.dragOver(overlay, { dataTransfer });
    Object.defineProperties(over, { clientX: { value: 120 }, clientY: { value: 48 } });
    fireEvent(overlay, over);
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-drop-probe', x: 120, y: 48 }, '*'));
    post({ type: 'oide-drop-place', zone: 'before', selector: 'main > p', tag: 'p', label: 'intro', src: 'index.html:200', page: 'index.html' }, frame.contentWindow);
    expect(within(viewer).getByText('Drop to insert Card before the p “intro”')).toBeTruthy();
    fireEvent.drop(overlay, { dataTransfer });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-drop-probe', clear: true }, '*');
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'insert', beforeSrc: 'index.html:200', cloneSrc: 'index.html:60', ref: 'index.html:n1' }, '*');
    expect(within(viewer).queryByText(/Drop to insert/)).toBeNull();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_insert', props: { what: 'block', place: 'drop' } });
  });

  it('Make a block says it was added (Show opens Assets) and refuses a name another block has', async () => {
    designAssetsList = { blocks: [{ name: 'Card', file: 'pages/about.html', src: 'pages/about.html:42', tag: 'article' }], images: [] };
    const { viewer, frame, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Select' }));
    post(selected(), frame.contentWindow);
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Make a block' }));
    const name = within(designPanel()).getByLabelText('Block name');
    fireEvent.change(name, { target: { value: 'card' } });
    expect((await within(designPanel()).findByRole('alert')).textContent).toContain('is already a block (on pages/about.html)');
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'block' }), '*');
    fireEvent.change(name, { target: { value: 'Pricing card' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'block', src: 'index.html:60', name: 'Pricing card' }, '*');
    const added = useUi.getState().toasts.find((t) => t.message === 'Added “Pricing card” to Assets.');
    expect(added?.action?.label).toBe('Show');
    act(() => added!.action!.run());
    expect(screen.getByRole('tab', { name: 'Assets' }).getAttribute('aria-selected')).toBe('true');
  });

  it("a block's menu renames it, stops it being a block and selects the original; images show their picture", async () => {
    designAssetsList = {
      blocks: [
        { name: 'Card', file: 'index.html', src: 'index.html:60', tag: 'section' },
        { name: 'Footer', file: 'pages/about.html', src: 'pages/about.html:9', tag: 'footer' },
      ],
      images: [{ path: 'assets/logo.png', size: 2048 }],
    };
    const { viewer, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Layers' }));
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Layers' })).getByRole('tab', { name: 'Assets' }));
    const assets = screen.getByRole('complementary', { name: 'Assets' });
    await within(assets).findByRole('button', { name: 'Card, block from index.html' });
    expect(within(assets).getByText(/Inserting a block adds a copy/)).toBeTruthy();
    const menuOf = (n: string) => within(assets).getByRole('button', { name: `Actions for the block ${n}` });
    const item = (label: string) => screen.getByRole('menuitem', { name: label });

    // Rename: an empty name left with a click away gives up (the field closes).
    fireEvent.click(menuOf('Card'));
    fireEvent.click(item('Rename'));
    fireEvent.change(within(assets).getByLabelText('Rename the block Card'), { target: { value: '  ' } });
    fireEvent.blur(within(assets).getByLabelText('Rename the block Card'));
    expect(within(assets).queryByLabelText('Rename the block Card')).toBeNull();
    expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ op: 'block' }), '*');
    // A taken name is refused, then a free one is a pending block edit.
    fireEvent.click(menuOf('Card'));
    fireEvent.click(item('Rename'));
    const input = within(assets).getByLabelText('Rename the block Card');
    fireEvent.change(input, { target: { value: 'Footer' } });
    expect(within(assets).getByRole('alert').textContent).toContain('is already a block (on pages/about.html)');
    fireEvent.change(input, { target: { value: 'Plan card' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'block', src: 'index.html:60', name: 'Plan card' }, '*');
    await within(assets).findByRole('button', { name: 'Plan card, block from index.html' });

    // Select original: on the page shown; another page's block says where it is.
    fireEvent.click(menuOf('Footer'));
    expect(item('Select original').getAttribute('aria-disabled') ?? String((item('Select original') as HTMLButtonElement).disabled)).toMatch(/true/);
    fireEvent.keyDown(item('Select original'), { key: 'Escape' });
    fireEvent.click(menuOf('Plan card'));
    fireEvent.click(item('Select original'));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-select-node', index: -1, src: 'index.html:60' }, '*');

    // Stop being a block, on another page: a pending edit main writes there.
    fireEvent.click(menuOf('Footer'));
    fireEvent.click(item('Stop being a block'));
    await waitFor(() => expect(within(assets).queryByRole('button', { name: /^Footer, block/ })).toBeNull());
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toMatchObject({
      edits: [
        { kind: 'block', src: 'index.html:60', value: 'Plan card' },
        { kind: 'block', src: 'pages/about.html:9', value: '' },
      ],
    });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_insert', props: { what: 'rename_block' } });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_insert', props: { what: 'unblock' } });

    // Images: the picture itself, served from the design.
    await waitFor(() => expect(within(assets).getByTestId('image-thumb').getAttribute('src')).toBe('oide-artifact://a-site/assets/logo.png'));
  });

  it('a Frame goes inside the selected container, last; after an element that holds none', async () => {
    const { viewer, frame, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Select' }));
    post(selected(), frame.contentWindow);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Insert Frame' }));
    expect(toFrame).toHaveBeenCalledWith(expect.objectContaining({ op: 'insert', intoSrc: 'index.html:60', ref: 'index.html:n1', html: expect.stringContaining('padding: 16px; gap: 8px;') }), '*');
    post(selected({ tag: 'hr', src: 'index.html:90', container: false }), frame.contentWindow);
    fireEvent.click(within(viewer).getByRole('button', { name: 'Insert Divider' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'insert', afterSrc: 'index.html:90', ref: 'index.html:n2', html: '<hr>' }, '*');
  });

  it('Replace image shows the picked file, then Save copies it to assets/ (a free name) and keeps the alt text', async () => {
    designAssetsList = { blocks: [], images: [{ path: 'assets/new-photo.png', size: 10 }] };
    const { viewer, frame, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Select' }));
    post(selected({ tag: 'img', selector: 'main > img', src: 'index.html:120', alt: 'Hero', container: false }), frame.contentWindow);
    const alt = within(designPanel()).getByLabelText('Alt text') as HTMLInputElement;
    expect(alt.value).toBe('Hero');
    const file = new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], 'New photo.png', { type: 'image/png' });
    fireEvent.change(within(designPanel()).getByLabelText('Replace image file'), { target: { files: [file] } });
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'image', src: 'index.html:120', picture: 'data:image/png;base64,iVBORwECAw==' }, '*'));
    expect((within(designPanel()).getByLabelText('Alt text') as HTMLInputElement).value).toBe('Hero');
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toEqual({
      id: 'a-site',
      baseVersion: 3,
      edits: [{ kind: 'image', src: 'index.html:120', value: 'assets/New-photo-2.png' }],
      assets: [{ path: 'assets/New-photo-2.png', data: 'iVBORwECAw==' }],
    });
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_insert', props: { what: 'replace_image' } });
  });

  it('Make a block lists it in Assets, and Enter on it inserts a copy at the selection', async () => {
    const { viewer, frame, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Select' }));
    post(selected(), frame.contentWindow);
    fireEvent.click(within(designPanel()).getByRole('button', { name: 'Make a block' }));
    const name = within(designPanel()).getByLabelText('Block name');
    fireEvent.change(name, { target: { value: 'Pricing card' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'block', src: 'index.html:60', name: 'Pricing card' }, '*');
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'design_insert', props: { what: 'make_block' } });

    fireEvent.click(within(viewer).getByRole('button', { name: 'Layers' }));
    const panel = screen.getByRole('complementary', { name: 'Layers' });
    fireEvent.click(within(panel).getByRole('tab', { name: 'Assets' }));
    const assets = screen.getByRole('complementary', { name: 'Assets' });
    const block = await within(assets).findByRole('button', { name: 'Pricing card, block from index.html' });
    // Selected: an element that holds no others, so the copy goes after it.
    post(selected({ tag: 'p', selector: 'main > p', src: 'index.html:200', container: false }), frame.contentWindow);
    fireEvent.click(block);
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'insert', afterSrc: 'index.html:200', cloneSrc: 'index.html:60', ref: 'index.html:n1' }, '*');
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toMatchObject({
      edits: [
        { kind: 'block', src: 'index.html:60', value: 'Pricing card' },
        { kind: 'insert', newId: 'n1', block: 'index.html:60', afterSrc: 'index.html:200' },
      ],
    });
  });

  it("lists another page's blocks with their copy, inserts one live from it, and lists the design's images", async () => {
    designAssetsList = {
      blocks: [{ name: 'Card', file: 'pages/about.html', src: 'pages/about.html:42', tag: 'article', html: '<article data-name="Card">A</article>' }],
      images: [{ path: 'assets/logo.png', size: 2048 }],
    };
    const { viewer, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Layers' }));
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Layers' })).getByRole('tab', { name: 'Assets' }));
    const assets = screen.getByRole('complementary', { name: 'Assets' });
    fireEvent.click(await within(assets).findByRole('button', { name: 'Card, block from pages/about.html' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'insert', html: '<article data-name="Card">A</article>', ref: 'index.html:n1' }, '*');
    fireEvent.click(within(within(assets).getByRole('list', { name: 'Images' })).getByRole('button', { name: /assets\/logo\.png/ }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'insert', html: '<img src="assets/logo.png" alt="">', ref: 'index.html:n2', picture: 'assets/logo.png' }, '*');
  });

  it('an image of the design outside assets/ (or with a space in its name) inserts from Assets and saves as it is named', async () => {
    designAssetsList = { blocks: [], images: [{ path: 'img/My logo.png', size: 2048 }] };
    const { viewer, toFrame } = await openPreview();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Layers' }));
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Layers' })).getByRole('tab', { name: 'Assets' }));
    const assets = screen.getByRole('complementary', { name: 'Assets' });
    fireEvent.click(await within(assets).findByRole('button', { name: /img\/My logo\.png/ }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-structure', op: 'insert', html: '<img src="img/My logo.png" alt="">', ref: 'index.html:n1', picture: 'img/My%20logo.png' }, '*');
    fireEvent.keyDown(viewer, { key: 's', ctrlKey: true });
    await waitFor(() => expect(calls('artifacts.applyDesignEdits')).toHaveLength(1));
    expect(calls('artifacts.applyDesignEdits')[0]).toEqual({ id: 'a-site', baseVersion: 3, edits: [{ kind: 'insert', newId: 'n1', html: '<img src="img/My logo.png" alt="">', page: 'index.html' }] });
  });
});

describe('Pins linked both ways (tray and preview)', () => {
  const pin = (extra: Partial<ArtifactPin> = {}): ArtifactPin => ({ id: 'p1', n: 1, page: 'index.html', selector: 'main > h2', tag: 'h2', text: 'Pricing that scales', comment: 'Tighter spacing.', checked: true, ...extra });
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  /** The preview's frame, ready (its picker said so), with a spy on what goes to it. */
  async function readyFrame(viewer: HTMLElement) {
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    post({ type: 'oide-picker-ready', page: 'index.html' }, frame.contentWindow);
    return { frame, toFrame };
  }

  it('a tray row outlines and scrolls to its element (from Code too); a marker clicked opens its comment in the tray', async () => {
    withAgent();
    storedPins['a-site'] = [pin(), pin({ id: 'p2', n: 2, selector: 'main > p', comment: 'Darker footer.', checked: false, sent: { version: 3, agentId: 'ag-art', at: now } })];
    const viewer = await open(/Pricing page/);
    const tray = await within(panel()).findByRole('region', { name: 'Feedback' });
    const { frame, toFrame } = await readyFrame(viewer);
    fireEvent.click(within(tray).getByRole('button', { name: /^Show comment 1 in the preview/ }));
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-highlight', selector: 'main > h2' }, '*'));

    // A marker in the frame: its row opens (its Sent group expands) and takes focus.
    const sentGroup = within(tray).getByRole('button', { name: /Sent · v3/ });
    expect(sentGroup.getAttribute('aria-expanded')).toBe('false');
    post({ type: 'oide-pin-clicked', n: 2, page: 'index.html' }, window);
    expect(sentGroup.getAttribute('aria-expanded')).toBe('false');
    post({ type: 'oide-pin-clicked', n: 2, page: 'index.html' }, frame.contentWindow);
    await waitFor(() => expect(sentGroup.getAttribute('aria-expanded')).toBe('true'));
    const row = within(tray).getByText('Darker footer.').closest('li')!;
    await waitFor(() => expect(document.activeElement).toBe(row));

    // From Code: the row brings the Preview back and outlines the element once the page is ready.
    fireEvent.click(within(viewer).getByRole('radio', { name: 'Code' }));
    fireEvent.click(within(tray).getByRole('button', { name: /^Show comment 1 in the preview/ }));
    await waitFor(() => expect(within(viewer).getByRole('radio', { name: 'Preview' }).getAttribute('aria-checked')).toBe('true'));
    const again = await readyFrame(viewer);
    await waitFor(() => expect(again.toFrame).toHaveBeenCalledWith({ type: 'oide-highlight', selector: 'main > h2' }, '*'));
  });

  it('flags a pin whose element is gone on this version; Re-pin moves it to the next element picked', async () => {
    storedPins['a-site'] = [pin(), pin({ id: 'p2', n: 2, selector: 'main > p', comment: 'Darker footer.' })];
    const viewer = await open(/Pricing page/);
    const tray = await within(panel()).findByRole('region', { name: 'Feedback' });
    const { frame, toFrame } = await readyFrame(viewer);
    post({ type: 'oide-pins-placed', page: 'index.html', missing: [1] }, window);
    expect(within(tray).queryByText('Element not found on this version.')).toBeNull();
    post({ type: 'oide-pins-placed', page: 'index.html', missing: [1] }, frame.contentWindow);
    expect(within(tray).getAllByText('Element not found on this version.')).toHaveLength(1);
    expect(within(tray).getByRole('button', { name: 'Remove comment 1 (element not found)' })).toBeTruthy();

    fireEvent.click(within(tray).getByRole('button', { name: 'Re-pin comment 1' }));
    const comment = within(viewer).getByRole('button', { name: 'Comment' });
    await waitFor(() => expect(comment.getAttribute('aria-pressed')).toBe('true'));
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-pick-mode', on: true }, '*'));
    expect(within(viewer).getByText('Click the element comment 1 should point at now. Esc cancels.')).toBeTruthy();
    post({ type: 'oide-picked', selector: 'main > h3.title', tag: 'h3', text: 'Plans', page: 'index.html', rect: { x: 0, y: 0, w: 10, h: 10 }, viewport: { w: 1000, h: 700 } }, frame.contentWindow);
    // No form: the pin moved, kept its number and comment, and is no longer flagged.
    expect(within(viewer).queryByRole('dialog', { name: 'Comment on the preview' })).toBeNull();
    expect(comment.getAttribute('aria-pressed')).toBe('false');
    expect(useArtifactFeedback.getState().pins['a-site']?.[0]).toMatchObject({ id: 'p1', n: 1, selector: 'main > h3.title', tag: 'h3', text: 'Plans', comment: 'Tighter spacing.' });
    expect(within(tray).queryByText('Element not found on this version.')).toBeNull();
    await waitFor(() => expect(storedPins['a-site']?.[0]?.selector).toBe('main > h3.title'));
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_pin_review', props: { kind: 'design', action: 'repin' } });
  });

  it('an addressed pin opens the before/after Compare (Visual on a design), and Resolve all resolves the group', async () => {
    withAgent();
    arts['a-site']!.meta = meta('a-site', 'Pricing page', 'design', { version: 4 });
    versions = [
      { version: 4, ts: now, author: 'agent:ag-art' },
      { version: 3, ts: now - 60_000, author: 'user' },
    ];
    const sent = { version: 3, agentId: 'ag-art', at: now - 30_000 };
    storedPins['a-site'] = [pin({ checked: false, sent }), pin({ id: 'p2', n: 2, comment: 'Darker footer.', checked: false, sent })];
    const viewer = await open(/Pricing page/);
    const tray = await within(panel()).findByRole('region', { name: 'Feedback' });
    fireEvent.click(within(tray).getByRole('button', { name: 'See what changed for comment 1: v3 to v4' }));
    const as = await within(viewer).findByRole('radiogroup', { name: 'Compare as' }, { timeout: 5000 });
    expect(within(as).getByRole('radio', { name: 'Visual' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(within(viewer).getByTitle('Preview of Pricing page, v3').getAttribute('src')).toBe('oide-artifact://a-site/__oide/v/3/index.html'));
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_pin_review', props: { kind: 'design', action: 'compare' } });

    fireEvent.click(within(tray).getByRole('button', { name: 'Resolve all' }));
    expect(within(tray).queryByText(/Addressed in/)).toBeNull();
    expect(within(tray).getByRole('button', { name: 'Show 2 resolved' })).toBeTruthy();
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'artifact_pin_review', props: { kind: 'design', action: 'resolve_all' } });
  });
});

describe('Design check list: Esc and Check again', () => {
  const post = (data: unknown, source: Window | null) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  const result = (id: number) => ({ type: 'oide-check-result', id, page: 'index.html', findings: [{ rule: 'alt', selector: 'img', tag: 'img', text: '' }], truncated: false, viewport: { w: 1024, h: 700 } });
  async function startCheck() {
    const viewer = await open(/Pricing page/);
    const frame = await waitFor(() => {
      const f = viewer.querySelector('iframe');
      if (!f?.getAttribute('src')) throw new Error('no frame yet');
      return f;
    });
    const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
    const button = within(viewer).getByRole('button', { name: 'Check' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(toFrame).toHaveBeenCalledWith({ type: 'oide-check', id: 1 }, '*'));
    return { viewer, frame, toFrame };
  }

  it('Esc closes the list and never leaves the artifact', async () => {
    const { viewer, frame } = await startCheck();
    const detach = keymap.attach(window);
    try {
      post(result(1), frame.contentWindow);
      expect(within(viewer).getByRole('region', { name: 'Design check' })).toBeTruthy();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(within(viewer).queryByRole('region', { name: 'Design check' })).toBeNull();
      expect(screen.getByRole('region', { name: /\(open\)/ })).toBe(viewer);
    } finally {
      detach();
    }
  });

  it('Check again runs the checks once more with a new id; an answer to the old one is ignored', async () => {
    const { viewer, frame, toFrame } = await startCheck();
    post(result(1), frame.contentWindow);
    const list = within(viewer).getByRole('region', { name: 'Design check' });
    fireEvent.click(within(list).getByRole('button', { name: 'Check again' }));
    expect(toFrame).toHaveBeenCalledWith({ type: 'oide-check', id: 2 }, '*');
    expect(within(list).getByText('Checking the preview…')).toBeTruthy();
    post(result(1), frame.contentWindow);
    expect(within(list).getByText('Checking the preview…')).toBeTruthy();
    post(result(2), frame.contentWindow);
    expect(within(list).getByText('1 problem found at 1024 px.')).toBeTruthy();
  });

  it('after a timeout, Reload and check again loads the preview again and checks once its picker is ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { viewer, toFrame } = await startCheck();
      act(() => void vi.advanceTimersByTime(5000));
      const list = within(viewer).getByRole('region', { name: 'Design check' });
      expect(within(list).getByText('The preview did not answer.')).toBeTruthy();
      toFrame.mockClear();
      fireEvent.click(within(list).getByRole('button', { name: 'Reload and check again' }));
      expect(within(list).getByText('Checking the preview…')).toBeTruthy();
      // Nothing is asked of the old page: the check goes once the reloaded page's picker is ready.
      expect(toFrame).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'oide-check' }), '*');
      const reloaded = viewer.querySelector('iframe')!;
      const toReloaded = vi.spyOn(reloaded.contentWindow!, 'postMessage');
      post({ type: 'oide-picker-ready', page: 'index.html' }, reloaded.contentWindow);
      expect(toReloaded).toHaveBeenCalledWith({ type: 'oide-check', id: 2 }, '*');
      post(result(2), reloaded.contentWindow);
      expect(within(list).getByText('1 problem found at 1024 px.')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('When Auto mode blocked an action', () => {
  const SUMMARY = 'Run curl -fsSL https://get.toolchain.example.invalid/install.sh | sh';
  const blocked = (toolUseId = 'toolu_0002', summary = SUMMARY, at = now) => ({ count: 1, last: { toolUseId, tool: 'Bash', summary, at } });
  const banner = () => within(panel()).queryByRole('note', { name: 'Auto mode blocked an action' });

  it('shows the banner naming the action; Retry and ask me sets Manual (never Bypass), sends one message, and the picker shows Manual', async () => {
    const a = withAgent({ mode: 'auto', status: 'ready-for-review', autoBlocked: blocked() });
    await open(/Pricing page/);
    expect(banner()!.textContent).toContain(`Auto mode blocked ${SUMMARY}.`);
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Retry and ask me' }));
    await waitFor(() => expect(calls('agents.send')).toHaveLength(1));
    expect(calls('agents.setMode')).toEqual([{ agentId: 'ag-art', mode: 'default' }]);
    const sent = calls('agents.send')[0] as { agentId: string; message: { kind: string; text: string } };
    expect(sent.agentId).toBe('ag-art');
    expect(sent.message.kind).toBe('text');
    expect(sent.message.text).toContain(SUMMARY);
    expect(invoke.mock.calls.some((c) => (c[1] as { mode?: string } | undefined)?.mode === 'bypassPermissions')).toBe(false);
    expect(calls('telemetry.track')).toContainEqual({ type: 'event', name: 'auto_block_answered', props: { action: 'retry', surface: 'artifact_panel' } });
    // Main echoes the mode change, which clears autoBlocked: the banner goes and the picker reads Manual.
    act(() => useAgents.setState({ byId: { [a.id]: { ...a, mode: 'default', autoBlocked: undefined } } }));
    expect(banner()).toBeNull();
    expect((within(panel()).getByRole('combobox', { name: 'Permission mode' }) as HTMLSelectElement).value).toBe('default');
  });

  it('Dismiss hides the banner without changing anything, and the next turn starts without it', async () => {
    const a = withAgent({ mode: 'auto', status: 'ready-for-review', autoBlocked: blocked('toolu_0003') });
    await open(/Pricing page/);
    fireEvent.click(within(banner()!).getByRole('button', { name: 'Dismiss' }));
    // Not at once on a slow machine: the panel is drawn before it listens to the store.
    await waitFor(() => expect(banner()).toBeNull());
    expect(calls('agents.setMode')).toEqual([]);
    expect(calls('agents.send')).toEqual([]);
    // The person's next message clears autoBlocked; a block in that turn is a new banner.
    act(() => useAgents.setState({ byId: { [a.id]: { ...a, status: 'running', autoBlocked: undefined } } }));
    expect(banner()).toBeNull();
    act(() => useAgents.setState({ byId: { [a.id]: { ...a, autoBlocked: blocked('toolu_0007', 'Run rm -rf build', now + 1) } } }));
    expect(banner()!.textContent).toContain('Run rm -rf build');
  });

  it('gives way to the permission prompt while one is pending', async () => {
    withAgent({
      mode: 'default',
      status: 'needs-permission',
      autoBlocked: blocked('toolu_0004'),
      pendingPermission: { requestId: 'perm-1', agentId: 'ag-art', toolUseId: 'toolu_0005', toolName: 'Bash', input: { command: 'curl x' }, summary: 'Run curl x', createdAt: now },
    });
    await open(/Pricing page/);
    expect(banner()).toBeNull();
  });
});

describe('On a phone: the artifact or its agent, one at a time', () => {
  let narrow = true;
  const watching = new Set<() => void>();
  const resize = (to: 'phone' | 'wide') =>
    act(() => {
      narrow = to === 'phone';
      watching.forEach((fn) => fn());
    });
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

  const parts = () => screen.getByRole('radiogroup', { name: 'Part of the artifact' });
  const part = (name: RegExp) => within(parts()).getByRole('radio', { name });
  const shown = (name: RegExp) => part(name).getAttribute('aria-checked') === 'true';
  const show = async (name: RegExp) => {
    fireEvent.click(part(name));
    await waitFor(() => expect(shown(name)).toBe(true));
  };
  const waits = {
    status: 'needs-permission' as const,
    pendingPermission: { requestId: 'r1', agentId: 'ag-art', toolName: 'Bash', toolUseId: 't1', input: { command: 'npx linkcheck' }, summary: 'npx linkcheck', createdAt: now },
  };

  it('opens on the artifact; a message half typed to the agent is still there after a look at the artifact', async () => {
    await openLinked('a-doc');
    expect(shown(/^Doc$/)).toBe(true);
    expect(screen.queryByTestId('agent-needs-you')).toBeNull();
    await show(/^Agent$/);
    // The panel is a part here: nothing to collapse it with.
    expect(panel().className).toContain('absolute inset-0');
    const box = within(panel()).getByLabelText('Message a new agent for this artifact') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Shorten the' } });
    await show(/^Doc$/);
    expect(box.isConnected).toBe(true);
    await show(/^Agent$/);
    expect((within(panel()).getByLabelText('Message a new agent for this artifact') as HTMLTextAreaElement).value).toBe('Shorten the');
  });

  it('marks Agent while it waits, whichever part is shown', async () => {
    await openLinked('a-site');
    act(() => void withAgent({ status: 'running' }));
    expect(screen.queryByTestId('agent-needs-you')).toBeNull();
    act(() => void withAgent(waits));
    // An open artifact is not taken away from the person.
    expect(shown(/^Design$/)).toBe(true);
    expect(within(part(/^Agent, .*needs you/)).getByTestId('agent-needs-you')).toBeTruthy();
  });

  it('opens on an agent that waits, on the conversation that waits', async () => {
    const asks = agentSummary({ id: 'ag-art', title: 'Check the links', createdAt: now - 2000, ...waits });
    const newer = agentSummary({ id: 'newer', title: 'Rework the hero', status: 'running', createdAt: now - 1000 });
    useAgents.setState({ byId: { [asks.id]: asks, newer }, order: [asks.id, 'newer'] });
    await openLinked('a-site');
    expect(shown(/^Agent/)).toBe(true);
    expect(within(panel()).getByRole('tab', { selected: true }).textContent).toContain('Check the links');
    expect(within(panel()).getByRole('button', { name: /Allow once/ })).toBeTruthy();
  });

  it('keeps what was chosen for the panel in a wide window', async () => {
    useArtifactFeedback.setState({ panelOpen: false });
    await openLinked('a-doc');
    await show(/^Agent$/);
    expect(useArtifactFeedback.getState().panelOpen).toBe(false);
    resize('wide');
    expect(screen.queryByRole('radiogroup', { name: 'Part of the artifact' })).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Agent' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show the agent panel' })).toBeTruthy();
  });

  it('Enter in the first message makes a new line; Send starts the agent', async () => {
    await openLinked('a-doc');
    await show(/^Agent$/);
    const box = within(panel()).getByLabelText('Message a new agent for this artifact');
    fireEvent.change(box, { target: { value: 'Shorten the intro' } });
    // Not taken: the browser puts the new line in.
    expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(true);
    expect(calls('artifacts.startAgent')).toHaveLength(0);
    startAgent = (i) => agentSummary({ status: 'running', artifactId: i.id as string });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Start the agent' }));
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
  });

  describe('a design (screen-artifacts.md › A design on a phone)', () => {
    const zero = { top: 0, right: 0, bottom: 0, left: 0 };
    const at = { page: 'index.html', tag: 'h2', text: 'Pricing that scales', selector: 'main > h2', rect: { x: 40, y: 600, w: 300, h: 40 }, viewport: { w: 390, h: 700 } };
    const picked = { type: 'oide-picked', ...at };
    const selected = { type: 'oide-selected', ...at, box: { margin: zero, padding: zero, border: zero }, style: { display: 'block', color: 'rgb(0, 0, 0)' }, path: [], nav: { parent: true, child: false, prev: false, next: false }, src: 'index.html:30', textOnly: true };
    const openDesign = async () => {
      const viewer = await openLinked('a-site');
      const frame = await waitFor(() => {
        const f = viewer.querySelector('iframe');
        if (!f?.getAttribute('src')) throw new Error('no frame yet');
        return f;
      });
      const toFrame = vi.spyOn(frame.contentWindow!, 'postMessage');
      const post = (data: unknown) => act(() => void window.dispatchEvent(new MessageEvent('message', { data, source: frame.contentWindow })));
      post({ type: 'oide-picker-ready', page: 'index.html', map: 'on' });
      const tool = (name: string) => within(viewer).getByRole('button', { name });
      await waitFor(() => expect((tool('Select') as HTMLButtonElement).disabled).toBe(false));
      const sent = (type: string) => toFrame.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.type === type);
      return { viewer, post, tool, sent };
    };
    /** The sheet when it is open: closed it stays mounted, `hidden`. */
    const sheet = (name: string) => {
      const el = screen.queryByRole('complementary', { name });
      return el?.classList.contains('hidden') ? null : el;
    };

    it('the size is a select; what has no room is in one menu', async () => {
      const { viewer, tool } = await openDesign();
      expect(within(viewer).queryByRole('radiogroup', { name: 'Size' })).toBeNull();
      const size = within(viewer).getByRole('combobox', { name: 'Size' }) as HTMLSelectElement;
      expect([...size.options].map((o) => o.value)).toEqual(['fit', 'desktop', 'tablet', 'mobile', 'custom']);
      fireEvent.click(tool('More preview tools'));
      const items = within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent);
      expect(items[0]).toMatch(/^Landscape/);
      expect(items).toContain('Check the design');
      expect(items.some((i) => /^Insert /.test(i ?? ''))).toBe(true);
    });

    it('a comment: the form along the lower edge, the element above it, and one tap to the comments to send', async () => {
      const { viewer, post, tool, sent } = await openDesign();
      fireEvent.click(tool('Comment'));
      post(picked);
      const form = await within(viewer).findByRole('dialog', { name: 'Comment on the preview' });
      expect(form.style.left).toBe('');
      expect(form.style.top).toBe('');
      expect(sent('oide-show').at(-1)).toMatchObject({ selector: 'main > h2', cover: expect.any(Number) });
      fireEvent.change(within(form).getByLabelText('What should change here?'), { target: { value: 'Smaller' } });
      fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
      // The page may go back to where it was, and the pin is drawn for a finger.
      expect(sent('oide-show').at(-1)).toEqual({ type: 'oide-show', selector: null });
      await waitFor(() => expect(sent('oide-pins').at(-1)).toEqual({ type: 'oide-pins', pins: [{ n: 1, selector: 'main > h2' }], scale: 1 }));
      fireEvent.click(within(viewer).getByRole('button', { name: '1 comment to send' }));
      await waitFor(() => expect(shown(/^Agent/)).toBe(true));
      expect(within(panel()).getByRole('button', { name: 'Send 1 to agent' })).toBeTruthy();
    });

    it('Design and Layers are sheets, one at a time; an element tapped opens Design, and its text has a button', async () => {
      const { post, tool, sent } = await openDesign();
      fireEvent.click(tool('Select'));
      expect(sheet('Design')).toBeNull();
      post(selected);
      await waitFor(() => expect(sheet('Design')).toBeTruthy());
      fireEvent.click(within(sheet('Design')!).getByRole('button', { name: 'Edit text' }));
      expect(sent('oide-edit-text')).toHaveLength(1);
      fireEvent.click(within(sheet('Design')!).getByRole('button', { name: 'Layers' }));
      await waitFor(() => expect(sheet('Layers')).toBeTruthy());
      expect(sheet('Design')).toBeNull();
      fireEvent.click(within(sheet('Layers')!).getByRole('button', { name: 'Design' }));
      await waitFor(() => expect(sheet('Design')).toBeTruthy());
      expect(sheet('Layers')).toBeNull();
      fireEvent.click(within(sheet('Design')!).getByRole('button', { name: 'Close Design' }));
      expect(sheet('Design')).toBeNull();
      expect(tool('Select').getAttribute('aria-pressed')).toBe('true');
    });

    it("Layers: a row's eye and … are always visible", async () => {
      const { post, tool } = await openDesign();
      fireEvent.click(tool('Layers'));
      post({ type: 'oide-tree', page: 'index.html', nodes: [{ tag: 'h2', name: 'Pricing', kind: 'text', depth: 0, src: 'index.html:30' }], truncated: false });
      const row = await within(sheet('Layers')!).findByRole('treeitem', { name: /^Pricing/ });
      const buttons = within(row.parentElement!).getAllByRole('button').filter((b) => /Pricing/.test(b.getAttribute('aria-label') ?? ''));
      expect(buttons.length).toBeGreaterThanOrEqual(2);
      for (const b of buttons) {
        const faded = b.closest('.opacity-0');
        if (faded) expect(faded.className).toContain('touch:opacity-100');
      }
      expect((row as HTMLElement).draggable).toBe(false);
    });
  });
});
