// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArtifactMeta, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { stubMedia } from '../../../lib/mediaTestHelper';
import { setDraft } from '../composerDrafts';
import { Composer } from './Composer';

function renderOn(platform: string) {
  installFallbackBridge({ invoke: async () => [], on: () => () => {}, platform } as unknown as OideBridge);
  render(<Composer agentId="a1" projectId="p1" placeholder="Steer this agent" commands={[]} onCompact={() => {}} />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setDraft('a1', '');
});

describe('Composer Send button title', () => {
  it('names ⌘ Enter on macOS', () => {
    renderOn('darwin');
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('title')).toBe('Send (Enter or ⌘ Enter)');
  });

  it.each(['win32', 'linux'])('names Ctrl+Enter on %s', (platform) => {
    renderOn(platform);
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('title')).toBe('Send (Enter or Ctrl+Enter)');
  });
});

describe('Composer: several artifacts in one message', () => {
  const meta = (id: string, title: string, kind: ArtifactMeta['kind']) =>
    ArtifactMeta.parse({ id, slug: id, title, kind, projectId: 'p1', location: 'repo', version: 1, entry: kind === 'design' ? 'index.html' : 'doc.md', createdAt: 1, updatedAt: 1 });
  const list = [meta('a-main', 'Main window', 'design'), meta('a-rfc', 'Manifest RFC', 'doc'), meta('a-retry', 'Retry policy', 'doc')];

  function setup() {
    const invoke = vi.fn(async (c: string) => (c === 'artifacts.list' ? list : c === 'agents.send' ? { ok: true } : []));
    installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
    render(<Composer agentId="a1" projectId="p1" placeholder="Steer this agent" commands={[]} onCompact={() => {}} />);
    const sends = () => invoke.mock.calls.filter((c) => c[0] === 'agents.send').map((c) => (c as unknown[])[1]);
    return { sends };
  }
  const open = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Attach artifact' }));
    await screen.findAllByRole('option');
  };
  const option = (name: RegExp) => screen.getByRole('option', { name });
  const chips = () => within(screen.getByRole('list', { name: 'Attached artifacts' })).getAllByRole('listitem').map((li) => li.textContent);

  it('picks two in one go, shows two chips and sends them once, in the order picked', async () => {
    const { sends } = setup();
    await open();
    fireEvent.click(option(/Retry policy/));
    fireEvent.click(option(/Main window/));
    fireEvent.click(screen.getByRole('button', { name: 'Attach 2' }));
    expect(chips()).toEqual(['Retry policy', 'Main window']);
    // Text empty, artifacts attached: Send is on.
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(sends()).toEqual([{ agentId: 'a1', message: { kind: 'artifact', artifactIds: ['a-retry', 'a-main'] } }]));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Attached artifacts' })).toBeNull());
  });

  it('a second pick adds to the list without listing what is attached; removing a chip removes only that one', async () => {
    setup();
    await open();
    fireEvent.click(option(/Main window/));
    fireEvent.click(screen.getByRole('button', { name: 'Attach 1' }));
    await open();
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Manifest RFCdoc', 'Retry policydoc']);
    fireEvent.click(option(/Manifest RFC/));
    fireEvent.click(screen.getByRole('button', { name: 'Attach 1' }));
    expect(chips()).toEqual(['Main window', 'Manifest RFC']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Main window' }));
    expect(chips()).toEqual(['Manifest RFC']);
  });
});

describe('Composer layout', () => {
  function renderComposer(compact: boolean) {
    installFallbackBridge({ invoke: async () => [], on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
    render(<Composer agentId="a1" projectId="p1" placeholder="Steer this agent" commands={[]} onCompact={() => {}} compact={compact} />);
    return screen.getByLabelText('Message this agent');
  }
  const names = (el: HTMLElement) => within(el).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);

  it('compact: the text has its own full-width row; the tools sit on a row beneath it, Send last', () => {
    const textarea = renderComposer(true);
    const tools = screen.getByRole('group', { name: 'Message tools' });
    expect(tools.contains(textarea)).toBe(false);
    expect(textarea.className).toContain('w-full');
    // Below the text: same column, the textarea comes first.
    expect(textarea.parentElement).toBe(tools.parentElement);
    expect(textarea.parentElement?.className).toContain('flex-col');
    expect(textarea.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(names(tools)).toEqual(['Attach file', 'Sketch', 'Attach artifact', 'Send']);
    expect(within(tools).getByRole('button', { name: 'Send' }).className).toContain('ml-auto');
  });

  it('Focus (not compact): the text and the controls share one row', () => {
    const textarea = renderComposer(false);
    expect(screen.queryByRole('group', { name: 'Message tools' })).toBeNull();
    const row = textarea.parentElement as HTMLElement;
    expect(row.className).not.toContain('flex-col');
    expect(names(row)).toEqual(['Attach file', 'Sketch', 'Attach artifact', 'Send']);
  });

  it('Focus on a phone: the text has its own full-width row, the tools a row beneath it', () => {
    stubMedia({ phone: true, touch: true });
    const textarea = renderComposer(false);
    const tools = screen.getByRole('group', { name: 'Message tools' });
    expect(tools.contains(textarea)).toBe(false);
    expect(textarea.className).toContain('w-full');
    expect(textarea.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(names(tools)).toEqual(['Attach file', 'Sketch', 'Attach artifact', 'Send']);
  });
});

describe('Composer: Enter', () => {
  function setup() {
    const invoke = vi.fn(async (..._a: unknown[]) => ({ ok: true }));
    installFallbackBridge({ invoke, on: () => () => {}, platform: 'linux' } as unknown as OideBridge);
    render(<Composer agentId="a1" projectId="p1" placeholder="Steer this agent" commands={[]} onCompact={() => {}} />);
    const box = screen.getByLabelText('Message this agent');
    fireEvent.change(box, { target: { value: 'Hello' } });
    /** Whether the browser may still do what the key does itself: add the line. */
    const press = (init: object = {}) => fireEvent.keyDown(box, { key: 'Enter', ...init });
    const sends = () => invoke.mock.calls.filter((c) => c[0] === 'agents.send').length;
    return { press, sends };
  }

  it('sends with a mouse and keyboard, in a narrow window too; Shift+Enter adds a line', async () => {
    stubMedia({ phone: true });
    const { press, sends } = setup();
    expect(press({ shiftKey: true })).toBe(true);
    expect(sends()).toBe(0);
    expect(press()).toBe(false);
    await waitFor(() => expect(sends()).toBe(1));
  });

  it('adds a line on touch and sends nothing; Send sends', async () => {
    stubMedia({ phone: true, touch: true });
    const { press, sends } = setup();
    expect(press()).toBe(true);
    expect(sends()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sends()).toBe(1));
  });

  it('Ctrl+Enter on a keyboard connected to a phone sends', async () => {
    stubMedia({ phone: true, touch: true });
    const { press, sends } = setup();
    expect(press({ ctrlKey: true })).toBe(false);
    await waitFor(() => expect(sends()).toBe(1));
  });
});
