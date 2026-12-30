---
id: projects
title: Projects: open, create, clone, trust and scope
summary: Getting a git repository into oIDE (open, new repository, clone, init git in a folder), trusting it, removing it, and the project scope the screens share.
areas: [projects, scope]
screens: [wall, source-control, files, artifacts]
commands: [projects.list, projects.open, projects.create, projects.clone, projects.cancelClone, projects.githubRepos, projects.initFolder, projects.trust, projects.remove, projects.delete, scope.get, scope.set, checks.forProject, settings.get, setup.get]
tools: [oide_invoke, ui_open, project_status]
stations: [project]
guide: [getting-started.md, using-oide.md]
---

# Projects: open, create, clone, trust and scope

## What it is
A project is a git repository open in oIDE. Every agent, board, check and landing rule hangs off one. The New project dialog has three ways in: **Open folder** (a repository on this computer; a plain folder can get git and a first commit), **Clone repository** (an https or ssh URL, owner/repo, or one of the person's GitHub repositories through their signed-in `gh`), and **New repository** (a name and a location: git init on main and a first commit, with a README or empty). Opened and cloned projects ask whether the person trusts them; a repository oIDE just created is trusted. The **scope** (All projects or one project) is shared by the Wall, Source control, Files, Artifacts and the Autopilot screen.

## When not to use it
- A design, doc or whiteboard with no code yet: an artifact needs no repository; create the project when there is something to build.
- Scoping is only a view: to hide a project, set the scope; do not remove it.
- Remove and delete moves the folder to the trash; it is rarely what the person means.

## Needs and produces
Folder access is the person's: a new folder can only be opened through the folder picker they click (SEC-08). So `projects.open` runs only with the path of a project already open; for a new folder, ask the person to use Open folder (drive mode can take them there). `projects.create` and `projects.clone` accept a location the person picked this session or the folder that holds an open project. Without git installed every way in fails with `git_missing`: the person installs git and tries again, no restart needed. Git needs the person's name and email set; oIDE never invents an identity. Cloning uses the person's own git sign-in and never asks for passwords. Produces an open project, with a first commit so agents have a base to branch from.

## Feeds and is fed by
A project feeds everything else: agents, boards and Autopilot, checks and the gate, landing, Files and terminals. Trust is Autopilot's Project station and gates the project's own setup, allow rules, MCP servers, extensions, schedules and language servers.

## Cost
No plan quota and no Max running slot (Settings › Agents › Max running, default 3, one limit across the computer). A clone takes as long as git needs; one clone runs at a time.

## How to drive it
- `projects.list`: every open project.
- `projects.create`: a new repository (opened and trusted).
- `projects.githubRepos` then `projects.clone`: clone and open (asks for trust); `projects.cancelClone` stops it.
- `projects.initFolder`: git init in a plain folder the person picked this session.
- `projects.open`: only with an already open project's path.
- `projects.trust`: trusting runs the countdown; say what trust turns on first.
- `projects.remove`: forget it (folder kept); `projects.delete` needs the name the person types. Both run the countdown.
- `scope.get` / `scope.set`: the shared scope.
- `ui_open` with target settings, anchor `project-setup` and the projectId shows the project's setup list: which of trust, dependencies, checks, landing and board are left before Autopilot can work there. A project that was just added opens on it.
- "Make this project ready for Autopilot": read `project_status` and `checks.forProject`, then do only the parts that are missing, in this order, and open the list so the person can follow:
  1. Trust: `projects.trust`, after you said what it turns on. The other parts need it.
  2. Dependencies: a lockfile or a setup command is enough. With neither, ask for the command (verification-gate has how to save it).
  3. Checks: the project's typecheck, lint, test and build scripts, saved and accepted in one go; the person confirms every command (verification-gate).
  4. How work lands: a project that `settings.get` with the path 'agents.landing.mode' does not list has no choice yet. Offer what `answers.land` in `setup.get` says, or ask (landing-and-merge).
  5. A board with a queue: a new board has one (board).
  Say what is ready then, and that Autopilot is still off: switching it on is the person's next yes (autopilot).
- `ui_open` on the wall screen shows the Projects sidebar; `project_status` tells where a project stands.
