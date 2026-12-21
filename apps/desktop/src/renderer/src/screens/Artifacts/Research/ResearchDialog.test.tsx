// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, ArtifactMeta, Project, RESEARCH_LIMITS, type OideBridge, type PermissionMode } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useUi } from '../../../stores/ui';
import { defaultModelFor, familyOf } from '../../Spawn/spawnModel';
import { defaultLeadSlot } from '../AgentPanel';
import { useArtifactFeedback } from '../feedbackStore';
import { ResearchDialog, type ResearchDialogProps } from './ResearchDialog';

const now = Date.UTC(2026, 11, 21);
const project = (id: string, name: string) => Project.parse({ id, name, path: `/code/${id}`, trusted: true, createdAt: now });
const art = (id: string, title: string, kind: ArtifactMeta['kind'] = 'doc') =>
  ArtifactMeta.parse({ id, slug: id, title, kind, projectId: 'p1', location: 'app-data', version: 1, entry: kind === 'board' ? 'board.json' : 'doc.md', createdAt: now, updatedAt: now });
const board = art('b-1', 'Backlog', 'board');
const rfc = art('a-rfc', 'Manifest RFC');
const record = ArtifactMeta.parse({ ...art('r-1', 'Research: Should we add SSO?'), research: { question: 'Should we add SSO?' } });
const agent = AgentSummary.parse({
  id: 'ag-r',
  projectId: 'p1',
  title: 'Research: Should we add SSO?',
  status: 'running',
  mode: 'auto',
  model: 'opus',
  workIn: 'artifact-folder',
  artifactId: 'r-1',
  purpose: 'research',
  createdAt: now,
  updatedAt: now,
});

type Call = Record<string, unknown>;

function open(props: Partial<ResearchDialogProps> = {}, opts: { mode?: PermissionMode; refuse?: string } = {}) {
  const invoke = vi.fn(async (command: string, _input?: unknown) => {
    if (command === 'artifacts.list') return [board, rfc];
    if (command === 'settings.forProject') return { defaultMode: opts.mode ?? 'auto', presetId: 'preset-none', techniques: [] };
    if (command === 'artifacts.startResearch') {
      if (opts.refuse) throw new Error(`[invalid_input] ${opts.refuse}`);
      return { meta: record, agent };
    }
    return [];
  });
  installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
  const onClose = vi.fn();
  render(<ResearchDialog source="artifacts" projectId="p1" onClose={onClose} {...props} />);
  const dialog = screen.getByRole('dialog', { name: 'Research with an agent' });
  const call = () => invoke.mock.calls.find((c) => c[0] === 'artifacts.startResearch')?.[1] as Call | undefined;
  return { dialog, invoke, onClose, call };
}

const question = (dialog: HTMLElement) => within(dialog).getByLabelText('Question') as HTMLTextAreaElement;
const startButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Start research' }) as HTMLButtonElement;

/** Adds a file or a link through the Context row's add panel. */
function addTyped(dialog: HTMLElement, kind: 'File' | 'URL', value: string) {
  fireEvent.click(within(dialog).getByRole('button', { name: '+ Artifact, file or URL' }));
  const panel = within(dialog).getByRole('group', { name: 'Add context' });
  fireEvent.click(within(panel).getByRole('radio', { name: kind }));
  fireEvent.change(within(panel).getByLabelText(kind === 'File' ? 'File path in the project' : 'URL'), { target: { value } });
  fireEvent.click(within(panel).getByRole('button', { name: 'Add' }));
}

beforeEach(() => {
  useAgents.setState({ byId: {}, order: [] });
  useProjects.setState({ list: [project('p1', 'oide'), project('p2', 'billing-api')], loaded: true });
  useSettings.setState({ settings: null });
  useArtifactFeedback.setState({ conversation: {}, panelOpen: false });
  useUi.setState({ toasts: [] });
  useRouter.getState().replace('wall', {});
});
afterEach(cleanup);

