## [2026-12-13] build | Focus shows the image an agent reads; the CLI's image note is no user message

While a video export ran, its agent read screenshots (`assets/screens/*.png`, its own `npx remotion still` frames)
and Focus showed nothing under the Read line, but the CLI's note `[Image: original 2600x1839, displayed at …]` as a
**user bubble**, as if the person had typed it. It happened for every agent that reads an image.

- Recorded first: a real `claude` 2.1.333 stream-json session that Reads a PNG
  (`tools/fake-claude/fixtures/real-read-image.jsonl`, sanitized, image data cut). The note is its own `user`
  message flagged `isSynthetic: true`, after the message with the `tool_result`.
- The parser drops a CLI user text block that is the image note (`CLI_IMAGE_NOTE` in `@oide/protocol`) in an
  `isSynthetic` message or next to a `tool_result`; text the person typed is untouched. `buildRows` hides the note
  in transcripts stored before the fix (right after a tool result).
- New IPC `agents.readImage { agentId, toolUseId }`: main takes the path from that agent's own stored Read call, keeps
  it inside the agent's working folder (symlinks followed), image bytes only, at most 10 MB.
- Focus shows the image under a finished Read of a PNG/JPEG/GIF/WebP (a strip of thumbnails for "Read N files");
  `CaptureShot.tsx` became the shared loader taking a fetcher. The mock bridge answers it; `?video=demo` shows it.

Pages: [screen-focus](../pages/screen-focus.md#images-an-agent-reads), [security](../pages/security.md#images-an-agent-read).
No telemetry change: a failed `agents.readImage` is already counted by the IPC failure observer.
