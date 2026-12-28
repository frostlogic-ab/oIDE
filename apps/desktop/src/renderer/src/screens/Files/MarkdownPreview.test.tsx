// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUi } from '../../stores/ui';
import { renderMarkdown } from '../../lib/markdown';
import { showsPreview } from './markdownLinks';
import { MarkdownPreview } from './MarkdownPreview';

const invokeOr = vi.fn((..._args: unknown[]) => Promise.resolve({ ok: true }));
vi.mock('../../lib/bridge', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/bridge')>()), invokeOr: (...args: unknown[]) => invokeOr(...args) }));

afterEach(() => {
  cleanup();
  invokeOr.mockReset();
  invokeOr.mockImplementation(() => Promise.resolve({ ok: true }));
  useUi.setState({ toasts: [] });
});

const SOURCE = `---
title: hidden
---
# Guide

See [the setup](./setup.md#run), [the site](https://example.com), [up](#guide) and [bad](javascript:alert(1)).

- [x] done
- [ ] todo

<script>alert(1)</script><img src="x" onerror="alert(1)">
`;

describe('renderMarkdown', () => {
  it('drops front matter, scripts and handlers, and draws task boxes', () => {
    const html = renderMarkdown(SOURCE);
    expect(html).not.toContain('title: hidden');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('<input');
    expect(html).toContain('class="oide-md-task oide-md-task-done" role="img" aria-label="Done"');
    expect(html).toContain('aria-label="Not done"');
  });
});

describe('MarkdownPreview', () => {
  it('renders the page and routes link clicks without navigating', () => {
    const onOpenFile = vi.fn();
    render(<MarkdownPreview source={SOURCE} path="docs/index.md" onOpenFile={onOpenFile} />);
    const page = screen.getByRole('article', { name: 'Preview of index.md' });
    expect(page.querySelector('h1')?.textContent).toBe('Guide');

    fireEvent.click(screen.getByRole('link', { name: 'the setup' }));
    expect(onOpenFile).toHaveBeenCalledWith('docs/setup.md');

    fireEvent.click(screen.getByRole('link', { name: 'the site' }));
    expect(invokeOr).toHaveBeenCalledWith('shell.openExternal', { url: 'https://example.com' }, { ok: true });

    const scroll = vi.fn();
    (page.querySelector('h1') as HTMLElement).scrollIntoView = scroll;
    fireEvent.click(screen.getByRole('link', { name: 'up' }));
    expect(scroll).toHaveBeenCalled();

    const bad = screen.queryByRole('link', { name: 'bad' });
    if (bad) {
      const ev = fireEvent.click(bad);
      expect(ev).toBe(false); // default prevented
    }
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(invokeOr).toHaveBeenCalledTimes(1);
  });
});

describe('MarkdownPreview: an external link main refuses', () => {
  it('toasts "Could not open" with the reason instead of doing nothing', async () => {
    invokeOr.mockImplementation(() => Promise.reject(new Error('[forbidden] That host is not allowed')));
    render(<MarkdownPreview source={SOURCE} path="docs/index.md" onOpenFile={() => {}} />);
    fireEvent.click(screen.getByRole('link', { name: 'the site' }));
    await waitFor(() => expect(useUi.getState().toasts).toHaveLength(1));
    const toast = useUi.getState().toasts[0]!;
    expect(toast.level).toBe('error');
    expect(toast.message).toMatch(/^Could not open /);
    expect(toast.message).toContain('https://example.com');
    expect(toast.message).toContain('That host is not allowed');
  });
});

describe('the page beside its source', () => {
  it('shows with Edit in a wide window; a phone shows Edit or Preview, not both', () => {
    expect([showsPreview('preview', false), showsPreview('edit', false), showsPreview(undefined, false)]).toEqual([true, true, false]);
    expect([showsPreview('preview', true), showsPreview('edit', true), showsPreview(undefined, true)]).toEqual([true, false, false]);
  });
});
