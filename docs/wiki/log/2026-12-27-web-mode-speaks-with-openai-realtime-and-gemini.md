## [2026-12-27] build | Web mode speaks with OpenAI Realtime and Gemini Live

The orchestrator's cloud voices work in web mode ([realtime voice](../pages/realtime-voice.md#in-web-mode), ADR 0059 amendment
2026-12-27). The server already could hold the connection; what was missing was where its sound goes and what Settings says.

- `realtime.event` goes only to the tab, or the desktop window, that opened the voice session (`MainContext.activeTab`, the new
  `windowOf`). Before, two desktop windows both played it. The provider's connection closes with that tab or window.
- The browser's one audio output is shared by spoken replies and the cloud voice, so one input turns on both.
- The key's text names the server's encrypted file and who uses it; over plain HTTP not on localhost Settings warns before it
  is saved ([web mode](../pages/web-mode.md#the-cloud-voice), [Settings](../pages/screen-settings.md)).

Tested with a fake provider and two tabs. No provider was tried with a real key in a browser: see the manual checklist.
