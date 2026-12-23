import { VOICE_PRESS_LINES, type VoicePressedInput, type VoicePressFailure, type VoicePressOutcome, type VoicePressSource } from '@oide/protocol';

/**
 * What came of each press of push-to-talk (wiki voice-in.md › What came of a press). The window decides it and
 * reports it once (`voice.pressed`); a press of the global shortcut with no window open is found in main. One log line
 * per press, enums only: never what was said, an error's text or the microphone's name.
 *
 * A press in another app that cannot start listening also shows a desktop notification while no oIDE window has
 * focus: the pill that says why may be hidden behind that app.
 */
export interface PushToTalkOutcomesDeps {
  /** An oIDE window has focus. */
  focused(): boolean;
  /** Show a desktop notification, also while notifications are paused. */
  notify(title: string, body: string): void;
  track?(props: { source: VoicePressSource; outcome: VoicePressOutcome }): void;
  log(message: string): void;
}

export const NOT_LISTENING_TITLE = 'oIDE is not listening';

const SOURCE_NAMES: Record<VoicePressSource, string> = { key: 'key', button: 'button', global: 'global shortcut' };

export class PushToTalkOutcomes {
  constructor(private readonly d: PushToTalkOutcomesDeps) {}

  /** A window reports one press. */
  pressed(press: VoicePressedInput): void {
    this.settle(press.source, press.outcome);
  }

  /** The global shortcut was pressed and no window is open to listen. */
  noWindow(): void {
    this.settle('global', 'no-window');
  }

  private settle(source: VoicePressSource, outcome: VoicePressOutcome): void {
    this.d.log(`push to talk: pressed by ${SOURCE_NAMES[source]}, ${outcome}`);
    this.d.track?.({ source, outcome });
    if (source === 'global' && isFailure(outcome) && !this.d.focused()) this.d.notify(NOT_LISTENING_TITLE, VOICE_PRESS_LINES[outcome]);
  }
}

function isFailure(outcome: VoicePressOutcome): outcome is VoicePressFailure {
  return Object.hasOwn(VOICE_PRESS_LINES, outcome);
}
