// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, ArtifactMeta, defaultBoard, Project, researchDesignBrief, researchDocBrief, researchPlanGoal, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { useProjects } from '../../../stores/projects';
import { useRouter } from '../../../stores/router';
import { useSettings } from '../../../stores/settings';
import { useUi } from '../../../stores/ui';
import { useArtifactDrafts } from '../draftStore';
import type { PlanBuildEdits } from '../PlanBuild';
import { RESEARCH_SAVE_FIRST, RESEARCH_STILL_EMPTY, RESEARCH_STILL_WRITING, ResearchHandoffSection, useResearchHandoff } from './handoff';

const now = Date.UTC(2026, 11, 21);
const art = (id: string, title: string, kind: ArtifactMeta['kind'], extra: Record<string, unknown> = {}) =>
  ArtifactMeta.parse({ id, slug: id, title, kind, projectId: 'oide', location: 'repo', version: 3, entry: kind === 'board' ? 'board.json' : 'doc.md', createdAt: now, updatedAt: now, ...extra });

const record = art('rec', 'Research: SSO options', 'doc', { research: { question: 'Which SSO?', from: 'b-old' } });
const plainDoc = art('doc', 'Notes', 'doc');
const boards = [art('b-new', 'Sprint', 'board', { updatedAt: now + 10 }), art('b-old', 'Backlog', 'board', { updatedAt: now })];

const summary = (id: string, extra: Record<string, unknown> = {}) =>
  AgentSummary.parse({ id, projectId: 'oide', title: id, status: 'running', mode: 'auto', model: 'opus', workIn: 'artifact-folder', createdAt: now, updatedAt: now, ...extra });

let list: ArtifactMeta[];
let invoke: ReturnType<typeof vi.fn>;
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);

beforeEach(() => {
  list = [...boards];
  invoke = vi.fn(async (cmd: string, input: { id?: string; kind?: string; title?: string }) => {
    switch (cmd) {
      case 'artifacts.list':
        return list;
      case 'artifacts.get': {
        const meta = [...list, record].find((a) => a.id === input.id)!;
        return { meta, content: meta.kind === 'board' ? JSON.stringify(defaultBoard()) : '# x', versions: [] };
      }
      case 'artifacts.planBoard':
        return summary('plan', { artifactId: input.id, boardPlan: true });
      case 'artifacts.create': {
        const made = art(input.kind === 'board' ? 'b-made' : 'made', input.title!, input.kind as ArtifactMeta['kind'], { version: 0 });
        if (input.kind === 'board') list.push(made);
        return made;
      }
      case 'artifacts.folders':
        return { folders: [{ id: 'f1', name: 'Research', createdAt: now }], placement: { rec: 'f1' } };
      case 'artifacts.place':
        return { ok: true };
      case 'artifacts.startAgent':
        return summary('made-agent', { artifactId: input.id });
      case 'settings.forProject':
        return null;
      default:
        return [];
    }
  });
  installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
  useProjects.setState({ list: [Project.parse({ id: 'oide', name: 'oide', path: '/code/oide', trusted: true, createdAt: now })], loaded: true });
  useAgents.setState({ byId: {}, order: [], loaded: true });
  useRouter.setState({ route: { screen: 'artifacts', params: {} }, back: [], forward: [] });
  useSettings.setState({ settings: null });
  useUi.setState({ toasts: [] });
  useArtifactDrafts.getState().reset();
});
afterEach(cleanup);

function Harness({ meta, edits }: { meta: ArtifactMeta; edits?: PlanBuildEdits }) {
  const handoff = useResearchHandoff(meta, edits);
  return <ResearchHandoffSection handoff={handoff} />;
}

const button = (name: string | RegExp) => screen.findByRole('button', { name });

