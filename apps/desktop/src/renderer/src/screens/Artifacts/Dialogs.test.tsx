// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentSummary, ArtifactMeta, Project, type MessageAttachment, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { DeleteDialog, DeleteFolderDialog, MoveArtifactDialog, MoveToFolderDialog, NewArtifactDialog, RenameDialog } from './Dialogs';

// Sketch (Start from): Excalidraw replaced with a stub whose "Draw a rectangle" adds an element (as in
// components/SketchDialog.test.tsx).
vi.mock('./excalidraw-env', () => ({}));
vi.mock('@excalidraw/excalidraw/index.css', () => ({}));
vi.mock('@excalidraw/excalidraw', async () => {
  const React = await import('react');
  interface El {
    id: string;
    type: string;
    version: number;
    isDeleted: boolean;
  }
  const appState = { selectedElementIds: {}, activeTool: { type: 'selection' } };
  function Excalidraw(p: { initialData: { elements?: El[] }; onChange: (els: El[], a: unknown, f: unknown) => void; excalidrawAPI: (api: unknown) => void }) {
    const ref = React.useRef<El[]>(p.initialData.elements ?? []);
    React.useEffect(() => {
      p.excalidrawAPI({ getSceneElements: () => ref.current, getFiles: () => ({}), getAppState: () => appState });
      p.onChange(ref.current, appState, {});
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const draw = () => {
      ref.current = [...ref.current, { id: `el-${ref.current.length + 1}`, type: 'rectangle', version: 1, isDeleted: false }];
      p.onChange(ref.current, appState, {});
    };
    return (
      <div className="excalidraw" tabIndex={0}>
        <button type="button" onClick={draw}>
          Draw a rectangle
        </button>
      </div>
    );
  }
  return {
    Excalidraw,
    MainMenu: Object.assign(() => null, { DefaultItems: { ClearCanvas: () => null, Help: () => null } }),
    exportToBlob: async ({ getDimensions }: { getDimensions: (w: number, h: number) => unknown }) => {
      getDimensions(400, 300);
      return new Blob(['png'], { type: 'image/png' });
    },
    hashElementsVersion: (els: El[]) => els.map((e) => `${e.id}:${e.version}`).join('|'),
    restoreElements: (els: El[]) => els,
  };
});

const web = vi.hoisted(() => ({ on: false }));
vi.mock('../../lib/web/bridge', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/web/bridge')>()), isWebMode: () => web.on }));

const now = Date.now();
const projects = ['oide', 'billing-api'].map((id) => Project.parse({ id, name: id, path: `/code/${id}`, trusted: true, createdAt: now }));

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => {
  throw new Error(`[not_implemented] ${command}`);
});

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    throw new Error(`[not_implemented] ${command}`);
  });
  installFallbackBridge({
    invoke: invoke as unknown as OideBridge['invoke'],
    on: (() => () => {}) as OideBridge['on'],
    platform: 'win32',
  });
});
afterEach(cleanup);

/** The scrim is the dialog's parent: a mousedown whose target is the scrim itself. */
const scrim = () => screen.getByRole('dialog').parentElement as HTMLElement;

function setup() {
  const onClose = vi.fn();
  render(<NewArtifactDialog open onClose={onClose} projects={projects} defaultProjectId="oide" onCreated={() => {}} />);
  return { onClose };
}

