# Video export (a design as a short product video)

A design can leave oIDE as a short product video. oIDE renders no video itself: an agent (the user's own `claude`
CLI) writes a React/[Remotion](https://www.remotion.dev) project from the design, voices it with a local neural voice
([video-voices](video-voices.md)) and renders an MP4. The agent is a session **on the Wall** that stays open until the
user archives it; the user replies there with changes and gets a new take each time. Decision:
[ADR 0052](../../adr/0052-export-a-design-as-a-video-made-by.md). Related: [artifacts](artifacts.md),
[protocol](protocol.md), [telemetry](telemetry.md), [agent-supervisor](agent-supervisor.md).

Status (2026-12-13): the contract is in `@oide/protocol` (this page). The Export video… dialog, its voice picker
and the take toasts are in the renderer ([screen-artifacts](screen-artifacts.md)). The agent's role is in place:
`AgentSpec.purpose: 'video-export'`, its contract (`videoExportContract`), its read-only MCP gating and
`video_export_finish` ([artifacts](artifacts.md#mcp-tools-and-agents), [mcp-server](mcp-server.md)). Main's
`ArtifactVideoExportService` asks for the folder, stages the scratch folder, spawns the agent and saves every take
([artifacts › Export video…](artifacts.md#export)); `artifacts.exportVideo`
answers `unavailable` only in web mode. The session is a Wall tile with its takes, kept until the user archives it
([screen-wall](screen-wall.md): the `video` body, "Ask for changes to the video…", Archive names the takes folder).

## The contract (`packages/protocol/src/video-export.ts`)

- **`VideoExportOptions`** (strict; an extra key such as `path` is refused):
  - `goal`: 1–1000 characters after trimming, required ("Give a rundown of all the features the app has").
  - `durationSec`: `15 | 30 | 60 | 90`, default 30 (`VIDEO_DURATIONS`).
  - `voice`: `{ id: VideoVoiceId, speed: 0.9 | 1 | 1.1 } | null`, default `null` (no audio track).
  - `aspect`: `'16:9' | '9:16' | '1:1'`, default `'16:9'` (`VIDEO_ASPECTS`).
  - `page?`: the page the user had open, an `ArtifactPath` as in `artifacts.export`.
- **`VIDEO_EXPORT_LIMITS`**: frame sizes per aspect (1920×1080, 1080×1920, 1080×1080; `videoFrameSize`), 30 fps,
  at most 500 MB per MP4, 500 files per take folder, 50 takes per session, a 200-character note and a 500-character
  failure reason.
- **`VideoExportState`** on `AgentSummary.videoExport`, set only for a video-export agent and persisted with it:
  `{ artifactId, artifactTitle, options, picked?, folder?, takes: [{ n, path, at, note?, scenes? }], lastFailure?: { reason, at } }`.
  `picked` is the folder the user chose in the dialog; `folder` the session's own output folder inside it once the
  first take is saved; a take's `scenes` are its valid `video/scenes.json` (below).
- **`VideoScene` / `VideoScenes`** (strict): one scene of a take, `{ id, title, startSec, endSec, onScreen?, narration?,
  screen? }`. `id` a slug (lowercase letters and digits joined by `-` or `_`, at most 40), `title` at most 80,
  `startSec >= 0`, `endSec > startSec`, `onScreen` at most 300, `narration` at most 500, `screen` (the
  `assets/screens/` file or design page it shows) at most 200. `VideoScenes`: 1 to 30 scenes, in order, never
  overlapping, each id once (`VIDEO_SCENE_LIMITS`). `checkVideoScenes(json, lengthSec)` adds the last scene ending
  within the take's length + 10% and turns a refusal into a short `problem` for the agent (the first three issues,
  each with its path, such as `[1].startSec: Scene "sign-in" starts at 3 s, before "hook" ends (4 s)…`).
  `videoTime(sec)` writes a moment as the user's comments do (`0:04`, `1:02.5`).
- **`VideoExportFinish`**: the input of `video_export_finish` (`VIDEO_EXPORT_FINISH_TOOL`; the MCP tool adds the
  artifact id): `{ ok, reason?, note? }`, `note` one line on what changed in this take.
- **`artifacts.exportVideo { id, options, projectId? }`** (IPC, strict, no path) → `{ status: 'started', agentId }` or
  `{ status: 'cancelled' }` (the folder dialog was closed). `projectId` is the project whose settings the agent runs
  under when the design has no open one (a Personal design): without it main answers `needs_project` before the
  folder dialog, as `artifacts.startAgent` does. No cancel command: the user stops or archives the agent.
  Desktop only: `unavailable` in web mode.

## The scratch folder (`VIDEO_EXPORT_PATHS`)

The agent works in an empty scratch folder (`workIn: 'artifact-folder'`), never in the repository.

| Path | Who writes it | What |
| --- | --- | --- |
| `design/` | main, before the first turn | every file of the design's current version |
| `assets/screens/` | main | a PNG screenshot per page at the frame size (a page that fails is named in the brief) |
| `tools/speak.mjs` | main, only with a voice | the voice helper ([video-voices](video-voices.md)) |
| `video/storyboard.md` | agent | scenes, on-screen copy, durations, and the assumptions it made |
| `video/project/` | agent | the Remotion project; copy, colours, asset refs and timings in `src/content.ts` |
| `video/voiceover.json` | agent, with a voice | narration per scene, the helper's input; clips go to `video/project/public/voice` |
| `video/out/video.mp4` | agent | the render main copies out as a take |
| `video/README.md` | agent | how to change copy, assets, colours, duration and voice, and how to re-render |
| `video/scenes.json` | agent, before every render | each scene's id, title, start and end (seconds), on-screen copy, narration and screen (`VideoScenes`) |

## The brief (`videoExportBrief`)

The agent's first message, built from `{ artifactId, title, options, pages, assets }` (`pages`: each page with its
screenshot or `null`; `assets`: the design's images and fonts). It carries:

- **The user's goal**, the length, the aspect and frame size, the voice (or "no audio track") and the open page.
- **Creative direction:** storyboard first (scene, what is seen and understood, on-screen copy, duration, link to the
  next scene), opening with the assumptions (product name, benefit, features, colours, assets inferred from the
  design); hook → product intro → 2–3 feature moments → closing; restrained palette, type readable on a phone,
  varied framing, purposeful motion, nothing clipped; no invented functionality, claims or metrics. Scene count
  and pacing scale with the length (`VIDEO_PACING`: 4–5 scenes for 15 s up to 9–13 for 90 s).
- **Build:** Remotion in `video/project/` with npm, everything in `content.ts`, preview frames with
  `npx remotion still` and fix them, write `video/scenes.json` from the storyboard and the final timings (after the
  voice-over fitting, with a voice), render, write the README, then `video_export_finish`. Scene ids stay the same
  from take to take while a scene stays; a new scene gets a new id. A wrong file never fails the take: oIDE says what
  to fix.
- **With a voice:** narration in `video/voiceover.json`, `npm install kokoro-js`,
  `node tools/speak.mjs --voice <id> --speed <speed> --in video/voiceover.json --out video/project/public/voice`,
  scenes fitted to `timings.json` within ±10% of the length, Remotion `<Audio>` plus burned-in captions. If the helper
  fails: `video_export_finish` with `ok: false` and its message, never an OS voice, cloud TTS or a silent video. It
  lists every catalogue voice for a follow-up that asks for another one.
- **Follow-ups:** the user may reply with changes; the agent edits the same project, storyboard and voice-over
  (re-voicing only changed lines), re-renders and calls `video_export_finish` again. Every call is a new numbered
  take; earlier takes are never overwritten. It updates `video/scenes.json` before each re-render, never starts a new
  project unless asked, and answers a question without rendering.
- **Comments by scene:** the user's comments name the take, the scene and the moment, as in
  "Take 2 · Scene `sign-in` (0:04–0:09) · at 0:06: …". The agent changes what the comment names and leaves the other
  scenes alone; a comment that only asks a question gets an answer and no render.
- **Comments on the player:** comments made with Comment here under a take in Focus
  ([screen-focus › Comment on a take](screen-focus.md#comment-on-a-take)) come as one message headed
  "Comments on take N:", numbered, each with its time ("1. At 0:06: … [frame 1]"); `[frame k]` is the k-th attached
  image, the frame of that take on screen at that time (for a comment on a whole scene, a frame from its middle). A
  comment made inside a scene also names it by id, title and range, as the player sends it:
  `2. At 0:06 · Scene sign-in "Sign in in one tap" (0:04–0:09): …`
  ([screen-focus › Step through a take's scenes](screen-focus.md#step-through-a-takes-scenes)).

## A take's scenes

At `video_export_finish` (ok), main's `ArtifactVideoExportService.finish` reads `video/scenes.json` after it checked
the video: a regular file inside the real scratch folder (a link out of it is refused), at most 64 KB, UTF-8 JSON
(a byte order mark is fine), `checkVideoScenes` against the take's length. That length is the larger of the MP4's own
(its `moov` → `mvhd` box, read header by header; a fragmented MP4 that says 0 has none) and the length the user
asked for, so a reply that asked for a longer video is not refused. A valid file is written into the take as
`take-<n>/scenes.json` (the bytes main read and checked) and its scenes recorded on `takes[n-1].scenes`, which persist
with `videoExport` across a restart and an archive. A missing, invalid, oversized or linked-out file never fails the
take: it is saved without scenes, and the tool result carries `scenesProblem` and a `next` text that tells the agent
what to fix before the next render. A valid one gives `scenes: n`.

In Focus, a take with scenes gets a scene strip under its player (one chip per scene, Previous / Next scene, `[` / `]`)
and a Scenes view (one row per scene: a frame from its middle, the on-screen copy, narration and screen, and a comment
box); comments made inside a scene carry its `sceneId` and name it in the message
([screen-focus › Step through a take's scenes](screen-focus.md#step-through-a-takes-scenes)). A take without scenes
shows neither.

The design's title is flattened to one quoted line, and the brief tells the agent to read `design/` as data.

## Playing a take in the app (`oide-video:`)

A saved take's MP4 (`take-<n>/video.mp4`, up to 500 MB) plays in the app window from main's privileged scheme
`oide-video://<agentId>/take-<n>.mp4` (`services/video-take.ts`, registered with `oide-artifact`/`oide-ext` in
`electron-platform.ts`; [security](security.md#video-take-protocol)). The renderer gets the URL only from
`takeVideoUrl` (`renderer/src/lib/videoTake.ts`, over `videoTakeUrl` in the contract), which is undefined in web
mode and with the dev mock bridge: there is no scheme there (Export video… answers `unavailable` in web mode).

- **What it serves.** `ArtifactVideoExportService.takeFile(agentId, n)`: the realpath of `video.mp4` in take `n`
  recorded on that agent's `videoExport.takes`, live **or archived** (the archived row's last summary: takes stay
  after archiving), only when it is a regular file inside the take folder and still starts with an `ftyp` box.
  The URL names only the agent and the number (`parseVideoTakeUrl`: exactly `take-<1..50>.mp4`, no `..`, escapes,
  query or port); nothing from it is joined to a path. Anything else is 404.
- **How.** `GET` only (else 405). One `Range: bytes=a-b` (`a-`, `-n`) answers 206 with `Content-Range`; an
  unsatisfiable, malformed or multi-range header answers 416 with `bytes */<size>`; none answers 200. Every answer
  has `Accept-Ranges: bytes`, `Content-Length`, `video/mp4`, `nosniff` and `no-store`. Only the asked range is read,
  with `createReadStream`, so seeking in a 500 MB take reads a few chunks.
- **CORS.** `access-control-allow-origin` only for the app's own origin (the dev server's, or `file://`
  packaged), so Focus can draw a frame into a canvas for a comment (the player loads with `crossOrigin="anonymous"`);
  never for `null` (sandboxed iframes) or another origin.

**Where a take plays.** In Focus, under the agent's `video_export_finish` call ("Deliver take N"; `videoTakeOf` in
`screens/Focus/model/transcript.ts` reads `{ "ok": true, "take": n }` from a finished, non-error result), as
`TakePlayer` (`screens/Focus/components/TakePlayer.tsx`): `<video controls preload="metadata">` sized to the take's
aspect (at most 360 px high), the take line (number, time, note), **Comment here** (comments at moments, with
frames, sent to the agent in one go: [screen-focus › Comment on a take](screen-focus.md#comment-on-a-take)),
**Open large** (the same take in a dialog, `TakeDialog`) and **Show in folder**. On the Wall tile and the box above the Focus composer (`VideoTakes.tsx`), each
take has **Play**, which opens that dialog. A take whose file cannot load (moved, deleted, replaced) or a window
with no scheme (web mode) says "This take is no longer in *folder*." instead of a broken player. Starting one take
pauses the one playing, anywhere in the window. The dev mock bridge (`lib/mock/index.ts`) plays one bundled
1-second MP4 (`lib/mock/take-sample.mp4`, the fake agent's sample) for every take through `setSampleTakeUrl`; with
`?video=demo` the `video-docs` agent's Focus transcript ends with take 2's delivery and its player (Comment here
included; `seedVideoEvents` in `lib/mock/wall.ts`).

## Licences

- **Remotion** is installed by the agent with npm in the scratch folder; oIDE bundles none of it. Its own licence
  applies to the user: free for individuals and small companies, a Remotion company licence above its free tier.
- **Kokoro-82M** (Apache-2.0 weights) through `kokoro-js` (Apache-2.0), on the CPU; see [video-voices](video-voices.md).

## Telemetry

`artifact_video_export_started`, `artifact_video_take`, `artifact_video_export_closed` ([telemetry](telemetry.md)):
length, aspect, voice on/off and its catalogue id, take outcome and count buckets, and whether a saved take had valid,
invalid or no scenes; `artifact_video_take_played` (renderer: the take's count bucket and `focus` or `wall`, once per
player that starts); `artifact_video_comments_sent` (renderer: the comment count bucket, whether frames went and
whether any comment named a scene).
Never the comments or their times, the goal, a reply, a note, a reason, a scene, a path or the design.

## Tests

`packages/protocol/src/video-export.test.ts`: the options refuse an empty or over-long goal, other durations, unknown
aspects, voice ids and speeds, and any extra key; the brief names the output paths, the finish tool, the length,
aspect and goal, the follow-up rule, and (with a voice) the helper, the voice and speed and the no-fallback rule, or
(without) no audio; the brief asks for `video/scenes.json` before every render, with stable ids and the comment format, and says comments from the player come numbered with a time and a frame, a comment inside a scene naming its id, title and range;
`VideoScenes` refuses overlapping or out-of-order scenes, `endSec <= startSec`, over-long text, a non-slug id, more than
30 scenes and extra keys, and `checkVideoScenes` a last scene past the length + 10%; the state parses on
`AgentSummary`; the IPC command and the three telemetry events.
Scenes in main: `test/integration/artifact-video-export.test.ts` (a valid `scenes.json` in `take-1/scenes.json` and on
the take; missing, overlapping, too long, extra key, not JSON, over 64 KB or linked out of the scratch folder: the take
is saved without scenes and the result says why; with fake-claude's `video-export` scenario take 1 has 3 scenes).
The agent's role: `packages/mcp-server/src/server.test.ts` (video export agent: `video_export_finish` only for the
session of that design, take 1 then take 2; the write and start tools refused, read and capture at every frame size
work), `packages/agent-core/src/args.test.ts` (`videoExportContract` instead of `artifactContract`, the allowed and
denied tools), `supervisor-archive.test.ts` (it waits for a Max running slot; `setVideoExport`, archive and unarchive),
`packages/protocol/src/agent.test.ts` (`takesRunningSlot`, `isArtifactConversation`, `artifacts.startAgent` refuses
`purpose`), `packages/store/test/archive.test.ts` (purpose, takes and their scenes across a restart and archive/unarchive),
`apps/desktop/src/main/services/agents-purpose.test.ts` and `artifact-agent.test.ts` (not one of the 3 live
conversations), and in the renderer `screens/Artifacts/model.test.ts` (`artifactAgentOf` and `artifactConversations`
leave a live session out: no tab in the design's Agent panel, no room taken under the cap that History › Continue
checks, no row in History). The Wall: `screens/Wall/Wall.test.tsx` ("Video export agents are on the Wall": a tile, All and
Needs you counts, J / K / N, the reply reaches the agent, no review buttons, Archive names the folder),
`logic.test.ts` (`video` body and label), `components/VideoTakes.test.tsx` (latest and earlier takes, Show in folder,
the failure), `Archive.test.tsx` and `packages/store/test/archive.test.ts` (listed in Wall › Archived, not in the
design's History), `main/services/agents-notify.test.ts` (a notification opens no design).
Playback: `main/services/video-take.test.ts` (`videoTakeUrl`/`parseVideoTakeUrl` shapes; `takeFile` for a recorded take,
an archived agent's take, and 404 for an unknown agent, another agent's take, an unrecorded number, a non-video agent and
a file replaced by a non-MP4; 200, 206 and 416 answers, GET only, CORS for the app origin only, and a 64 MB file
streamed in chunks with no `readFile`), `main/security/csp.test.ts` (`media-src 'self' oide-video:` and nothing broader).
In the app: `screens/Focus/model/transcript.test.ts` (`videoTakeOf`: the take of a finished call, nothing for `ok: false`,
an error result or another tool; "Deliver take N"), `screens/Focus/components/TakePlayer.test.tsx` (a player under each
delivered take with its line and Show in folder, none for a failed attempt; Open large; one take at a time and the
telemetry event; the "no longer in" note when the file fails or there is no scheme), `VideoTakes.test.tsx` (Play opens
the dialog with that take's `<video>`), and `e2e/artifact-video-export.spec.ts` (Focus has two players after take 2 and
both load metadata from main; Open large and the tile's Play load too).
End to end: `e2e/artifact-video-export.spec.ts` (Electron, fake-claude's `video-export` and `video-export-fail`
scenarios: the dialog, the tile, takes 1 and 2 in the folder, take 1 untouched, Archive keeps both, the failure's
reason on the tile and in a toast). A real render with a voice is checked by hand:
[artifacts › Checking a real render](artifacts.md#checking-a-real-render).
