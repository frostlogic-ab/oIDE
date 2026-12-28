// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentSummary,
  ArtifactMeta,
  BOARD_PLAN_LIMITS,
  type ContextChip,
  defaultBoard,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  MODEL_FAMILIES,
  type OideBridge,
} from '@oide/protocol';
import { TOUCH_QUERY } from '@oide/ui';
import { installFallbackBridge } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { useSettings } from '../../../stores/settings';
import { defaultModelFor, familyOf } from '../../Spawn/spawnModel';
import { defaultLeadSlot } from '../AgentPanel';
import { PlanDialog } from './PlanDialog';

const now = Date.UTC(2026, 11, 7);
const meta = ArtifactMeta.parse({ id: 'art-b', slug: 'backlog', title: 'Backlog', kind: 'board', projectId: 'p1', location: 'repo', version: 1, entry: 'board.json', createdAt: now, updatedAt: now });

function renderOn(platform: string) {
  installFallbackBridge({ invoke: async () => [], on: () => () => {}, platform } as unknown as OideBridge);
  render(<PlanDialog meta={meta} board={defaultBoard()} onClose={() => {}} onStarted={() => {}} />);
}

beforeEach(() => useAgents.setState({ byId: {}, order: [] }));
afterEach(cleanup);

describe('PlanDialog Goal hint', () => {
  it('names ⌘ Enter on macOS', () => {
    renderOn('darwin');
    expect(screen.getByText('What you want, in a few sentences. Paste a screenshot to show it. ⌘ Enter starts.')).toBeTruthy();
  });

  it.each(['win32', 'linux'])('names Ctrl+Enter on %s', (platform) => {
    renderOn(platform);
    expect(screen.getByText('What you want, in a few sentences. Paste a screenshot to show it. Ctrl+Enter starts.')).toBeTruthy();
  });
});

