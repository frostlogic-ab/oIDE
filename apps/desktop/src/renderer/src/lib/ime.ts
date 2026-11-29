/**
 * True while an input method (Japanese, Chinese, Korean…) is composing text. The Enter (or Escape)
 * that commits or cancels a candidate arrives as an ordinary keydown with `isComposing` set
 * (Chromium on macOS), or as key code 229: it belongs to the input method, so it must not send a
 * message, run a command or close a bar.
 */
export function isImeComposing(e: { nativeEvent: { isComposing?: boolean; keyCode?: number } }): boolean {
  return e.nativeEvent.isComposing === true || e.nativeEvent.keyCode === 229;
}
