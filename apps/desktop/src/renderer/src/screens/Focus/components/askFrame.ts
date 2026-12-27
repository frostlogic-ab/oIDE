/** The frame of the card above the message field (`AskCard`), shared with the permission and question forms inside it. */
const FRAME = 'flex flex-col gap-2 px-3.5 py-[13px] border rounded-xl';

export const ASK_FRAME = {
  /** Waits for an answer. */
  warn: `${FRAME} border-warn-line bg-warn-bg`,
  /** Stopped with an error. */
  bad: `${FRAME} border-bad-line bg-bad-bg`,
  /** Finished work. */
  review: `${FRAME} border-review-line bg-review-bg`,
  /** Submitted work that oIDE is still checking. */
  plain: `${FRAME} border-line-3 bg-card`,
} as const;

export const ASK_TITLE = 'm-0 text-[13px] leading-[1.4] font-semibold text-ink';
export const ASK_TEXT = 'm-0 text-[12px] leading-[1.45] text-ink-2 [overflow-wrap:anywhere]';
export const ASK_ACTIONS = 'mt-[3px] flex items-center gap-1.5 flex-wrap';