describe('PlanDialog by touch', () => {
  it('names no keys and leaves the goal without the focus, which would open the keyboard', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === TOUCH_QUERY, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      renderOn('linux');
      expect(screen.getByText('What you want, in a few sentences.')).toBeTruthy();
      const dialog = screen.getByRole('dialog', { name: 'Plan with an agent' });
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
      expect(document.activeElement).not.toBe(screen.getByLabelText('Goal'));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('PlanDialog next to live conversations', () => {
  const conversation = (id: string, title: string, status: AgentSummary['status'], createdAt: number) =>
    AgentSummary.parse({
      id,
      projectId: 'p1',
      title,
      status,
      mode: 'default',
      model: 'sonnet',
      workIn: 'artifact-folder',
      artifactId: 'art-b',
      createdAt,
      updatedAt: now,
    });
  const live = (...list: AgentSummary[]) =>
    useAgents.setState({
      byId: Object.fromEntries(list.map((a) => [a.id, a])),
      order: list.map((a) => a.id),
    });
  const planned = AgentSummary.parse({
    id: 'plan',
    projectId: 'p1',
    title: 'Plan: Add SSO',
    status: 'running',
    mode: 'auto',
    model: 'opus',
    workIn: 'artifact-folder',
    artifactId: 'art-b',
    boardPlan: true,
    createdAt: now,
    updatedAt: now,
  });

  function open() {
    const invoke = vi.fn(async () => planned);
    const onStarted = vi.fn();
    installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
    render(<PlanDialog meta={meta} board={defaultBoard()} onClose={() => {}} onStarted={onStarted} />);
    const dialog = screen.getByRole('dialog', { name: 'Plan with an agent' });
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Add SSO' } });
    return { dialog, invoke, onStarted };
  }

  it('says nothing about other conversations when there are none, and an ended one does not count', () => {
    live(
      AgentSummary.parse({
        ...conversation('old', 'Ended chat', 'done', 1),
        archived: { at: now, reason: 'archived-by-user', worktreeRemoved: false },
      }),
    );
    const { dialog } = open();
    expect(dialog.textContent).not.toMatch(/keeps? going|live conversations/);
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Start planning' })).toBeTruthy();
  });

  it('says a working conversation keeps going (no Stop and plan) and starts alongside it', async () => {
    const chat = conversation('chat', 'Add a Shipped column', 'running', now - 1000);
    live(chat);
    const { dialog, invoke, onStarted } = open();
    const note = within(dialog).getByRole('status');
    expect(note.textContent).toBe(
      'Add a Shipped column keeps going. Switch between conversations at the top of the Agent panel.',
    );
    expect(note.querySelector('strong')?.textContent).toBe('Add a Shipped column');
    expect(note.className).toContain('text-ink-2');
    expect(within(dialog).queryByRole('button', { name: 'Stop and plan' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(planned, [chat]));
    expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', {
      id: 'art-b',
      goal: 'Add SSO',
      context: [],
      source: 'header',
    });
  });

  it('names two conversations that keep going, oldest first', () => {
    live(
      conversation('b', 'Sort the cards', 'ready-for-review', now - 500),
      conversation('a', 'Add a Shipped column', 'running', now - 1000),
    );
    const { dialog } = open();
    expect(dialog.textContent).toContain('Add a Shipped column and Sort the cards keep going.');
  });

  it(`at ${MAX_LIVE_ARTIFACT_CONVERSATIONS} live conversations says which one to end first, before Start (which is off)`, () => {
    live(
      conversation('a', 'Oldest, working', 'running', 1),
      conversation('b', 'Idle one', 'ready-for-review', 2),
      conversation('c', 'Newest', 'running', 3),
    );
    const { dialog, invoke } = open();
    expect(within(dialog).getByRole('alert').textContent).toMatch(
      /already has 3 live conversations, the most at once\. End one first \("Idle one", for example\): the × on its tab at the top of the Agent panel\./,
    );
    const start = within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    expect(invoke).not.toHaveBeenCalledWith('artifacts.planBoard', expect.anything());
  });

  it("shows main's busy message when another conversation started in the meantime", async () => {
    live(conversation('a', 'Chat', 'running', 1));
    const { dialog, invoke, onStarted } = open();
    invoke.mockRejectedValueOnce(
      new Error('[busy] This artifact already has 3 live conversations, the most at once.'),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    expect(await within(dialog).findByText(/already has 3 live conversations/)).toBeTruthy();
    expect(onStarted).not.toHaveBeenCalled();
  });
});

describe('PlanDialog Context: several artifacts at once', () => {
  const art = (id: string, title: string, kind: ArtifactMeta['kind'], version = 1) =>
    ArtifactMeta.parse({ id, slug: id, title, kind, projectId: 'p1', location: 'repo', version, entry: kind === 'design' ? 'index.html' : 'doc.md', createdAt: now, updatedAt: now });
  const list = [meta, art('d-main', 'Main window', 'design', 2), art('d-site', 'Pricing page', 'design', 2), art('a-rfc', 'Manifest RFC', 'doc')];
  const planned = AgentSummary.parse({
    id: 'plan',
    projectId: 'p1',
    title: 'Plan: Add SSO',
    status: 'running',
    mode: 'auto',
    model: 'opus',
    workIn: 'artifact-folder',
    artifactId: 'art-b',
    boardPlan: true,
    createdAt: now,
    updatedAt: now,
  });

  function open(initialContext: ContextChip[] = []) {
    const invoke = vi.fn(async (command: string, args?: { id?: string }) => {
      if (command === 'artifacts.list') return list;
      if (command === 'artifacts.get') {
        const m = list.find((a) => a.id === args?.id)!;
        return { meta: m, content: '', uses: [], versions: [1, 2].map((version) => ({ version, ts: now - (3 - version) * 1000, author: 'you' })) };
      }
      if (command === 'artifacts.designPlanned') return null;
      if (command === 'artifacts.planBoard') return planned;
      return [];
    });
    installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
    render(<PlanDialog meta={meta} board={defaultBoard()} initialContext={initialContext} onClose={() => {}} onStarted={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Plan with an agent' });
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Add SSO' } });
    return { dialog, invoke };
  }

  it('checks two artifacts, Add 2 makes two chips, each design gets its Changes since, and Start sends both', async () => {
    const { dialog, invoke } = open([{ kind: 'artifact', id: 'a-rfc', title: 'Manifest RFC' }]);
    fireEvent.click(within(dialog).getByRole('button', { name: '+ Artifact or file' }));
    const panel = within(dialog).getByRole('group', { name: 'Add context' });
    const options = await within(panel).findAllByRole('option');
    // Neither the board being planned nor an artifact already in the Context row is offered.
    expect(options.map((o) => o.textContent)).toEqual(['Main windowdesign', 'Pricing pagedesign']);
    fireEvent.click(options[0]!);
    fireEvent.click(options[1]!);
    fireEvent.click(within(panel).getByRole('button', { name: 'Add 2' }));

    const row = within(dialog).getByRole('group', { name: 'Context for the agent' });
    expect(within(row).getByRole('button', { name: 'Remove Main window' })).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Remove Pricing page' })).toBeTruthy();
    expect(await within(dialog).findByLabelText('Changes since in Main window')).toBeTruthy();
    expect(within(dialog).getByLabelText('Changes since in Pricing page')).toBeTruthy();

    const start = within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement;
    await waitFor(() => expect(start.disabled).toBe(false));
    fireEvent.click(start);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'artifacts.planBoard',
        expect.objectContaining({
          context: [
            { kind: 'artifact', id: 'a-rfc', title: 'Manifest RFC' },
            { kind: 'artifact', id: 'd-main', title: 'Main window' },
            { kind: 'artifact', id: 'd-site', title: 'Pricing page' },
          ],
        }),
      ),
    );
  });

  it(`with ${BOARD_PLAN_LIMITS.context} chips the add trigger is disabled, says why, and Start sends every chip`, async () => {
    const files: ContextChip[] = Array.from({ length: BOARD_PLAN_LIMITS.context }, (_, i) => ({ kind: 'file', path: `src/f${i}.ts` }));
    const { dialog, invoke } = open(files);
    const trigger = within(dialog).getByRole('button', { name: '+ Artifact or file' });
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect(within(dialog).getByText(`Up to ${BOARD_PLAN_LIMITS.context} items of context`)).toBeTruthy();
    fireEvent.click(trigger);
    expect(within(dialog).queryByRole('group', { name: 'Add context' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.objectContaining({ context: files })));
  });
});

describe('PlanDialog Model', () => {
  const planned = AgentSummary.parse({
    id: 'plan',
    projectId: 'p1',
    title: 'Plan: Add SSO',
    status: 'running',
    mode: 'auto',
    model: 'haiku',
    workIn: 'artifact-folder',
    artifactId: 'art-b',
    boardPlan: true,
    createdAt: now,
    updatedAt: now,
  });

  function open() {
    useSettings.setState({ settings: null });
    const invoke = vi.fn(async (command: string) => (command === 'artifacts.planBoard' ? planned : command === 'settings.forProject' ? null : []));
    installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
    render(<PlanDialog meta={meta} board={defaultBoard()} onClose={() => {}} onStarted={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Plan with an agent' });
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Add SSO' } });
    const row = within(dialog).getByRole('group', { name: 'Planning model' });
    return { dialog, row, invoke };
  }
  const planCall = (invoke: ReturnType<typeof vi.fn>) => invoke.mock.calls.find((c) => c[0] === 'artifacts.planBoard')?.[1] as Record<string, unknown> | undefined;

  it("preselects the project's lead model and effort, offers only Claude Code models, and leaves the call unchanged at the default", async () => {
    const { dialog, row, invoke } = open();
    const def = defaultLeadSlot(null);
    const model = within(row).getByLabelText('Model') as HTMLSelectElement;
    expect(model.value).toBe(familyOf(def.model));
    expect([...model.options].map((o) => o.value)).toEqual([...MODEL_FAMILIES]);
    expect((within(row).getByLabelText('Effort') as HTMLSelectElement).value).toBe(def.effort ?? '');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(planCall(invoke)).toBeTruthy());
    expect(planCall(invoke)).not.toHaveProperty('model');
  });

  it('sends a picked model and effort as `model`', async () => {
    const { dialog, row, invoke } = open();
    fireEvent.change(within(row).getByLabelText('Model'), { target: { value: 'haiku' } });
    fireEvent.change(within(row).getByLabelText('Effort'), { target: { value: 'low' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(planCall(invoke)).toBeTruthy());
    expect(planCall(invoke)).toMatchObject({ id: 'art-b', goal: 'Add SSO', model: { model: defaultModelFor('haiku'), effort: 'low' } });
  });

  it('picking the default back sends no `model`', async () => {
    const { dialog, row, invoke } = open();
    const def = defaultLeadSlot(null);
    const select = within(row).getByLabelText('Model');
    fireEvent.change(select, { target: { value: 'haiku' } });
    fireEvent.change(select, { target: { value: familyOf(def.model) } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(planCall(invoke)).toBeTruthy());
    expect(planCall(invoke)).not.toHaveProperty('model');
  });
});