describe('Research hand-over: Plan cards…', () => {
  it('opens the plan dialog with the record chip, the research goal and the board it was started on; Start sends source research', async () => {
    render(<Harness meta={record} />);
    const plan = (await button('Plan cards…')) as HTMLButtonElement;
    await waitFor(() => expect(plan.disabled).toBe(false));
    fireEvent.click(plan);
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    expect((within(dialog).getByLabelText('Board') as HTMLSelectElement).value).toBe('b-old');
    expect((within(dialog).getByLabelText('Goal') as HTMLTextAreaElement).value).toBe(researchPlanGoal({ title: record.title }));
    expect(within(dialog).getByText(record.title)).toBeTruthy();
    const start = within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement;
    await waitFor(() => expect(start.disabled).toBe(false));
    fireEvent.click(start);
    await waitFor(() => expect(calls('artifacts.planBoard')).toHaveLength(1));
    expect(calls('artifacts.planBoard')[0]).toEqual({
      id: 'b-old',
      goal: researchPlanGoal({ title: record.title }),
      context: [{ kind: 'artifact', id: 'rec', title: record.title }],
      source: 'research',
    });
    // The board opens with its Agent panel on the planning agent.
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'b-old', open: true } }));
  });

  it('opens on the most recently changed board when the research was started elsewhere', async () => {
    render(<Harness meta={{ ...record, research: { question: 'Which SSO?' } }} />);
    const plan = (await button('Plan cards…')) as HTMLButtonElement;
    await waitFor(() => expect(plan.disabled).toBe(false));
    fireEvent.click(plan);
    const dialog = await screen.findByRole('dialog', { name: 'Plan with an agent' });
    expect((within(dialog).getByLabelText('Board') as HTMLSelectElement).value).toBe('b-new');
  });

  it('says why without a board, and New board creates one and opens the plan on it', async () => {
    list = [];
    render(<Harness meta={record} />);
    expect(await screen.findByText('oide has no kanban board to plan on. Create one with New board.')).toBeTruthy();
    expect(((await button('Plan cards…')) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await button('New board'));
    await waitFor(() => expect(calls('artifacts.create')).toEqual([{ title: 'Backlog', kind: 'board', projectId: 'oide', location: 'repo' }]));
    expect(await screen.findByRole('dialog', { name: 'Plan with an agent' })).toBeTruthy();
  });

  it('is off without a project, with the reason as its title', async () => {
    const { projectId: _, ...rest } = record;
    render(<Harness meta={{ ...rest, location: 'app-data' }} />);
    const plan = (await button('Plan cards…')) as HTMLButtonElement;
    expect(plan.disabled).toBe(true);
    expect(plan.title).toMatch(/belongs to no project/);
    expect(screen.getByText(plan.title)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New board' })).toBeNull();
  });
});

describe('Research hand-over: Create design… and Write doc…', () => {
  it('Create design… creates the design from research in the record folder, then starts its agent with the record and the brief', async () => {
    render(<Harness meta={record} />);
    fireEvent.click(await button('Create design…'));
    const dialog = await screen.findByRole('dialog', { name: 'Create a design from the research' });
    expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('Research: SSO options design');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create design' }));
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(calls('artifacts.create')).toEqual([{ title: 'Research: SSO options design', kind: 'design', projectId: 'oide', location: 'repo', from: 'research' }]);
    expect(calls('artifacts.place')).toEqual([{ ids: ['made'], folderId: 'f1' }]);
    expect(calls('artifacts.startAgent')[0]).toEqual({
      id: 'made',
      projectId: 'oide',
      text: researchDesignBrief({ id: 'rec', title: record.title }),
      context: [{ kind: 'artifact', id: 'rec', title: record.title }],
    });
    const order = (cmd: string) => invoke.mock.invocationCallOrder[invoke.mock.calls.findIndex((c) => c[0] === cmd)]!;
    expect(order('artifacts.create')).toBeLessThan(order('artifacts.startAgent'));
    await waitFor(() => expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'made', open: true } }));
  });

  it('Write doc… sends the brief of the chosen type, in Personal when picked', async () => {
    render(<Harness meta={record} />);
    fireEvent.click(await button('Write doc…'));
    const dialog = await screen.findByRole('dialog', { name: 'Write a doc from the research' });
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'adr' } });
    expect((within(dialog).getByLabelText('Title') as HTMLInputElement).value).toBe('Research: SSO options ADR draft');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Personal/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Write doc' }));
    await waitFor(() => expect(calls('artifacts.startAgent')).toHaveLength(1));
    expect(calls('artifacts.create')[0]).toEqual({ title: 'Research: SSO options ADR draft', kind: 'doc', projectId: 'oide', location: 'app-data', from: 'research' });
    expect(calls('artifacts.startAgent')[0]).toMatchObject({ text: researchDocBrief({ id: 'rec', title: record.title, docType: 'adr' }), context: [{ kind: 'artifact', id: 'rec' }] });
  });

  it('says in one line that the record is still empty, or that the research agent is still writing, without blocking', async () => {
    const { unmount } = render(<Harness meta={{ ...record, version: 1 }} />);
    fireEvent.click(await button('Create design…'));
    expect(await screen.findByText(RESEARCH_STILL_EMPTY)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create design' }) as HTMLButtonElement).disabled).toBe(false);
    unmount();
    useAgents.setState({ byId: { r: summary('r', { artifactId: 'rec', purpose: 'research' }) }, order: ['r'] });
    render(<Harness meta={record} />);
    fireEvent.click(await button('Write doc…'));
    expect(await screen.findByText(RESEARCH_STILL_WRITING)).toBeTruthy();
  });
});