describe('ResearchDialog', () => {
  it('names its fields, says what the agent reaches, and names the keys that start it', async () => {
    const { dialog } = open();
    expect(screen.getByText('Say what you want to find out and what you already know. The agent asks when something important is missing. Ctrl+Enter starts.')).toBeTruthy();
    expect(within(dialog).getByRole('group', { name: 'Depth' })).toBeTruthy();
    expect((within(dialog).getByRole('radio', { name: /Thorough/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).getByText('Several threads in parallel, key claims checked against their sources')).toBeTruthy();
    expect(within(dialog).getByText('One or two threads, no checking pass')).toBeTruthy();
    expect(within(dialog).getByRole('group', { name: 'Keep it in' })).toBeTruthy();
    expect(within(dialog).queryByLabelText('Project')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Add image' })).toBeTruthy();
    expect(question(dialog).maxLength).toBe(RESEARCH_LIMITS.question);
    expect(within(dialog).getByTestId('research-reach').textContent).toBe(
      'It reads oide read-only, searches and reads the web, and works with subagents. It writes a research record, not cards: when it is ready, ask it what cards to create, or for a design or a doc.',
    );
    await waitFor(() => expect(document.activeElement).toBe(question(dialog)));
  });

  it.each([
    ['default', 'Manual'],
    ['plan', 'Plan'],
  ] as const)('in the %s mode it adds that it asks before each search and page', async (mode, label) => {
    const { dialog } = open({}, { mode });
    await waitFor(() => expect(within(dialog).getByTestId('research-reach').textContent).toContain(`In ${label} it asks before each search and page.`));
  });

  it('Start is off with an empty question, and without a project until one is chosen', async () => {
    const { dialog } = open({ projectId: undefined });
    expect(startButton(dialog).disabled).toBe(true);
    fireEvent.change(question(dialog), { target: { value: 'Should we add SSO?' } });
    expect(startButton(dialog).disabled).toBe(true);
    // No project: no context row either (files and artifacts belong to a project), and Keep it in is Personal.
    expect(within(dialog).queryByRole('group', { name: 'Context for the agent' })).toBeNull();
    expect((within(dialog).getByRole('radio', { name: /In the project's repo/ }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Project'), { target: { value: 'p2' } });
    expect(startButton(dialog).disabled).toBe(false);
    fireEvent.change(question(dialog), { target: { value: '   ' } });
    expect(startButton(dialog).disabled).toBe(true);
  });

  it('Start sends the question, the chips, the images, the depth, the place, folderId, from and source; no model at the default', async () => {
    const { dialog, call } = open({ source: 'board_header', folderId: 'fold-1', from: { id: board.id, title: board.title } });
    fireEvent.change(question(dialog), { target: { value: '  Should we add SSO?  ' } });
    // An artifact (the board it was started on is not offered), a file and a link.
    fireEvent.click(within(dialog).getByRole('button', { name: '+ Artifact, file or URL' }));
    const panel = within(dialog).getByRole('group', { name: 'Add context' });
    const options = await within(panel).findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Manifest RFCdoc']);
    fireEvent.click(options[0]!);
    fireEvent.click(within(panel).getByRole('button', { name: 'Add 1' }));
    addTyped(dialog, 'File', 'src/auth.ts');
    addTyped(dialog, 'URL', 'https://example.com/sso');
    // An image pasted into the question.
    const file = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], 'login.png', { type: 'image/png' });
    fireEvent.paste(question(dialog), { clipboardData: { files: [file] } });
    await waitFor(() => expect(within(dialog).getAllByRole('button', { name: 'Remove login.png' }).length).toBeGreaterThan(0));
    fireEvent.click(within(dialog).getByRole('radio', { name: /Quick/ }));
    fireEvent.click(within(dialog).getByRole('radio', { name: /In the project's repo/ }));
    expect(within(dialog).getByText(/Started on/).textContent).toContain('Backlog');

    fireEvent.click(startButton(dialog));
    await waitFor(() => expect(call()).toBeTruthy());
    expect(call()).toMatchObject({
      projectId: 'p1',
      question: 'Should we add SSO?',
      location: 'repo',
      depth: 'quick',
      source: 'board_header',
      folderId: 'fold-1',
      from: 'b-1',
      context: [
        { kind: 'artifact', id: 'a-rfc', title: 'Manifest RFC' },
        { kind: 'file', path: 'src/auth.ts' },
        { kind: 'url', url: 'https://example.com/sso' },
      ],
      attachments: [expect.objectContaining({ kind: 'image', name: 'login.png' })],
    });
    expect(call()).not.toHaveProperty('model');
  });

  it(`holds at most ${RESEARCH_LIMITS.context} items of context, then turns the trigger off and says why`, () => {
    const { dialog } = open();
    for (let i = 0; i < RESEARCH_LIMITS.context; i++) addTyped(dialog, 'File', `src/f${i}.ts`);
    const trigger = within(dialog).getByRole('button', { name: '+ Artifact, file or URL' });
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect(within(dialog).getByText(`Up to ${RESEARCH_LIMITS.context} items of context`)).toBeTruthy();
    fireEvent.click(trigger);
    expect(within(dialog).queryByRole('group', { name: 'Add context' })).toBeNull();
  });

  it("preselects the project's lead slot with Claude Code models only, and sends `model` only for another pick", async () => {
    const { dialog, call } = open();
    const row = within(dialog).getByRole('group', { name: 'Research model' });
    const def = defaultLeadSlot(null);
    expect((within(row).getByLabelText('Model') as HTMLSelectElement).value).toBe(familyOf(def.model));
    fireEvent.change(within(row).getByLabelText('Model'), { target: { value: 'haiku' } });
    fireEvent.change(within(row).getByLabelText('Effort'), { target: { value: 'low' } });
    fireEvent.change(question(dialog), { target: { value: 'Should we add SSO?' } });
    fireEvent.click(startButton(dialog));
    await waitFor(() => expect(call()).toBeTruthy());
    expect(call()).toMatchObject({ model: { model: defaultModelFor('haiku'), effort: 'low' } });
  });

  it('Ctrl+Enter in the question starts', async () => {
    const { dialog, call } = open();
    fireEvent.change(question(dialog), { target: { value: 'Should we add SSO?' } });
    fireEvent.keyDown(question(dialog), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(call()).toMatchObject({ question: 'Should we add SSO?', source: 'artifacts' }));
  });

  it("a refusal shows main's message and keeps the question, the context and the images", async () => {
    const { dialog, onClose } = open({}, { refuse: 'src/../x is outside the project.' });
    fireEvent.change(question(dialog), { target: { value: 'Should we add SSO?' } });
    addTyped(dialog, 'File', 'src/auth.ts');
    const file = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], 'login.png', { type: 'image/png' });
    fireEvent.paste(question(dialog), { clipboardData: { files: [file] } });
    await waitFor(() => expect(within(dialog).getAllByRole('button', { name: 'Remove login.png' }).length).toBeGreaterThan(0));
    fireEvent.click(startButton(dialog));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('src/../x is outside the project.');
    expect(onClose).not.toHaveBeenCalled();
    expect(question(dialog).value).toBe('Should we add SSO?');
    expect(within(dialog).getByRole('button', { name: 'Remove src/auth.ts' })).toBeTruthy();
    expect(within(dialog).getAllByRole('button', { name: 'Remove login.png' }).length).toBeGreaterThan(0);
    expect(startButton(dialog).disabled).toBe(false);
  });

  it('success opens the record with its Agent panel on the research conversation and says so', async () => {
    const { dialog, onClose } = open();
    fireEvent.change(question(dialog), { target: { value: 'Should we add SSO?' } });
    fireEvent.click(startButton(dialog));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await waitFor(() => expect(useRouter.getState().route).toMatchObject({ screen: 'artifacts', params: { artifactId: 'r-1', open: true } }));
    expect(useArtifactFeedback.getState().conversation['r-1']).toBe('ag-r');
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
    expect(useAgents.getState().byId['ag-r']).toBeTruthy();
    expect(useUi.getState().toasts.map((t) => t.message).join(' ')).toContain('Research: Should we add SSO? is open.');
  });
});
