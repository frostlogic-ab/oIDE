// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentEvent, type AgentEventDraft } from '@oide/protocol';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/bridge', () => ({ oide: { invoke: (...a: unknown[]) => invoke(...a) }, ipcErrorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));

import { buildRows } from '../model/transcript';
import { RowView, type StableRowContext } from './rows';

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

const mk = (drafts: AgentEventDraft[]): AgentEvent[] => drafts.map((d, i) => AgentEvent.parse({ ...d, agentId: 'agt-1', seq: i, ts: 1000 + i }));
const ctx: StableRowContext = { agentId: 'agt-1', subagents: {}, onOpenSubagent: () => {}, onOpenReview: () => {} };
const ID = 'ev-0123456789abcdef01234567';

function renderTools(drafts: AgentEventDraft[]) {
  const row = buildRows(mk(drafts)).find((r) => r.kind === 'tools')!;
  return render(<RowView row={row} ctx={ctx} />);
}

describe('screenshots in the transcript (ADR 0041)', () => {
  it("shows the image a design's agent captured with artifact_capture under the call, from main", async () => {
    invoke.mockResolvedValue({ mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=', width: 390, height: 844 });
    renderTools([
      { type: 'tool-use', toolUseId: 't1', name: 'mcp__oide__artifact_capture', input: { page: 'index.html', width: 390 } },
      { type: 'tool-result', toolUseId: 't1', isError: false, content: `{"ok":true,"id":"${ID}","page":"index.html","width":390,"height":844}\n[image]` },
    ]);
    expect(screen.getByText('Capture the design: index.html at 390px')).toBeTruthy();
    const img = (await screen.findByRole('img', { name: 'Capture the design: index.html at 390px' })) as HTMLImageElement;
    expect(img.src).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(invoke).toHaveBeenCalledWith('agents.capture', { agentId: 'agt-1', id: ID });
    expect(screen.getByRole('button', { name: /Open screenshot/ })).toBeTruthy();
  });

  it('says so when the screenshot is gone, and asks nothing for a refused capture or another tool', async () => {
    invoke.mockRejectedValue(new Error('This screenshot is no longer available.'));
    renderTools([
      { type: 'tool-use', toolUseId: 't1', name: 'mcp__oide__capture_page', input: { url: 'http://localhost:5173/' } },
      { type: 'tool-result', toolUseId: 't1', isError: false, content: `{"ok":true,"id":"${ID}"}\n[image]` },
    ]);
    expect(await screen.findByText('This screenshot is no longer available.')).toBeTruthy();
    cleanup();
    invoke.mockClear();
    renderTools([
      { type: 'tool-use', toolUseId: 't1', name: 'mcp__oide__artifact_capture', input: { page: '../x' } },
      { type: 'tool-result', toolUseId: 't1', isError: true, content: `"../x" is not a page of your design. id "${ID}"` },
      { type: 'tool-use', toolUseId: 't2', name: 'Bash', input: { command: 'echo' } },
      { type: 'tool-result', toolUseId: 't2', isError: false, content: `{"id":"${ID}"}` },
    ]);
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('images an agent read (Read / read_file)', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  it('shows the image under a finished Read of assets/screens/home.png, from main; a click opens it large', async () => {
    invoke.mockResolvedValue({ mediaType: 'image/png', dataBase64: PNG, width: 1, height: 1 });
    renderTools([
      { type: 'tool-use', toolUseId: 't1', name: 'Read', input: { file_path: 'assets/screens/home.png' } },
      { type: 'tool-result', toolUseId: 't1', isError: false, content: '[image]' },
    ]);
    expect(screen.getByText('Read assets/screens/home.png')).toBeTruthy();
    const img = (await screen.findByRole('img', { name: 'assets/screens/home.png' })) as HTMLImageElement;
    expect(img.src).toBe(`data:image/png;base64,${PNG}`);
    expect(invoke).toHaveBeenCalledWith('agents.readImage', { agentId: 'agt-1', toolUseId: 't1' });
    fireEvent.click(screen.getByRole('button', { name: 'Open image: assets/screens/home.png' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('img', { name: 'assets/screens/home.png' })).toBeTruthy();
  });

  it('asks nothing for a Read of src/a.ts, a Read still running or a failed one; says so when the image is gone', async () => {
    renderTools([
      { type: 'tool-use', toolUseId: 't1', name: 'Read', input: { file_path: 'src/a.ts' } },
      { type: 'tool-result', toolUseId: 't1', isError: false, content: 'export const a = 1;' },
      { type: 'tool-use', toolUseId: 't2', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool-use', toolUseId: 't3', name: 'Read', input: { file_path: 'b.png' } },
      { type: 'tool-use', toolUseId: 't4', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool-use', toolUseId: 't5', name: 'Read', input: { file_path: 'c.png' } },
      { type: 'tool-result', toolUseId: 't5', isError: true, content: 'File does not exist.' },
    ]);
    expect(invoke).not.toHaveBeenCalled();
    expect(screen.queryByRole('img')).toBeNull();
    cleanup();
    invoke.mockRejectedValue(new Error('This image is no longer available.'));
    renderTools([
      { type: 'tool-use', toolUseId: 't1', name: 'Read', input: { file_path: 'home.png' } },
      { type: 'tool-result', toolUseId: 't1', isError: false, content: '[image]' },
    ]);
    expect(await screen.findByText('This image is no longer available.')).toBeTruthy();
  });

  it('merged "Read 3 files": a strip of thumbnails for the two images only', async () => {
    invoke.mockResolvedValue({ mediaType: 'image/png', dataBase64: PNG });
    renderTools([
      { type: 'tool-use', toolUseId: 't1', name: 'Read', input: { file_path: 'shots/a.png' } },
      { type: 'tool-use', toolUseId: 't2', name: 'Read', input: { file_path: 'README.md' } },
      { type: 'tool-use', toolUseId: 't3', name: 'Read', input: { file_path: 'shots/b.jpg' } },
      { type: 'tool-result', toolUseId: 't1', isError: false, content: '[image]' },
      { type: 'tool-result', toolUseId: 't2', isError: false, content: '# Hi' },
      { type: 'tool-result', toolUseId: 't3', isError: false, content: '[image]' },
    ]);
    expect(screen.getByText('Read 3 files')).toBeTruthy();
    const strip = screen.getByLabelText('Images read');
    expect(await within(strip).findByRole('img', { name: 'shots/a.png' })).toBeTruthy();
    expect(await within(strip).findByRole('img', { name: 'shots/b.jpg' })).toBeTruthy();
    expect(invoke.mock.calls.map((c) => (c[1] as { toolUseId: string }).toolUseId).sort()).toEqual(['t1', 't3']);
  });
});
