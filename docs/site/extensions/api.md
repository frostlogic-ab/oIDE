# Host API

Host code is an ES module named by `oide.main`. It exports `activate(ctx)` and, optionally,
`deactivate()`. oIDE runs it in a **separate process per extension** and builds `ctx` there; every
call crosses a message channel to oIDE's main process, which checks it against your manifest and the
projects your extension is enabled for.

The types are in [`@oide/extension-api`](https://github.com/frostlogic-ab/oIDE/tree/main/packages/extension-api)
(no runtime dependencies).

## Getting the types

::: warning Not on npm yet
`@oide/extension-api` is **not published to npm**, and the npm scope `@oide` belongs to an unrelated
maintainer: do not `npm install @oide/extension-api`, because whatever that name resolves to is not
this project. The package will be published under a scope the project controls; the name is still
an open question. Until then, either:

- copy [`packages/extension-api/src/index.ts`](https://github.com/frostlogic-ab/oIDE/blob/main/packages/extension-api/src/index.ts)
  into your extension (it is types plus `API_VERSION` and `defineExtension`), or
- work inside a clone of the oIDE repo and depend on it as a workspace package
  (`"@oide/extension-api": "workspace:*"`), as the built-in extensions do.

oIDE does not provide this package to extensions at runtime: use type-only imports (or JSDoc), or
bundle `defineExtension` into your `dist/` code.
:::

```ts
import { defineExtension } from '@oide/extension-api';

export default defineExtension({
  async activate(ctx) {
    ctx.log.info('activated by', ctx.activationEvent);
  },
});
```

In plain JavaScript, use a JSDoc type instead:

```js
/** @param {import('@oide/extension-api').ExtensionContext} ctx */
export function activate(ctx) {}
export function deactivate() {}
```

Both shapes work: named `activate` / `deactivate` exports, or a default export with those methods.

## Exports

| Export | What it is |
| --- | --- |
| `API_VERSION` | `'1.1.0'`. Declare a range for it in `oide.engine`: `^1.0.0` still loads, `^1.1.0` when you need `ctx.projects`, `ctx.menus`, `ctx.status`, `ctx.ui` or `storagePath`. |
| `defineExtension(module)` | Identity helper that types your module. |
| `ExtensionContext`, `ExtensionModule` | The types below. |
| `CommandsApi`, `SettingsApi`, `AgentsApi`, `ProjectsApi`, `PanelsApi`, `MenusApi`, `ArtifactsApi`, `StatusApi`, `UiApi`, `Logger` | The parts of `ctx`. |
| `AgentInfo`, `AgentStatus`, `AgentEventInfo`, `ProjectInfo`, `ProjectFilesChange`, `ArtifactContent`, `StatusUpdate`, `StatusAction`, `ConfirmOptions`, `ExtensionInfo` | Data types. |
| `Disposable`, `CommandHandler`, `SettingValue`, `ActivationEvent` | Helper types. |

## `ExtensionContext`

| Member | Type | Meaning |
| --- | --- | --- |
| `extension` | `{ name, version, path, storagePath }` | Your package; `path` is its absolute folder. `storagePath` (1.1.0) is a writable folder for your own files. |
| `activationEvent` | string | The event that started you (`onStartup`, `onAgentSpawn`, `onCommand:<id>`). |
| `commands` | `CommandsApi` | Command handlers. |
| `settings` | `SettingsApi` | Your settings and secrets. |
| `agents` | `AgentsApi` | Agents in projects where you are enabled. |
| `projects` | `ProjectsApi` | Projects where you are enabled, and changes to their files (1.1.0). |
| `panels` | `PanelsApi` | Your panels. |
| `menus` | `MenusApi` | Which of your project menu items show (since `1.1.0`). |
| `artifacts` | `ArtifactsApi` | Read local artifacts. |
| `ui` | `UiApi` | Ask the person, or open a page in their browser (since `1.1.0`). |
| `status` | `StatusApi` | Show what you are doing, its progress and errors (since `1.1.0`). |
| `log` | `Logger` | `debug`, `info`, `warn`, `error` into oIDE's log. |
| `subscriptions` | `Disposable[]` | Push disposables here; oIDE disposes them on deactivate. |

### `ctx.commands`

```ts
register(id: string, handler: (...args: unknown[]) => unknown | Promise<unknown>): Disposable
```

The handler's return value goes back to the caller. Commands listed in `contributes.commands` show
in Ctrl/Cmd+K (run with no arguments). A command call times out after 15 seconds; that
clock stands still while a [`ctx.ui.confirm`](#ctx-ui) dialog of your extension is open.

### `ctx.settings`

```ts
get<T extends string | number | boolean | null>(key: string): Promise<T | undefined>
set(key: string, value: string | number | boolean | null): Promise<void>
```

- Values are namespaced to your extension; you cannot read another extension's settings.
- `get` returns the stored value, else the manifest `default`, else `undefined`.
- `set` checks the value against the declared `type`. `null` removes the value.
- Keys declared with `secret: true` are stored in the OS keychain. When the keychain is unavailable
  oIDE refuses to store them.

### `ctx.agents`

```ts
list(filter?: { projectId?: string }): Promise<AgentInfo[]>
onEvent(listener: (event: AgentEventInfo) => void): Disposable
postMessage(agentId: string, text: string): Promise<void>
```

Only agents in projects where your extension is enabled are visible. `AgentInfo` is
`{ id, projectId, title, status, model, branch?, worktreePath? }`; `status` is one of `queued`,
`starting`, `running`, `needs-permission`, `has-question`, `turn-ended` (its turn ended without
submitting work or asking anything), `waiting-on-job` (the same, while a command it started still
runs in the background), `ready-for-review`, `paused`, `stopped`, `rate-limited`, `error`,
`done`. Events are oIDE's normalized agent events
(`{ agentId, type, seq, ts, ... }` with types such as `init`, `assistant-text`, `tool-use`,
`tool-result`, `status`). `postMessage` sends a user message to the agent, as if typed in its tile;
use it sparingly and only in response to the user.

### `ctx.projects`

Since API 1.1.0.

```ts
list(): Promise<{ id, name, path, trusted }[]>
onChange(listener: (projects: ProjectInfo[]) => void): Disposable
onFilesChanged(listener: (change: { projectId: string; paths: string[] | null }) => void): Disposable
```

Only projects where your extension is enabled are visible.

- `list` includes projects the user has not trusted, with `trusted: false`. Do not run anything from
  an untrusted project's files.
- `onChange` fires when a project was added, removed or trusted, or your extension was turned on or
  off for one. The listener gets the new list.
- `onFilesChanged` reports changes in a project's main checkout, in batches about half a second apart.
  `paths` are relative to the project's `path` with `/` separators on every OS, and include deleted
  files. `paths: null` means too many changed to list (over 1,000), or the file watcher lost track: look
  at the whole project again. Agents' worktrees, `.git`, `node_modules` and untrusted projects send
  nothing. Files you write into the project are reported to you too, so do not answer every change
  with a write.

```js
export async function activate(ctx) {
  const sync = (p) => ctx.log.info('syncing', p.name);
  ctx.subscriptions.push(
    ctx.projects.onChange((projects) => projects.filter((p) => p.trusted).forEach(sync)),
    ctx.projects.onFilesChanged(({ projectId, paths }) => ctx.log.info(projectId, paths ?? 'many files')),
  );
  (await ctx.projects.list()).filter((p) => p.trusted).forEach(sync);
}
```

### `ctx.extension.storagePath`

A folder in oIDE's user data for this extension only: caches, indexes, downloaded files. It exists when
`activate` runs, survives updates and is deleted when the extension is uninstalled. Keep secrets in
[`ctx.settings`](#ctx-settings) instead.

### `ctx.panels`

```ts
open(panelId: string, options?: { agentId?: string; projectId?: string }): Promise<void>
postMessage(panelId: string, data: unknown): Promise<void>
onMessage(panelId: string, listener: (data: unknown) => void): Disposable
```

Panel ids are checked against your manifest. `open` shows the panel as a tab in Focus's inspector
for the given agent (or the agent already in Focus) when its `location` is `inspector`, otherwise as a
full screen. `postMessage` reaches every loaded frame of that panel (messages are queued until the
frame loads). A message from a panel starts stopped host code first. See
[Panels](/extensions/contributions#panels).

### `ctx.menus`

Since API `1.1.0`: declare `"engine": "^1.1.0"` when you use it.

```ts
setProjectState(projectId: string, state: string): Promise<void>
```

Says what state a project is in, for `contributes.menus` entries with `when`. Rejects when your extension is off for the
project or the name is malformed. See [Menus](/extensions/contributions#items-that-depend-on-the-project).

### `ctx.artifacts`

```ts
read(id: string): Promise<{ id, title, kind, content, version? }>
```

Artifacts of projects where you are enabled, and personal artifacts that belong to no project.

### `ctx.ui`

Since API `1.1.0`: declare `"engine": "^1.1.0"` when you use it.

```ts
confirm(options: {
  title: string;        // at most 80 characters
  message: string;      // at most 300 characters, one line
  detail?: string;      // at most 2000 characters and 20 lines
  confirmLabel: string; // at most 30 characters
  danger?: boolean;     // a warning icon
}): Promise<boolean>
openExternal(url: string): Promise<void>
```

Ask before you install a program, download something large or delete data:

```js
ctx.commands.register('spanner.install', async () => {
  const ok = await ctx.ui.confirm({
    title: 'Install Spanner tools',
    message: 'Download and install the Spanner tools (120 MB)?',
    detail: 'From https://example.dev/spanner\nLicence: Apache-2.0',
    confirmLabel: 'Install',
  });
  if (!ok) return { message: 'Nothing was installed.' };
  // ...
});
```

- oIDE shows the question in a native dialog. Only the person can answer it, not a panel or an agent.
- The dialog always names your extension and its package. Your text comes after that.
- `true` means the person pressed `confirmLabel`. Cancel, Escape, or no dialog to show gives `false`.
- A field that is missing or too long rejects; oIDE never shortens your text. Control characters show as
  visible escapes such as `\n`. Only `detail` may have line breaks.
- macOS does not show `title`, so put the whole question in `message`.
- One dialog per extension is open at a time. A second question waits for the first.
- When your extension is turned off or its host code stops, the answer is dropped.
- Ask from a command, not from `activate`: activation must still finish within 15 seconds.

`openExternal` opens an `https:` page in the system browser, for example a licence or a download page. It
rejects any other scheme and URLs with a user name or password. When oIDE itself runs in a browser, only
the sites on oIDE's own list open; others reject.

### `ctx.status`

Since API `1.1.0`: declare `"engine": "^1.1.0"` when you use it.

```ts
set(status: {
  projectId?: string;   // without it: your overall status
  state: 'working' | 'ok' | 'attention' | 'error';
  text: string;         // at most 200 characters
  detail?: string;      // at most 2000 characters
  progress?: number;    // 0 to 1
  actions?: { command: string; title: string }[]; // at most 3; title at most 40 characters
}): Promise<void>
clear(projectId?: string): Promise<void>
```

Use it for work that outlasts a command's 15 seconds, such as a download or indexing:

```js
await ctx.status.set({ projectId, state: 'working', text: 'Indexing', progress: 0.4 });
// ...
await ctx.status.set({
  projectId,
  state: 'error',
  text: 'Indexing failed',
  detail: 'The disk is full. Free some space, then try again.',
  actions: [{ command: 'spanner.index', title: 'Try again' }],
});
```

- **Where it shows.** All of it is in **Settings › Extensions**, under your extension's name. A project's
  status also puts an icon on its row in the Projects sidebar, except for `ok`.
- **Errors.** When a status turns to `error`, or its error text changes, the person gets one toast with your
  first action. Setting the same error again shows nothing new.
- **One status per project.** `set` replaces the last one for that project, or the overall one.
- **Progress** shows as a bar while the state is `working`. oIDE rounds it to whole percents.
- **Actions** are your own commands. For a project's status the command gets
  `{ projectId, projectPath, projectName }`; otherwise it gets no argument. It can return `{ message, url }`
  for a toast, or nothing when it sets a new status.
- `set` rejects when a field is missing or too long, when a command is not yours, and for a project where
  your extension is off.
- **Statuses are not saved.** They go when your extension is turned off, its host code stops or the project is
  removed. After a crash `working` ones go. Set them again in `activate`.
- When your host code keeps crashing or cannot start, oIDE replaces them with an error and a **Restart** button.

## Lifecycle

- The host process starts on the first matching activation event and stays up while oIDE runs.
- `onStartup` fires when oIDE starts and when your extension is turned on (or updated) while oIDE runs.
  Turning it on for a second project does not restart it; `ctx.projects.onChange` tells you.
- If it crashes, oIDE restarts it with exponential backoff (500 ms up to 30 s) and gives up after 5
  crashes in 2 minutes; the extension then shows as failed, with a **Restart** button, in
  **Settings › Extensions**.
- On uninstall, disable or quit, oIDE calls `deactivate()` and disposes `ctx.subscriptions`.
- The process gets an allow-listed environment, not oIDE's full environment, and never Claude
  credentials.

## Limits

Extensions cannot read other extensions' secrets or settings, or agents, events, file changes and artifacts of
projects where they are not enabled. They are **not sandboxed** beyond that: see
[Capabilities and consent](/extensions/capabilities).