describe('NewArtifactDialog scrim dismissal', () => {
  it('closes on a scrim click while the form is pristine', () => {
    const { onClose } = setup();
    fireEvent.mouseDown(scrim());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open on a scrim click once a name is typed, and Esc, x and Cancel still close', () => {
    const { onClose } = setup();
    fireEvent.change(screen.getByRole('textbox', { name: /Title/ }), { target: { value: 'Checkout flow' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox', { name: /Title/ }) as HTMLInputElement).value).toBe('Checkout flow');

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('keeps the dialog open after the project is changed, and closes again once it is back at the default', () => {
    const { onClose } = setup();
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'billing-api' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'oide' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open on a scrim click after a link is typed', () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'A claude.ai or Figma link' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Link' }), { target: { value: 'https://claude.ai/public/artifacts/abc' } });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still closes on a scrim click when only the import was opened', () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    fireEvent.mouseDown(scrim());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open on a scrim click when files were dropped in', () => {
    const onClose = vi.fn();
    render(
      <NewArtifactDialog
        open
        onClose={onClose}
        projects={projects}
        defaultProjectId="oide"
        onCreated={() => {}}
        initialDrop={{ files: [{ path: 'C:\\Downloads\\index.html', name: 'index.html' }], images: [], problems: [] }}
      />,
    );
    expect(screen.getByText('1 file')).toBeTruthy();
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
  });
});

const meta = ArtifactMeta.parse({ id: 'art-1', slug: 'checkout', title: 'Checkout flow', kind: 'design', location: 'repo', version: 2, entry: 'index.html', createdAt: now, updatedAt: now });

/** A command that stays pending until the test settles it. */
function pendingCommand(name: string) {
  let resolve!: (v: unknown) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  invoke.mockImplementation(async (command: string) => {
    if (command === name) return promise;
    throw new Error(`[not_implemented] ${command}`);
  });
  return { resolve, reject };
}

describe('DeleteDialog', () => {
  it('waits for the delete: Cancel is disabled, Esc does not close, the button says Deleting…', async () => {
    const pending = pendingCommand('artifacts.delete');
    const onClose = vi.fn();
    const onDeleted = vi.fn();
    render(<DeleteDialog open meta={meta} onClose={onClose} onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const busy = (await screen.findByRole('button', { name: 'Deleting…' })) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
    expect(invoke.mock.calls.filter(([c]) => c === 'artifacts.delete')).toEqual([['artifacts.delete', { id: 'art-1' }]]);

    await act(async () => pending.resolve({ ok: true }));
    expect(onDeleted).toHaveBeenCalledWith('art-1');
  });

  it('shows the error in the dialog when the delete is refused, and Cancel works again', async () => {
    const pending = pendingCommand('artifacts.delete');
    const onClose = vi.fn();
    render(<DeleteDialog open meta={meta} onClose={onClose} onDeleted={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await act(async () => pending.reject(new Error('[failed] The folder is in use')));

    expect(await screen.findByText('The folder is in use')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('RenameDialog', () => {
  it('waits for the rename (Cancel disabled, Esc ignored) and shows its error in the dialog', async () => {
    const pending = pendingCommand('artifacts.rename');
    const onClose = vi.fn();
    render(<RenameDialog open meta={meta} onClose={onClose} onRenamed={() => {}} />);
    fireEvent.change(screen.getByRole('textbox', { name: /Title/ }), { target: { value: 'Checkout v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(((await screen.findByRole('button', { name: 'Renaming…' })) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => pending.reject(new Error('[failed] Name is taken')));
    expect(await screen.findByText('Name is taken')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('MoveArtifactDialog', () => {
  const personal = ArtifactMeta.parse({ ...meta, projectId: 'oide', location: 'app-data' });
  const inRepo = ArtifactMeta.parse({ ...meta, projectId: 'oide', location: 'repo' });
  const noProject = ArtifactMeta.parse({ ...meta, location: 'app-data' });

  it("moves a Personal artifact into its project's repository: the target folder, shared once committed, every version", async () => {
    const pending = pendingCommand('artifacts.move');
    const onMoved = vi.fn();
    const onClose = vi.fn();
    render(<MoveArtifactDialog open meta={personal} projects={projects} onClose={onClose} onMoved={onMoved} />);
    const dialog = screen.getByRole('dialog', { name: 'Move Checkout flow to the repository?' });
    expect(within(dialog).getByText('.oide/artifacts/checkout/')).toBeTruthy();
    expect(dialog.textContent).toContain('in oide');
    expect(dialog.textContent).toContain('shared with your team once you commit it');
    expect(dialog.textContent).toContain('All 2 versions move with it');
    // Its own project: nothing to pick.
    expect(screen.queryByRole('combobox', { name: /Project/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(((await screen.findByRole('button', { name: 'Moving…' })) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(calls('artifacts.move')).toEqual([{ id: 'art-1', location: 'repo' }]);

    const moved = ArtifactMeta.parse({ ...personal, location: 'repo' });
    await act(async () => pending.resolve(moved));
    expect(onMoved).toHaveBeenCalledWith(moved, 'repo');
  });

  it('moves a repo artifact to Personal and says the folder leaves .oide/artifacts/ (Source Control, git history)', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'artifacts.move') return ArtifactMeta.parse({ ...inRepo, location: 'app-data' });
      throw new Error(`[not_implemented] ${command}`);
    });
    const onMoved = vi.fn();
    render(<MoveArtifactDialog open meta={inRepo} projects={projects} onClose={() => {}} onMoved={onMoved} />);
    const dialog = screen.getByRole('dialog', { name: 'Move Checkout flow to Personal?' });
    expect(dialog.textContent).toContain('It leaves .oide/artifacts/checkout/ in oide');
    expect(dialog.textContent).toContain('shows in Source Control until you commit it');
    expect(dialog.textContent).toContain('stay in git history');
    expect(dialog.textContent).toContain('on this computer only');

    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(onMoved).toHaveBeenCalledWith(expect.objectContaining({ location: 'app-data' }), 'app-data'));
    expect(calls('artifacts.move')).toEqual([{ id: 'art-1', location: 'app-data' }]);
  });

  it('asks for a project before Move is enabled when the artifact has none, and sends it', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'artifacts.move') return ArtifactMeta.parse({ ...noProject, projectId: 'billing-api', location: 'repo' });
      throw new Error(`[not_implemented] ${command}`);
    });
    const onMoved = vi.fn();
    render(<MoveArtifactDialog open meta={noProject} projects={projects} onClose={() => {}} onMoved={onMoved} />);
    const move = screen.getByRole('button', { name: 'Move' }) as HTMLButtonElement;
    expect(move.disabled).toBe(true);
    expect(move.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Pick the project whose repository it moves into.')).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: /Project/ }), { target: { value: 'billing-api' } });
    expect(move.disabled).toBe(false);
    expect(screen.getByRole('dialog').textContent).toContain('in billing-api');
    fireEvent.click(move);
    await waitFor(() => expect(onMoved).toHaveBeenCalled());
    expect(calls('artifacts.move')).toEqual([{ id: 'art-1', location: 'repo', projectId: 'billing-api' }]);
  });

  it('shows a refusal from main inline and stays open, Move and Cancel working again', async () => {
    const pending = pendingCommand('artifacts.move');
    const onClose = vi.fn();
    const onMoved = vi.fn();
    render(<MoveArtifactDialog open meta={personal} projects={projects} onClose={onClose} onMoved={onMoved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    await act(async () => pending.reject(new Error('[busy] Make Checkout is still working on this artifact. Move it once its turn ends.')));

    expect((await screen.findByRole('alert')).textContent).toBe('Make Checkout is still working on this artifact. Move it once its turn ends.');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onMoved).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Move' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

const screenshot: MessageAttachment = { kind: 'image', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', name: 'competitor.png' };
const design = ArtifactMeta.parse({ id: 'art-new', slug: 'pricing', title: 'Pricing', kind: 'design', projectId: 'oide', location: 'repo', version: 1, entry: 'index.html', createdAt: now, updatedAt: now });
/** The design once its Start from images are kept under references/ (the second version). */
const designWithRefs = ArtifactMeta.parse({ ...design, version: 2 });
const agent = AgentSummary.parse({
  id: 'ag-design',
  projectId: 'oide',
  title: 'Make Pricing',
  status: 'running',
  mode: 'auto',
  model: 'opus',
  workIn: 'artifact-folder',
  artifactId: 'art-new',
  contextUsed: 0,
  contextWindow: 200_000,
  createdAt: now,
  updatedAt: now,
});

/** New artifact with `artifacts.create`, `artifacts.startAgent` and the Add image picker answered. */
function setupCreate() {
  invoke.mockImplementation(async (command: string) => {
    if (command === 'artifacts.create') return design;
    if (command === 'artifacts.writeFiles') return designWithRefs;
    if (command === 'artifacts.startAgent') return agent;
    if (command === 'dialog.pickFiles') return { attachments: [screenshot], rejected: [] };
    throw new Error(`[not_implemented] ${command}`);
  });
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(<NewArtifactDialog open onClose={onClose} projects={projects} defaultProjectId="oide" onCreated={onCreated} />);
  return { onClose, onCreated };
}

const calls = (name: string) => invoke.mock.calls.filter(([c]) => c === name).map(([, input]) => input as Record<string, unknown>);
const chooseKind = (label: string) => fireEvent.click(screen.getByRole('radio', { name: label }));
const typeTitle = (title: string) => fireEvent.change(screen.getByRole('textbox', { name: /Title/ }), { target: { value: title } });

async function drawSketch() {
  fireEvent.click(screen.getByRole('button', { name: 'Sketch' }));
  const canvas = await screen.findByRole('dialog', { name: 'Sketch' });
  fireEvent.click(within(canvas).getByRole('button', { name: 'Draw a rectangle' }));
  fireEvent.click(within(canvas).getByRole('button', { name: /Attach sketch/ }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sketch' })).toBeNull());
  await screen.findByRole('button', { name: 'Remove sketch.png' });
}

describe('NewArtifactDialog › files from this device (web mode)', () => {
  beforeEach(() => void (web.on = true));
  afterEach(() => void (web.on = false));
  const open = () => {
    const onCreated = vi.fn();
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} onCreated={onCreated} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    return { onCreated, input: screen.getByLabelText('Files from this device') as HTMLInputElement };
  };
  const choose = (input: HTMLInputElement, files: File[]) => fireEvent.change(input, { target: { files } });
  const submit = () => screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement;
  const sized = (name: string, size: number) => Object.defineProperty(new File(['x'], name), 'size', { value: size });

  it('sends them by name and content, beside the server picker', async () => {
    const meta = ArtifactMeta.parse({ id: 'new', slug: 'new', title: 'Ideas', kind: 'doc', location: 'app-data', version: 1, entry: 'doc.md', createdAt: now, updatedAt: now });
    invoke.mockImplementation(async (command: string) => (command === 'dialog.pickArtifactFiles' ? ['/srv/site.css'] : meta));
    const { onCreated, input } = open();
    expect(submit().disabled).toBe(true);
    choose(input, [new File(['# Ideas'], 'ideas.md'), new File(['png'], 'shot.png')]);
    await screen.findByText('ideas.md');
    fireEvent.click(screen.getByRole('button', { name: 'Files on the server…' }));
    await screen.findByText('site.css');
    fireEvent.click(screen.getByRole('button', { name: 'Remove shot.png' }));
    fireEvent.click(submit());
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(meta));
    expect(invoke).toHaveBeenCalledWith('artifacts.importFiles', { filePaths: ['/srv/site.css'], uploads: [{ name: 'ideas.md', dataBase64: btoa('# Ideas') }], location: 'app-data' });
  });

  it('says why a file is not taken, and shows why main refuses one', async () => {
    const { input } = open();
    choose(input, [sized('huge.md', 10 * 1024 * 1024 + 1), new File(['x'], 'artifact.json'), new File(['a'], 'notes.bin'), new File(['b'], 'Notes.bin')]);
    await screen.findByText('notes.bin');
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'huge.md: files can be at most 10 MB (this one is 10.0 MB).',
      'artifact.json: not a name a file can have in an artifact. Rename it first.',
      'Notes.bin: a file with this name is already chosen.',
    ]);
    invoke.mockRejectedValue(new Error('[invalid_input] None of the files can open as an artifact.'));
    fireEvent.click(submit());
    await waitFor(() => expect(screen.getAllByRole('alert').at(-1)!.textContent).toBe('None of the files can open as an artifact.'));
  });

  it('refuses more than 32 MB together', async () => {
    const { input } = open();
    choose(input, ['a', 'b', 'c', 'd'].map((n) => sized(`${n}.png`, 9 * 1024 * 1024)));
    expect((await screen.findByRole('alert')).textContent).toBe('d.png: files from this device can be at most 32 MB together.');
    expect(screen.getByText('3 files')).toBeTruthy();
  });

  it('the desktop app has no such input', () => {
    web.on = false;
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} onCreated={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    expect(screen.queryByLabelText('Files from this device')).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose files…' })).toBeTruthy();
  });
});

describe('NewArtifactDialog › Start from (designs)', () => {
  it('shows Start from (Describe it, Add image and Sketch) only when the kind is Design', () => {
    setupCreate();
    const startFrom = () => screen.queryByRole('group', { name: /Start from/ });
    expect(startFrom()).toBeNull();
    chooseKind('Design');
    const group = startFrom()!;
    expect(group).toBeTruthy();
    expect(within(group).getByRole('textbox', { name: 'Describe it' })).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'Add image' })).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'Sketch' })).toBeTruthy();
    for (const other of ['Whiteboard', 'Board', 'Doc']) {
      chooseKind(other);
      expect(startFrom()).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sketch' })).toBeNull();
    }
  });

  it('creates the design, then starts its agent with an added image and the description', async () => {
    const { onCreated } = setupCreate();
    typeTitle('Pricing');
    chooseKind('Design');
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe it' }), { target: { value: 'Three plans side by side' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
    await screen.findByRole('button', { name: 'Remove competitor.png' });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls.map(([c]) => c).filter((c) => c.startsWith('artifacts.'))).toEqual(['artifacts.create', 'artifacts.writeFiles', 'artifacts.startAgent']);
    expect(calls('artifacts.create')[0]).toEqual({ title: 'Pricing', kind: 'design', projectId: 'oide', location: 'repo', from: 'reference' });
    // The image is kept in the design, so later conversations still have it.
    expect(calls('artifacts.writeFiles')[0]).toEqual({
      id: 'art-new',
      files: [{ path: 'references/competitor.png', encoding: 'base64', data: screenshot.dataBase64 }],
      baseVersion: 1,
      note: 'Kept the reference image',
    });
    const start = calls('artifacts.startAgent')[0]!;
    expect(start).toMatchObject({ id: 'art-new', projectId: 'oide', attachments: [screenshot] });
    expect(start.text).toMatch(/^Make this design: Three plans side by side/);
    expect(start.text).toMatch(/attached image is a reference/);
    expect(start.text).toMatch(/saved in this design's files \(references\/competitor\.png\)/);
    // The screen opens it on the Agent panel with this conversation.
    expect(onCreated).toHaveBeenCalledWith(designWithRefs, agent);
  });

  it('creates the design and starts its agent with a sketch drawn in the dialog', async () => {
    const { onCreated } = setupCreate();
    typeTitle('Pricing');
    chooseKind('Design');
    await drawSketch();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(designWithRefs, agent));
    expect(calls('artifacts.create')[0]).toMatchObject({ kind: 'design', from: 'sketch' });
    expect(calls('artifacts.writeFiles')[0]).toMatchObject({ files: [expect.objectContaining({ path: 'references/sketch.png' })] });
    const start = calls('artifacts.startAgent')[0]!;
    expect(start.attachments).toEqual([expect.objectContaining({ kind: 'image', mediaType: 'image/png', name: 'sketch.png' })]);
    expect(start.text).toMatch(/^Make this design from the attached reference/);
    expect(start.text).toMatch(/sketch is a wireframe/);
  });

  it('creates a plain design without starting an agent when Start from is empty', async () => {
    const { onCreated } = setupCreate();
    typeTitle('Pricing');
    chooseKind('Design');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated.mock.calls[0]).toEqual([design]);
    expect(calls('artifacts.create')[0]).toEqual({ title: 'Pricing', kind: 'design', projectId: 'oide', location: 'repo' });
    expect(calls('artifacts.startAgent')).toEqual([]);
  });

  it('asks for a project when Start from has something in it, since the agent runs in one', () => {
    setupCreate();
    typeTitle('Pricing');
    chooseKind('Design');
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: '' } });
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe it' }), { target: { value: 'A pricing page' } });
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Choose a project: the design's agent runs in one.")).toBeTruthy();
  });

  it('still makes the design when its agent cannot start, and says why', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'artifacts.create') return design;
      if (command === 'artifacts.startAgent') throw new Error('[failed] The CLI is not signed in');
      throw new Error(`[not_implemented] ${command}`);
    });
    const onCreated = vi.fn();
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} defaultProjectId="oide" onCreated={onCreated} />);
    typeTitle('Pricing');
    chooseKind('Design');
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe it' }), { target: { value: 'A pricing page' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(design, null));
  });
});

describe('NewArtifactDialog › Start from takes images only', () => {
  afterEach(() => {
    delete (window as { oide?: unknown }).oide;
  });

  it('keeps Create off while an image is still being read, so it is never dropped from the design', async () => {
    let answer!: (v: unknown) => void;
    invoke.mockImplementation(async (command: string) => {
      if (command === 'dialog.pickFiles') return new Promise((res) => (answer = res));
      if (command === 'artifacts.create') return design;
      if (command === 'artifacts.startAgent') return agent;
      throw new Error(`[not_implemented] ${command}`);
    });
    const onCreated = vi.fn();
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} defaultProjectId="oide" onCreated={onCreated} />);
    typeTitle('Pricing');
    chooseKind('Design');
    fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText('Attaching…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(calls('artifacts.create')).toEqual([]);

    await act(async () => answer({ attachments: [screenshot], rejected: [] }));
    await screen.findByRole('button', { name: 'Remove competitor.png' });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(design, agent));
    expect(calls('artifacts.startAgent')[0]).toMatchObject({ attachments: [screenshot] });
  });

  it('refuses a picked file that is not an image, and attaches nothing', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'dialog.pickFiles') return { attachments: [{ kind: 'file', path: '/home/me/Downloads/index.html', name: 'index.html', size: 120 }], rejected: [] };
      throw new Error(`[not_implemented] ${command}`);
    });
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} defaultProjectId="oide" onCreated={() => {}} />);
    typeTitle('Pricing');
    chooseKind('Design');
    fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/index\.html is not an image/);
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
  });

  it('attaches dropped images to Start from, and opens the Files import for a drop with other files', async () => {
    const attachDropped = vi.fn(async () => ({ attachments: [{ kind: 'file' as const, path: '/home/me/Downloads/index.html', name: 'index.html', size: 120 }], rejected: [] }));
    (window as { oide?: unknown }).oide = { invoke, on: () => () => {}, platform: 'win32', attachDropped };
    setupCreate();
    chooseKind('Design');
    const form = () => screen.getByRole('dialog', { name: 'New artifact' }).querySelector('form')!;
    const drop = (files: File[]) => fireEvent.drop(form(), { dataTransfer: { types: ['Files'], files } });

    drop([new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' })]);
    await screen.findByRole('button', { name: 'Remove shot.png' });
    expect(attachDropped).not.toHaveBeenCalled();

    drop([new File(['<h1>Hi</h1>'], 'index.html', { type: 'text/html' })]);
    expect(await screen.findByText('1 file')).toBeTruthy();
    expect(screen.queryByRole('group', { name: /Start from/ })).toBeNull();
  });
});

