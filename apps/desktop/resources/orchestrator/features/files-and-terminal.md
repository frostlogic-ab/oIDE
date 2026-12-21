---
id: files-and-terminal
title: Files, language servers, terminals, scripts and dependency versions
summary: The Files screen browses and edits main or any agent's worktree with language servers, search and replace and history; terminals and project scripts run commands; package.json shows newer npm versions.
areas: [files, lsp, terminal, scripts, deps]
screens: [files]
commands: [files.tree, files.read, files.write, files.create, files.rename, files.copy, files.delete, files.changes, files.discardChanges, files.history, files.editingAgents, files.mentionedIn, files.findByName, files.searchContent, files.replace, lsp.status, lsp.restart, lsp.install, lsp.definition, lsp.references, terminal.create, terminal.write, terminal.kill, terminal.runScript, scripts.list, deps.latest]
tools: [oide_invoke, agents_start]
stations: []
guide: [screens/files.md]
---

# Files, language servers, terminals, scripts and dependency versions

## What it is
The Files screen has one tree per project in scope, each with a checkout picker (main or any agent's worktree) and git colours for changed files; files an agent is changing carry its marker. One Monaco editor opens text files (auto save on by default), an image viewer and editor opens images, and a file's history, the agents editing it and the artifacts that mention it sit beside it. Language servers (TypeScript and JavaScript, CSS, HTML, JSON, YAML ship with oIDE; extensions add more) give hover, completions, definitions, references and diagnostics in trusted projects. Search and Replace work across a checkout. Run lists the project's scripts (package.json, Makefile, Cargo and others) and runs one in a terminal. In package.json, newer npm versions show inline, with a click-to-upgrade agent.

## When not to use it
- A code change of any size: start an agent in its own worktree (`agents_start`), which goes through review and the gate; direct edits in main skip all of that.
- Running tests or builds to learn the result: you cannot read a terminal's output (it streams to the window), so start an agent or let the gate's checks run.
- Editing project files yourself is the exception, for a small fix the person asked for.
- Upgrading dependencies by hand: the upgrade agent or a schedule does it on a branch.

## Needs and produces
Needs an open project (language servers need a trusted one, since they run repository code). Paths are checked to sit inside a known project or worktree. Writes produce changed files in that checkout; a write to a path that always needs a person reads "Change a protected file" in the countdown.

## Feeds and is fed by
Agents' worktrees feed the tree and markers; commits feed history; artifacts feed Mentioned in. Files feeds Spawn ("Ask an agent about this"), Review (the person's own edits) and Source control (uncommitted changes in main).

## Cost
No plan quota and no Max running slot (Settings › Agents › Max running, default 3, one limit across the computer), except the upgrade agent and agents you start. Dependency versions ask the public npm registry for package names only, and are off when Settings › Privacy › Show newer npm versions is off.

## How to drive it
- `files.tree`, `files.read`, `files.history`, `files.changes`, `files.editingAgents`, `files.mentionedIn`: read-only answers.
- `files.findByName`: fuzzy file names; `files.searchContent` results stream to the window, so show the person Files search rather than waiting on it.
- `files.write`, `files.create`, `files.rename`, `files.copy`, `files.delete`, `files.discardChanges`, `files.replace`: countdown first; name the file aloud.
- `lsp.definition`, `lsp.references` and the other lsp commands serve the editor; `lsp.status`, `lsp.restart` fix a stuck server; `lsp.install` types an install command in a shell (countdown).
- `scripts.list` then `terminal.runScript`: run a project script in a new terminal (countdown).
- `terminal.create`, `terminal.write` (countdown), `terminal.kill` (countdown): interactive shells for the person.
- `deps.latest`: newest published versions of package.json dependencies.
