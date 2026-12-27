import { isTouch } from '@oide/ui';

/**
 * Whether this key press sends a message. Enter does and Shift+Enter adds a line, as in the CLI. On touch Enter adds
 * the line, since an on-screen keyboard has no Shift+Enter: the Send button sends, and Ctrl/Cmd+Enter on a keyboard
 * connected to a phone or tablet.
 */
export const enterSends = (e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): boolean =>
  e.key === 'Enter' && !e.shiftKey && (!isTouch() || e.ctrlKey || e.metaKey);