describe('Research hand-over: save first', () => {
  it('with unsaved edits each action is Save and …, saves, then opens; a failed save opens nothing', async () => {
    let unsaved = true;
    const save = vi.fn(async () => {
      unsaved = false;
    });
    const { result } = renderHook(() => useResearchHandoff(record, { unsaved, canSave: true, save }));
    await waitFor(() => expect(result.current.plan.blocked).toBeUndefined());
    expect(result.current.plan.label).toBe('Save and plan cards…');
    expect(result.current.design.label).toBe('Save and create design…');
    expect(result.current.doc.label).toBe('Save and write doc…');
    expect(result.current.design.hint).toContain(RESEARCH_SAVE_FIRST);
    act(() => result.current.design.open());
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.dialog).not.toBeNull());

    const failed = renderHook(() => useResearchHandoff(record, { unsaved: true, canSave: true, save: async () => undefined }));
    await waitFor(() => expect(failed.result.current.plan.blocked).toBeUndefined());
    act(() => failed.result.current.plan.open());
    await act(async () => {
      await Promise.resolve();
    });
    expect(failed.result.current.dialog).toBeNull();
    act(() => failed.result.current.doc.open());
    await act(async () => {
      await Promise.resolve();
    });
    expect(failed.result.current.dialog).toBeNull();
  });

  it('is off with a newer version to settle, and in the details pane with a kept draft', async () => {
    const conflict = renderHook(() => useResearchHandoff(record, { unsaved: true, canSave: false, save: vi.fn() }));
    await waitFor(() => expect(conflict.result.current.plan.loading).toBe(false));
    for (const a of [conflict.result.current.plan, conflict.result.current.design, conflict.result.current.doc]) expect(a.blocked).toMatch(/Settle the newer version first/);

    useArtifactDrafts.getState().set('rec', { baseVersion: 3, baseContent: '# x', baseline: '# x', entry: 'doc.md', draft: '# y' });
    render(<Harness meta={record} />);
    const design = (await button('Create design…')) as HTMLButtonElement;
    expect(design.disabled).toBe(true);
    expect(design.title).toBe(`${RESEARCH_SAVE_FIRST} Open it to save or discard your edits.`);
  });
});

describe('Research hand-over: research records only', () => {
  it('shows nothing on a plain doc or a design', async () => {
    render(<Harness meta={plainDoc} />);
    render(<Harness meta={art('d', 'Main window', 'design')} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('button', { name: /Plan cards|Create design|Write doc/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Hand the research over' })).toBeNull();
    expect(calls('artifacts.list')).toEqual([]);
  });
});
