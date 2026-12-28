## [2026-12-28] build | One offer to download a voice at a time in the orchestrator

On a phone a countdown could stand under two offers to download a voice. Now there is one at a time:

- While the orchestrator's panel is open and has "Set up voice", the voice pill drops its own offer
  (`usePanelOffersVoice`). The next line that cannot be spoken without that offer brings it back.
- oIDE's own spoken lines (a countdown, a question in a dialog) offer no download with Speak replies off
  (`say(line, 'oide')`). The orchestrator's own `say` still does.

`phone-orchestrator.spec.ts` checks both, and that "Set up voice" is gone while the keyboard is open. Pages:
[voice out](../pages/voice-out.md), [voice in](../pages/voice-in.md), [phone](../pages/phone.md).
