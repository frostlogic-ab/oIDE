import { comboFromEvent, normalizeCombo, type OrchestratorSettings, type VoiceEvent } from '@oide/protocol';

/**
 * Push-to-talk while an iframe of an oIDE window (a design preview, an extension panel) has the keyboard focus (ADR
 * 0060, wiki voice-in.md). Its keys go to the iframe, so the window's own listener never sees them, and the global
 * shortcut is off because the window has focus. Main sees every key first (`before-input-event`) and tells the window.
 * The iframe is never asked: its content is untrusted and must not be able to open the microphone.
 *
 * The key-down is NOT prevented, on purpose. After a prevented key-down Chromium drops every key-up up to the next
 * key-down before `before-input-event` sees it, so the release would never come and the microphone would stay open.
 * The shortcut's own key-up is prevented instead: that is what would click a focused button (Space).
 */

/** What is read of Electron's `Input` (`before-input-event`). */
export interface FrameKeyInput {
  type: string;
  key: string;
  code: string;
  isAutoRepeat: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export type FrameKeyKind = Extract<VoiceEvent['kind'], 'press' | 'release' | 'cancel'>;

export interface FrameKeyAction {
  /** Keep the key from the iframe (`preventDefault`). */
  prevent: boolean;
  /** Tell this window, and no other. */
  send?: FrameKeyKind;
}

const NOTHING: FrameKeyAction = { prevent: false };
const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta']);

/** One per window. */
export class PushToTalkFrame {
  /** A press was sent and its release was not. */
  private held = false;
  /** The physical key of the shortcut while it is down: its key-up stays from the iframe, also after the release. */
  private downCode: string | undefined;

  constructor(private readonly isMac: boolean) {}

  /** `inFrame`: a child frame, not the window's own page, has the keyboard focus. */
  onInput(input: FrameKeyInput, settings: Pick<OrchestratorSettings, 'enabled' | 'pushToTalk'>, inFrame: boolean): FrameKeyAction {
    if (input.type === 'keyDown') return this.onKeyDown(input, settings, inFrame);
    if (input.type === 'keyUp') return this.onKeyUp(input, inFrame);
    return NOTHING;
  }

  /** The window lost focus: the key-up goes to another app, so the hold ends here. */
  onBlur(): FrameKeyKind | undefined {
    this.downCode = undefined;
    return this.release();
  }

  private onKeyDown(input: FrameKeyInput, settings: Pick<OrchestratorSettings, 'enabled' | 'pushToTalk'>, inFrame: boolean): FrameKeyAction {
    // A new press of the key: whatever was remembered of the last one is over (macOS sends no key-up under Cmd).
    if (!input.isAutoRepeat && input.code === this.downCode) this.downCode = undefined;
    // With the focus in the page, the window handles its keys itself.
    if (!inFrame || !settings.enabled) return NOTHING;
    if (input.key === 'Escape') return input.isAutoRepeat ? NOTHING : { prevent: false, send: 'cancel' };
    const combo = comboFromEvent({ key: input.key, ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta });
    if (combo !== normalizeCombo(settings.pushToTalk, this.isMac)) return NOTHING;
    this.downCode = input.code;
    if (input.isAutoRepeat) return NOTHING;
    this.held = true;
    return { prevent: false, send: 'press' };
  }

  private onKeyUp(input: FrameKeyInput, inFrame: boolean): FrameKeyAction {
    const own = this.downCode !== undefined && input.code === this.downCode;
    if (own) this.downCode = undefined;
    const send = own || MODIFIER_KEYS.has(input.key) ? this.release() : undefined;
    return { prevent: own && inFrame, ...(send ? { send } : {}) };
  }

  private release(): 'release' | undefined {
    if (!this.held) return undefined;
    this.held = false;
    return 'release';
  }
}
