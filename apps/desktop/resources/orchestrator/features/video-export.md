---
id: video-export
title: Video export of a design
summary: An agent on the Wall turns a design into a short Remotion product video with an optional local voice-over, one numbered take per request.
areas: [artifacts]
screens: [artifacts, wall]
commands: [artifacts.exportVideo, artifacts.revealExport]
tools: [agent_send, agent_read, agents_list, oide_invoke]
stations: []
guide: []
---

# Video export of a design

## What it is
Export video… (the last Export item of a design, desktop only) starts a video export session: an agent, running on
the person's own CLI, that writes a Remotion project from the design, renders an MP4 on this computer and saves it as
take 1 in a folder the person picks. The options are a goal (what the video should show), a length of 15, 30, 60 or
90 seconds, a format (16:9, 9:16 or 1:1) and an optional voice-over: one of ten English voices of the open-source
Kokoro model, run locally (no cloud speech, no key), at a slower, normal or faster pace. The session stays on the
Wall; each reply with a change makes a new take beside the earlier ones, which are never touched. Best for a product
demo or launch clip of a finished design.

## When not to use it
- A still image or a PDF of the design: the design's ordinary Export (see design).
- A doc, whiteboard, board, or a design with no files: not offered.
- Web mode: unavailable.
- When the person wants it fast: a take installs Remotion with npm and renders, which takes minutes; the first one
  with a voice also downloads the voice model (about 90 MB).

## Needs and produces
Needs a design with files, and a project to run under (the design's own, else one you name; otherwise
`needs_project`). The person must choose the output folder in a native dialog; closing it starts nothing. The agent
may ask for permission to run npm and render commands. Each take folder holds the video, a storyboard, a README on
how to change and re-render it, and the Remotion project.

## Feeds and is fed by
Fed by a design (its saved version and a screenshot of each page). Feeds nothing inside oIDE; the takes are files
for the person.

## Cost
Unlike other artifact agents it takes a Max running slot and queues behind Max running, because a render is long and
heavy. Every turn uses plan quota. Several sessions of one design can run at once, which multiplies the cost. The
session ends only when the person archives it; archiving keeps the takes on disk.

## How to drive it
- `artifacts.exportVideo` (design id, options with goal, durationSec, aspect, voice or null, optional page; optional
  projectId): opens the folder dialog for the person, then answers the agent id, or cancelled. Drive mode only: say what
  to choose, then run it with mode "drive"; in the background it is refused.
- `agent_send` to that agent: ask for a change ("use the George voice, shorter ending"); it makes the next take.
- `agent_read`: progress, a pending permission, or why a take failed.
- `agents_list` (`all: true` for one whose turn ended): find a video session.
- `artifacts.revealExport` with a take's path: show it in the file manager.
