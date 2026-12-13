# ADR 0052: Export a design as a video made by an agent

- Status: accepted
- Date: 2026-12-12
- Departs from: the build brief (agents change code in a project's worktree, and oIDE brings no third-party
  tools to them) and ADR 0017's amendment of 2026-12-07 (artifact agents live in the artifact's Agent panel, off
  the Wall). Builds on ADR 0017 (artifact agents in a scratch folder), ADR 0024 (Max running), ADR 0025 (web
  mode), ADR 0010 (archive, never delete) and ADR 0011 (telemetry).

## Context
A design should be able to leave oIDE as a short product video: a rundown of the features, a launch teaser.
oIDE has no video renderer and should not grow one. The user's own `claude` CLI can write a React video with
Remotion from the design's files and screenshots, voice it, and render an MP4, if it is given a scratch folder,
a good brief and a way to hand the result back.

A video is rarely right the first time. The user watches a take and wants changes ("slower intro, drop the
pricing scene"). Starting over for every change would throw away the storyboard, the project and the voice-over,
and cost a full render from nothing. The session has to stay open so the user can come back to it, and every
take the user already has must stay as it is.

Two rules stand in the way. The build brief's agents work on code in a worktree and never install tools oIDE did
not bring. ADR 0017's 2026-12-07 amendment took artifact agents off the Wall: they are chats about a design,
found in its Agent panel.

## Decision
- **An agent makes the video.** `artifacts.exportVideo { id, options }` (desktop) asks for an output folder in the
  native folder dialog, then starts the user's own `claude` CLI with `videoExportBrief(...)` as its first message
  (`packages/protocol/src/video-export.ts`). oIDE renders nothing itself.
- **It works in an empty scratch folder** (`workIn: 'artifact-folder'`, ADR 0017 Decision 2), never in the repo:
  no branch, no commits, no `submit_for_review`. Main writes the design's files (`design/`), screenshots at the
  video's frame size (`assets/screens/`) and, with a voice, `tools/speak.mjs` there first. The agent reads the
  design but never writes it.
- **It is the one artifact-bound agent that lives on the Wall**, not in the design's Agent panel: an exception
  to ADR 0017's 2026-12-07 amendment ("Not on the Wall"). A video session is a long, iterative job the user comes
  back to over hours, alongside other work, not a chat about the design; the Wall is where such work is found,
  triaged and archived. It counts toward Max running (ADR 0024) like any Wall agent, because a render is heavy,
  and it does not use one of the design's three live conversations.
- **It stays until the user archives it.** oIDE never archives it on its own: not when a turn ends without a
  take, not after a take, not when it stops or errors. The user stops or archives it on the Wall; there is no
  separate cancel command.
- **Every delivery is a new numbered take.** Each `video_export_finish` with `ok: true` copies the take into a new
  `take-<n>/` folder inside the session's own folder (in the folder the user picked), at most 50 per session.
  Nothing the user already has is overwritten, and archiving the agent deletes no take. A reply with changes
  edits the same project and renders the next take; the brief says so.
- **The agent installs its tools with npm in that folder:** Remotion (with the headless Chrome it fetches) and
  `kokoro-js`. oIDE bundles none of them; it ships only the voice samples the picker plays and `speak.mjs`
  (details in [video-voices.md](../wiki/pages/video-voices.md)).
- **Remotion's own licence applies to the user.** Remotion is free for individuals and small companies;
  companies above its free tier need a Remotion company licence. oIDE does not bundle or license Remotion; the
  export dialog and the wiki say so.
- **The voice is local.** Kokoro-82M (Apache-2.0 weights) runs on the user's CPU through `kokoro-js`. There is no
  cloud text-to-speech, no API key and no direct call to any model API (CLAUDE.md hard rule 4); the model weights
  download once from Hugging Face. If the voice fails, the take fails: the agent never falls back to an OS voice
  or a silent video.
- **The takes are copied to a folder the user picks in a native dialog**; the renderer never gives a path (the
  input is strict).
- **Desktop only.** In web mode (ADR 0025) `artifacts.exportVideo` answers `unavailable`: there is no folder
  dialog of this computer from a server, and a render belongs on the machine that runs the agent.
- **Telemetry** (ADR 0011): `artifact_video_export_started` (length, aspect, voice on/off and its catalogue id),
  `artifact_video_take` (saved or failed, the take's count bucket) and `artifact_video_export_closed` (takes, on
  archive). Never the goal, a reply, a note, a reason, a path or the design.

## Consequences
- A design can leave oIDE as an MP4 with a voice-over, and the user iterates on it in plain words without
  starting over. Every take, and the Remotion project it came from, stays in the user's folder.
- The Wall shows one kind of artifact-bound agent. The renderer's `onWall` and the store's archived list must let
  a video-export agent (`purpose: 'video-export'`, `AgentSummary.videoExport`) through while other artifact agents
  stay in their Agent panel.
- The agent runs third-party code from npm in its scratch folder (Remotion, kokoro-js, a headless Chrome) under the
  user's permission settings. That is the same trust as any agent that runs `npm install`, but now oIDE asks for
  it; the brief and the contract keep it to that folder.
- A first render needs the network (npm, Chrome, the voice model) and a few minutes; later takes reuse the
  installed project.
- Companies above Remotion's free tier must buy a Remotion licence to use the feature; oIDE cannot check that.
- The shared contract lives in `@oide/protocol` (`VideoExportOptions`, `VIDEO_EXPORT_LIMITS`, `VideoExportState`,
  `videoExportBrief`, `VideoExportFinish`); the main service, the MCP tool, the dialog and the Wall tile build on it.

## Amendment 2026-12-13: playing a take in the app

To preview a take in Focus, main serves a saved take's MP4 on a new privileged scheme,
`oide-video://<agentId>/take-<n>.mp4`, and the app window's CSP gains `media-src oide-video:`. The URL only names an
agent and a take number; main serves `video.mp4` of a take recorded on that agent (live or archived) after `realpath`
and an MP4 check, with Range requests, streamed. A `data:` or `blob:` URL of up to 500 MB was not an option. Details:
wiki [security](../wiki/pages/security.md#video-take-protocol) and [video-export](../wiki/pages/video-export.md).
