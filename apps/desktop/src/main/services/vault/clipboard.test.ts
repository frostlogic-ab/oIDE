import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLIPBOARD_CLEAR_MS, VaultClipboard } from './clipboard.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const board = { text: '' };
  const warn = vi.fn();
  const readText = vi.fn(async () => board.text);
  const clipboard = new VaultClipboard({ clipboard: { readText, clear: () => void (board.text = '') }, log: { warn } });
  const copy = (text: string) => {
    board.text = text;
    return clipboard.clearLater(text);
  };
  return { board, warn, readText, clipboard, copy };
}

it('clears a copied value after a minute, not before', async () => {
  const { board, copy } = setup();
  expect(copy('MARKER\nline')).toEqual({ clears: true });
  // As Windows gives it back.
  board.text = 'MARKER\r\nline';
  await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS - 1);
  expect(board.text).toBe('MARKER\r\nline');
  await vi.advanceTimersByTimeAsync(1);
  expect(board.text).toBe('');
});

it('leaves what was copied since', async () => {
  const { board, copy } = setup();
  copy('MARKER');
  board.text = 'something else';
  await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
  expect(board.text).toBe('something else');
});

it('a second value gets its own minute', async () => {
  const { board, copy } = setup();
  copy('MARKER-1');
  await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS / 2);
  copy('MARKER-2');
  await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS / 2);
  expect(board.text).toBe('MARKER-2');
  await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS / 2);
  expect(board.text).toBe('');
});

it('clears it at quit, and does nothing when nothing was copied', async () => {
  const { board, copy, clipboard, readText } = setup();
  await clipboard.dispose();
  expect(readText).not.toHaveBeenCalled();
  copy('MARKER');
  await clipboard.dispose();
  expect(board.text).toBe('');
  expect(vi.getTimerCount()).toBe(0);
});

it('says so on a server, and logs a failure without the value', async () => {
  expect(new VaultClipboard({ clipboard: undefined, log: { warn: vi.fn() } }).clearLater('MARKER')).toEqual({ clears: false });
  const { copy, readText, warn } = setup();
  readText.mockRejectedValue(new Error('MARKER'));
  copy('MARKER');
  await vi.advanceTimersByTimeAsync(CLIPBOARD_CLEAR_MS);
  expect(JSON.stringify(warn.mock.calls)).toBe('[["[vault] could not clear the clipboard","unknown"]]');
});
