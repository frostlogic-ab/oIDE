/**
 * Selections in the rendered plan (Focus › Plan, comment on the plan). A passage is stored as text
 * offsets into the plan's text nodes, in document order (what `Range.toString()` counts), so it can
 * be found again after the panel re-renders and painted with the CSS Custom Highlight API.
 */

/** Longest passage a comment quotes (the protocol allows 4000 characters). */
export const MAX_QUOTE = 4000;

export interface PlanSelection {
  quote: string;
  start: number;
  end: number;
}

/** Offset of a boundary point (node, offset) from the start of `root`'s text. */
function offsetOf(root: Node, node: Node, offset: number): number {
  const r = root.ownerDocument!.createRange();
  r.selectNodeContents(root);
  r.setEnd(node, offset);
  return r.toString().length;
}

/** Cap a quote at MAX_QUOTE characters (with an ellipsis), whitespace trimmed. */
export function capQuote(text: string): string {
  const t = text.trim();
  return t.length > MAX_QUOTE ? `${t.slice(0, MAX_QUOTE - 1).trimEnd()}…` : t;
}

/**
 * The part of `range` inside `root` as a passage, or null when it is collapsed, outside `root`, or
 * only whitespace. A selection that runs past `root` is clipped to it.
 */
export function passageOf(root: Node, range: Range): PlanSelection | null {
  if (range.collapsed || !range.intersectsNode(root)) return null;
  const r = range.cloneRange();
  if (!root.contains(r.startContainer)) r.setStart(root, 0);
  if (!root.contains(r.endContainer)) r.setEnd(root, root.childNodes.length);
  const quote = capQuote(r.toString());
  if (!quote) return null;
  const start = offsetOf(root, r.startContainer, r.startOffset);
  const end = offsetOf(root, r.endContainer, r.endOffset);
  return end > start ? { quote, start, end } : null;
}

/** A Range over text offsets [start, end) of `root`, or null when the text is shorter now. */
export function rangeAt(root: Node, start: number, end: number): Range | null {
  if (end <= start) return null;
  const doc = root.ownerDocument!;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const r = doc.createRange();
  let at = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const len = node.nodeValue?.length ?? 0;
    if (!started && start < at + len) {
      r.setStart(node, start - at);
      started = true;
    }
    if (started && end <= at + len) {
      r.setEnd(node, end - at);
      return r;
    }
    at += len;
  }
  return null;
}
