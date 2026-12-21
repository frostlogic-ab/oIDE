---
id: artifact-folders-and-import
title: Artifact folders, locations and import
summary: Organise the artifact library in folders, move artifacts between the repository and Personal, and bring in claude.ai links, Figma frames, pasted content or files.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.folders, artifacts.folderCreate, artifacts.folderRename, artifacts.folderMove, artifacts.folderContents, artifacts.folderDelete, artifacts.place, artifacts.move, artifacts.commit, artifacts.importLink, artifacts.figmaConnector, artifacts.refresh, artifacts.cancelRetrieval, artifacts.import, artifacts.importFiles]
tools: [artifacts_list, artifacts_create, agent_read, oide_invoke]
stations: []
guide: [screens/artifacts.md]
---

# Artifact folders, locations and import

## What it is
Folders are the person's own organisation of the artifact library (up to 8 deep), kept in oIDE's database only, never
in the artifact or in git, and shared across every project scope. Location is separate: an artifact lives in its
project's repository (shared once committed) or in Personal (this computer only), and can move either way keeping its
id, versions and card links. Import brings in work made elsewhere: a claude.ai artifact link or a Figma frame link is
retrieved by an ordinary agent on the person's own CLI (oIDE never downloads it or calls Figma); Figma needs the
Figma connector in Claude Code and always makes a design. Pasted content and picked files import directly. A linked
artifact keeps its link, so Update retrieves it again as the next version.

## When not to use it
- Starting something new: create a blank doc, design, whiteboard or board instead of importing.
- Expecting a sync: an import is a copy; nothing updates on its own.
- A claude.ai chat link: refused; the person must copy the artifact's own link. Today many claude.ai artifact links
  fail because the CLI has no tool that reads them; then suggest downloading the files and importing them.
- Files the person has not picked: the orchestrator cannot import them; the person picks or drops them.

## Needs and produces
A link import needs a project for the agent. It creates the artifact empty, then fills it when the agent finishes,
or marks it failed with the agent's reason. Moving to the repository needs a project and waits while an agent works
on the artifact; the folder then needs a commit.

## Feeds and is fed by
Imports feed doc, design and whiteboard work; a Figma frame becomes a design with its screenshot and variables.
Folders organise everything else; a design or doc handed over from a research record is filed in the record's
folder, and a research record started from a board lands beside it.

## Cost
Folders and moves cost nothing. A retrieval agent is a normal Wall agent: it takes a Max running slot, queues behind
Max running, asks for permissions, and uses plan quota.

## How to drive it
- `artifacts.folders`, `artifacts.folderCreate`, `artifacts.folderRename`, `artifacts.folderMove`: the folder tree.
- `artifacts.place`: file artifacts into a folder (null for the top).
- `artifacts.folderContents` then `artifacts.folderDelete`: see what a delete removes, then delete (countdown).
- `artifacts.move`: repository or Personal (countdown); `artifacts.commit` only when the person asks.
- `artifacts.figmaConnector`: check the CLI has a Figma connector before a Figma import.
- `artifacts.importLink`: start a retrieval from a link; `artifacts.refresh` updates or retries; `artifacts.cancelRetrieval` stops it.
- `artifacts.import`: store content the person pasted; `artifacts.importFiles`: only files the person picked.
- `artifacts_list` shows each artifact's folder; `artifacts_create` can file a new one in a folder.
