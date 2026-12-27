## [2026-12-27] build | The web server runs the speech and voice helpers in Node child processes

On the desktop Whisper and Kokoro run in Electron utility processes. The web server had no counterpart, so its engines
would have loaded inside the server, where a native crash stops every agent. Now:

- `nodeSttHelper` and `nodeTtsHelper` fork the same workers with `child_process.fork` (`main/voice/node-helper.ts`), with
  a two-variable environment. The server build writes `out/server/stt-worker.js` and `tts-worker.js`.
- A helper ended by a signal has no exit code; the engines now name the signal in the error and the log.
- `loadSherpa` says in one line why the engine cannot load, instead of the module's list of paths.
- The Docker image installs `sherpa-onnx-node` at the lockfile's version, with the prebuild for its architecture.

Voice itself is still unavailable in the browser. No telemetry change: web mode sends none. Pages:
[web-mode](../pages/web-mode.md), [voice-in](../pages/voice-in.md), [voice-out](../pages/voice-out.md).