describe('NewArtifactDialog scrim dismissal › Start from', () => {
  it('keeps the dialog open on a scrim click once an image is added', async () => {
    const { onClose } = setupCreate();
    chooseKind('Design');
    fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
    await screen.findByRole('button', { name: 'Remove competitor.png' });
    // Even back on Doc (the image is kept, hidden, for Design): pressing the scrim would throw it away.
    chooseKind('Doc');
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the dialog open on a scrim click once a sketch is attached', async () => {
    const { onClose } = setupCreate();
    chooseKind('Design');
    await drawSketch();
    chooseKind('Doc');
    fireEvent.mouseDown(scrim());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'New artifact' })).toBeTruthy();
  });
});

describe('NewArtifactDialog › screenshots dropped on the grid', () => {
  it('opens New design with them attached to Start from, and creates it with a title from the image', async () => {
    const { onCreated } = (() => {
      invoke.mockImplementation(async (command: string) => {
        if (command === 'artifacts.create') return design;
        if (command === 'artifacts.writeFiles') return designWithRefs;
        if (command === 'artifacts.startAgent') return agent;
        throw new Error(`[not_implemented] ${command}`);
      });
      const onCreated = vi.fn();
      render(
        <NewArtifactDialog
          open
          onClose={() => {}}
          projects={projects}
          defaultProjectId="oide"
          onCreated={onCreated}
          initialDrop={{ files: [], images: [{ name: 'checkout.png', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' }], problems: [] }}
        />,
      );
      return { onCreated };
    })();
    const group = screen.getByRole('group', { name: /Start from/ });
    expect(within(group).getByRole('button', { name: 'Remove checkout.png' })).toBeTruthy();
    expect(screen.queryByText(/Add a page or another file too/)).toBeNull();
    // No title needed: Create is on, and the title comes from the image.
    const create = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(designWithRefs, agent));
    expect(calls('artifacts.create')[0]).toMatchObject({ title: 'Design from checkout', kind: 'design', from: 'reference' });
    expect(calls('artifacts.writeFiles')[0]).toMatchObject({ files: [{ path: 'references/checkout.png', encoding: 'base64', data: 'iVBORw0KGgo=' }] });
  });

  it('still opens the Files import when a page comes with the images', () => {
    render(
      <NewArtifactDialog
        open
        onClose={() => {}}
        projects={projects}
        defaultProjectId="oide"
        onCreated={() => {}}
        initialDrop={{ files: [{ path: 'C:\\Downloads\\index.html', name: 'index.html' }], images: [{ name: 'logo.png', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' }], problems: [] }}
      />,
    );
    expect(screen.getByText('2 files')).toBeTruthy();
    expect(screen.queryByRole('group', { name: /Start from/ })).toBeNull();
  });
});

describe('NewArtifactDialog › create from the description alone', () => {
  it('creates with Ctrl+Enter in Describe it and no title, titled from the description', async () => {
    const { onCreated } = setupCreate();
    chooseKind('Design');
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Give it a title, or describe it or add an image first.')).toBeTruthy();
    const describe = screen.getByRole('textbox', { name: 'Describe it' });
    fireEvent.change(describe, { target: { value: 'A pricing page: three plans side by side' } });
    expect((screen.getByRole('textbox', { name: /Title/ }) as HTMLInputElement).placeholder).toBe('A pricing page');
    fireEvent.keyDown(describe, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(design, agent));
    expect(calls('artifacts.create')[0]).toMatchObject({ title: 'A pricing page', kind: 'design' });
    // No image: nothing to keep under references/.
    expect(calls('artifacts.writeFiles')).toEqual([]);
  });

  it('still asks for a title for a design with nothing in Start from', () => {
    setupCreate();
    chooseKind('Design');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Describe it' }), { key: 'Enter', ctrlKey: true });
    expect(calls('artifacts.create')).toEqual([]);
  });
});

describe('NewArtifactDialog › a design brief is never cleared without a question', () => {
  it('asks before Esc, x or Cancel throw away a description; Keep editing keeps it, Discard closes', () => {
    const { onClose } = setupCreate();
    chooseKind('Design');
    fireEvent.change(screen.getByRole('textbox', { name: 'Describe it' }), { target: { value: 'A pricing page' } });

    fireEvent.keyDown(screen.getByRole('dialog', { name: 'New artifact' }), { key: 'Escape' });
    const ask = screen.getByRole('dialog', { name: 'Discard this design brief?' });
    expect(ask.textContent).toMatch(/The description is not kept/);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect((screen.getByRole('textbox', { name: 'Describe it' }) as HTMLTextAreaElement).value).toBe('A pricing page');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('dialog', { name: 'Discard this design brief?' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Discard this design brief?' }), { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'New artifact' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Discard this design brief?' })).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks for an attached image too, even when the kind was moved off Design', async () => {
    const { onClose } = setupCreate();
    chooseKind('Design');
    fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
    await screen.findByRole('button', { name: 'Remove competitor.png' });
    chooseKind('Doc');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('dialog', { name: 'Discard this design brief?' }).textContent).toMatch(/The image is not kept/);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('NewArtifactDialog › the Figma connector is checked before Retrieve', () => {
  const figmaLink = 'https://www.figma.com/design/AbCdEf0123456789xyz/Site?node-id=12-345';
  function setupLink(status: unknown) {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'artifacts.figmaConnector') return status;
      if (command === 'artifacts.importLink') return { ...design, version: 0 };
      throw new Error(`[not_implemented] ${command}`);
    });
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} defaultProjectId="oide" onCreated={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'A claude.ai or Figma link' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Link' }), { target: { value: figmaLink } });
  }
  const retrieve = () => screen.getByRole('button', { name: 'Retrieve' }) as HTMLButtonElement;

  it('reports a missing connector with the fix, and starts no agent until Retrieve anyway', async () => {
    setupLink({ state: 'missing' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/Figma isn't connected to your Claude Code CLI/);
    expect(screen.getByText(/claude mcp add --transport http figma/)).toBeTruthy();
    expect(calls('artifacts.figmaConnector')[0]).toEqual({ projectId: 'oide' });
    expect(retrieve().disabled).toBe(true);
    expect(screen.getByText('Connect Figma in Claude Code first, or retrieve anyway.')).toBeTruthy();
    fireEvent.click(retrieve());
    expect(calls('artifacts.importLink')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Retrieve anyway' }));
    expect(retrieve().disabled).toBe(false);
    fireEvent.click(retrieve());
    await waitFor(() => expect(calls('artifacts.importLink')).toHaveLength(1));
  });

  it('says a connector waits for sign-in, and Check again asks the CLI again', async () => {
    setupLink({ state: 'needs-auth', server: 'claude.ai Figma' });
    expect((await screen.findByRole('alert')).textContent).toMatch(/claude\.ai Figma is added to your Claude Code CLI but isn't signed in/);
    invoke.mockImplementation(async (command: string) => {
      if (command === 'artifacts.figmaConnector') return { state: 'connected', server: 'claude.ai Figma' };
      throw new Error(`[not_implemented] ${command}`);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/Figma connector found/)).toBeTruthy();
    expect(calls('artifacts.figmaConnector').at(-1)).toEqual({ projectId: 'oide', refresh: true });
    expect(retrieve().disabled).toBe(false);
  });

  it('never blocks Retrieve when the check cannot answer', async () => {
    invoke.mockImplementation(async (command: string) => {
      throw new Error(command === 'artifacts.figmaConnector' ? '[failed] no CLI' : `[not_implemented] ${command}`);
    });
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} defaultProjectId="oide" onCreated={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'A claude.ai or Figma link' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Link' }), { target: { value: figmaLink } });
    await waitFor(() => expect(retrieve().disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not check for a claude.ai link', () => {
    invoke.mockImplementation(async (command: string) => {
      throw new Error(`[not_implemented] ${command}`);
    });
    render(<NewArtifactDialog open onClose={() => {}} projects={projects} defaultProjectId="oide" onCreated={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'A claude.ai or Figma link' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Link' }), { target: { value: 'https://claude.ai/public/artifacts/abc' } });
    expect(calls('artifacts.figmaConnector')).toEqual([]);
  });
});

describe('MoveToFolderDialog', () => {
  // Clients › Acme › Q3, and Sprint 2 at the top.
  const f = (id: string, name: string, parentId?: string) => ({ id, name, createdAt: 1, ...(parentId ? { parentId } : {}) });
  const folders = [f('f-clients', 'Clients'), f('f-acme', 'Acme', 'f-clients'), f('f-q3', 'Q3', 'f-acme'), f('f-s2', 'Sprint 2')];
  const setup = (props: { current?: string; moving?: string; onMove?: (to: string | null) => Promise<void> } = {}) => {
    const onMove = vi.fn(props.onMove ?? (async () => undefined));
    const onClose = vi.fn();
    const onCreateFolder = vi.fn(async (name: string, parentId: string | undefined) => f('f-made', name, parentId));
    render(<MoveToFolderDialog open name="Checkout" folders={folders} current={props.current} moving={props.moving} onClose={onClose} onMove={onMove} onCreateFolder={onCreateFolder} />);
    return { onMove, onClose, onCreateFolder, dialog: screen.getByRole('dialog', { name: 'Move Checkout to a folder' }) };
  };
  const options = () => screen.getAllByRole('option').map((o) => [o.textContent, o.getAttribute('aria-disabled') === 'true', o.getAttribute('aria-selected') === 'true']);

  it('lists every folder as a tree under Artifacts (root), the current folder disabled, Move off until one is picked', () => {
    setup({ current: 'f-acme' });
    expect(options()).toEqual([
      ['Artifacts (root)', false, false],
      ['Clients', false, false],
      ['Acme', true, false],
      ['Q3', false, false],
      ['Sprint 2', false, false],
    ]);
    expect((screen.getByRole('button', { name: 'Move' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Pick a folder.')).toBeTruthy();
  });

  it('filters by name, keeping the parents of a match, and picks the first match so Enter moves there', async () => {
    const { onMove } = setup();
    const search = screen.getByRole('combobox', { name: 'Search folders' });
    fireEvent.change(search, { target: { value: 'q3' } });
    expect(options()).toEqual([
      ['Artifacts (root)', true, false],
      ['Clients', false, false],
      ['Acme', false, false],
      ['Q3', false, true],
    ]);
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(onMove).toHaveBeenCalledWith('f-q3'));
    fireEvent.change(search, { target: { value: 'nothing' } });
    expect(screen.getByText('No folder matches.')).toBeTruthy();
  });

  it('for a folder, disables the folder itself and every folder below it', () => {
    setup({ current: 'f-clients', moving: 'f-acme' });
    expect(options().map(([name, off]) => [name, off])).toEqual([
      ['Artifacts (root)', false],
      ['Clients', true],
      ['Acme', true],
      ['Q3', true],
      ['Sprint 2', false],
    ]);
    // The arrow keys skip what is disabled.
    const search = screen.getByRole('combobox', { name: 'Search folders' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'Sprint 2' }).getAttribute('aria-selected')).toBe('true');
  });

  it('moves to the root', async () => {
    const { onMove } = setup({ current: 'f-acme' });
    fireEvent.click(screen.getByRole('option', { name: 'Artifacts (root)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(onMove).toHaveBeenCalledWith(null));
  });

  it('New folder makes one inside the picked folder and picks it', async () => {
    const { onCreateFolder, onMove } = setup();
    fireEvent.click(screen.getByRole('option', { name: 'Sprint 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    const name = screen.getByRole('textbox', { name: 'New folder name, in Sprint 2' }) as HTMLInputElement;
    expect(name.value).toBe('New folder');
    fireEvent.change(name, { target: { value: 'Drafts' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() => expect(onCreateFolder).toHaveBeenCalledWith('Drafts', 'f-s2'));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Drafts' }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.queryByRole('textbox', { name: /New folder name/ })).toBeNull();
    expect(onMove).not.toHaveBeenCalled();
  });

  it('shows a refusal in the dialog and stays open; Esc closes', async () => {
    const { onClose, dialog } = setup({ onMove: async () => Promise.reject(new Error('[conflict] There is already a folder named "Acme" here.')) });
    fireEvent.click(screen.getByRole('option', { name: 'Sprint 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('There is already a folder named "Acme" here.');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('DeleteFolderDialog (ADR 0053 amendment 2026-12-15)', () => {
  const clients = { id: 'f-clients', name: 'Clients', createdAt: 1 };
  const contents = (over: Partial<{ artifacts: number; folders: number; repoArtifacts: number; titles: string[]; busy: Array<{ id: string; title: string; reason: string }> }> = {}) => ({
    artifacts: 0,
    folders: 0,
    repoArtifacts: 0,
    titles: [],
    busy: [],
    ...over,
  });
  const setup = (answer: ReturnType<typeof contents>) => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'artifacts.folderContents') return answer;
      if (command === 'artifacts.folderDelete') return { deletedArtifacts: answer.artifacts, deletedFolders: answer.folders + 1, failed: [] };
      throw new Error(`[not_implemented] ${command}`);
    });
    const onDeleted = vi.fn();
    const onClose = vi.fn();
    render(<DeleteFolderDialog open folder={clients} onClose={onClose} onDeleted={onDeleted} />);
    return { onDeleted, onClose, dialog: screen.getByRole('dialog', { name: 'Delete Clients?' }) };
  };
  const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

  it('an empty folder gets a plain confirmation, and Delete folder deletes it', async () => {
    const { dialog, onDeleted } = setup(contents());
    await waitFor(() => expect(button('Delete folder').disabled).toBe(false));
    expect(invoke).toHaveBeenCalledWith('artifacts.folderContents', { id: 'f-clients' });
    expect(dialog.getAttribute('aria-describedby')).toBeNull();
    expect(within(dialog).queryByRole('list')).toBeNull();
    fireEvent.click(button('Delete folder'));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith({ deletedArtifacts: 0, deletedFolders: 1, failed: [] }));
    expect(invoke).toHaveBeenCalledWith('artifacts.folderDelete', { id: 'f-clients' });
  });

  it('says how many artifacts and folders go, in every project, lists the first 10 titles and then how many more', async () => {
    const titles = Array.from({ length: 10 }, (_, i) => `Spec ${i + 1}`);
    const { dialog } = setup(contents({ artifacts: 14, folders: 3, titles }));
    await waitFor(() => expect(within(dialog).queryByRole('list', { name: 'To delete' })).not.toBeNull());
    expect(dialog.textContent).toContain('This deletes 14 artifacts and 3 folders in it, in every project. This cannot be undone.');
    const items = within(within(dialog).getByRole('list', { name: 'To delete' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual([...titles, 'and 4 more']);
    expect(button('Delete folder and 14 artifacts').disabled).toBe(false);
    expect(dialog.textContent).not.toMatch(/repository/);
  });

  it('notes the repo artifacts whose removal waits in Source Control', async () => {
    const { dialog } = setup(contents({ artifacts: 3, folders: 1, repoArtifacts: 2, titles: ['A', 'B', 'C'] }));
    expect(await within(dialog).findByText('2 are in a repository: their removal waits in Source Control until you commit it.')).toBeTruthy();
  });

  it('keeps the button disabled while anything in it is busy, listing each with why', async () => {
    const busy = [
      { id: 'a-1', title: 'Checkout', reason: 'being retrieved' },
      { id: 'a-2', title: 'Pricing', reason: 'Polish the design is working on it' },
    ];
    const { dialog } = setup(contents({ artifacts: 2, titles: ['Checkout', 'Pricing'], busy }));
    const list = await within(dialog).findByRole('list', { name: 'Busy' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Checkout: being retrieved', 'Pricing: Polish the design is working on it']);
    expect(button('Delete folder and 2 artifacts').disabled).toBe(true);
    fireEvent.click(button('Delete folder and 2 artifacts'));
    expect(invoke.mock.calls.filter(([c]) => c === 'artifacts.folderDelete')).toEqual([]);
  });
});
