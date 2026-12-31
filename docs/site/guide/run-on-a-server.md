# Run oIDE on a server

oIDE can run on a server and be used from a web browser. A team can share one instance. The setup is
one `docker compose up` behind a user name and password.

This is web mode. The desktop app is the same code with a different shell: the screens, agents and
git worktrees work the same way, and agents still run on the server with your own Claude Code CLI.

## Quick start

You need Docker with Compose 2.17 or later.

```sh
git clone https://github.com/frostlogic-ab/oIDE.git
cd oIDE
cp .env.example .env            # set OIDE_WEB_PASSWORD
docker compose up -d --build
```

Open `http://localhost:8080` and sign in with HTTP basic auth: the user is `oide` by default and the
password is `OIDE_WEB_PASSWORD`. The `web` container does not start while auth is on and the password
is empty.

Compose starts two services:

| Service | What it does |
| --- | --- |
| `web` | nginx. The only published port (8080). Asks for the user name and password and passes requests on to `oide`. |
| `oide` | The oIDE web server, with git, ripgrep and the Claude Code CLI. Reachable only through `web`. |

The Claude Code CLI is installed from npm, unmodified, when you build the image. The project does not
publish an image.

## First steps in the browser

The first browser tab that opens a new server gets **Set up oIDE**: [six steps](/guide/getting-started#the-first-start-setup) you can
each skip. Other tabs do not open it, but anyone can go on with it from the status bar or **Settings > Setup**. On a server, these are different:

1. **Agents.** The CLIs are on the server, not on your computer. **Sign in** opens a terminal in oIDE that runs the CLI there. The
   sign-in stays in the CLI's own folder in the home volume, and oIDE never reads it.
2. **More accounts, if you want them.** Each person can add their own Claude Code account, in the same step or later in
   Settings > Claude Code > Accounts, and pick the account for each agent in Spawn. See
   [Spawn](/guide/screens/spawn) and [Settings](/guide/screens/settings#claude-code).
3. **Voice** runs on the server. The microphone needs [HTTPS](#use-the-microphone-https); without it, choose **I'd rather type**.
4. **Vault.** It also needs HTTPS, unless you open oIDE on localhost: [Open the Vault over HTTPS](#open-the-vault-over-https).
5. **First project.** Clone or create it under `/workspace`.

Set your git identity once, in a terminal in oIDE:
`git config --global user.name "Your Name"` and `git config --global user.email you@example.com`.

The question about usage and crash reports is never asked on a server: web mode sends none.

Two Docker volumes keep your data: `oide-home` (the Claude Code sign-in, git and ssh config, and
oIDE's profile) and `oide-workspace` (`/workspace`, your projects).

## Settings

Set these in `.env` next to `docker-compose.yml`.

| Variable | Default | What it does |
| --- | --- | --- |
| `OIDE_WEB_AUTH` | `true` | HTTP basic auth on or off. When off, anyone who reaches the port controls oIDE. |
| `OIDE_WEB_USER` | `oide` | The basic auth user name. It cannot contain `:`. |
| `OIDE_WEB_PASSWORD` | empty | The basic auth password. Required while auth is on. Put it in single quotes if it contains `$`. |
| `OIDE_WEB_BIND` | `0.0.0.0` | The host address the port is published on. Use `127.0.0.1` to keep it local. |
| `OIDE_WEB_PORT` | `8080` | The host port. |
| `OIDE_WEB_ALLOWED_HOSTS` | empty | Comma-separated `host[:port]` names the browser may use, for example `oide.example.com,localhost:8080`. Other names get a 421 error. |
| `OIDE_WEB_BROWSE_ROOT` | `/workspace` | The folder the file and folder pickers cannot leave. `/` opens the whole container. |
| `OIDE_INSTALL_CLAUDE_CLI` | `true` | Build option: install the Claude Code CLI from npm. |
| `OIDE_CLAUDE_CLI_VERSION` | `latest` | Build option: the CLI version to install. |
| `OIDE_INSTALL_GH` | `false` | Build option: install the GitHub CLI, for pull requests. |
| `OIDE_INSTALL_CHROMIUM` | `true` | Build option: install Chromium (about 300 MB), to download a design as PNG or PDF and for [web pages in a research](#let-research-agents-open-web-pages). |
| `OIDE_WEB_CHROMIUM_SANDBOX` | `off` | Chromium's own sandbox. `on` needs [a changed Docker profile](#let-research-agents-open-web-pages). |

## Security

- Basic auth sends the password with every request. Over the internet, put HTTPS in front of the
  `web` service, with a proxy that terminates TLS and passes the `Host` header through.
- With `OIDE_WEB_AUTH=false`, anyone who reaches the port controls oIDE and can run commands in the
  container. With auth off and `OIDE_WEB_ALLOWED_HOSTS` empty, only `localhost`, `127.0.0.1` and
  `[::1]` are accepted as host names. Set `OIDE_WEB_ALLOWED_HOSTS` to reach oIDE from another machine.
- Anyone who signs in controls oIDE and can run commands in the container, as you can on your own
  computer. That includes the orchestrator and its **Bypass all permissions**: anyone who signs in can
  type to it and turn that on.
- The pickers stay inside `OIDE_WEB_BROWSE_ROOT` (`/workspace` by default). Setting it to `/` opens
  the home folder, which holds the Claude Code sign-in.
- Confirmations and pickers are answered in the browser. They guard against mistakes, not against a
  compromised browser page.

See also [Security model](/guide/security-model).

## One server, one profile

A server has one oIDE profile. Every browser tab is a window on it, as in the desktop app, so
everyone shares the same Wall, boards and artifacts. A dialog shows in every open tab and the first
answer wins. If no tab is open, or nobody answers within 15 minutes, the dialog is cancelled.

If the connection drops, a banner says so. The page never reloads by itself, so unsaved editor text
is kept. When the server restarts, the banner offers **Reload**.

## The orchestrator

Turn it on in **Settings > Orchestrator**, then click its button in the top bar and type, or
[talk to it](#use-the-microphone-https). A server has one
orchestrator, shared by every tab: everyone sees the same conversation and the same countdowns, and anyone
can press **Cancel** or **Now**. Keep a tab open while it works: with none, a step that needs a countdown is
refused. It starts again with the server and goes on with the same conversation.

It can speak its replies. In **Settings > Orchestrator > Speaking**, download the voice model (about 155 MB)
and leave **Speak replies** on. The model is stored and runs on the server, which sends the audio to your
browser. The tab you used last plays it. To stop it, press **Stop** or Esc twice; the bell in the status bar
pauses it for a while.

Browsers block sound until you click or press a key on the page. If a reply comes before that, oIDE says so:
read that reply in the orchestrator's panel, click anywhere, and the next one is spoken.

When it drives, it moves only the tab you asked in. After a click, key press or scroll in that tab, the
tab is yours and the request goes on in the background; press **Show me again** or **Stop** in the banner. Other tabs stay where they are. If you close the driven tab, the rest of
the request runs in the background, and your next request drives the tab you ask it in.

## Use the microphone (HTTPS)

You can talk to the orchestrator from the browser. Hold its button in the top bar, or `Ctrl+Space`, speak, and let
go to send. A tap on the shortcut starts listening and a pause sends; Esc drops what you said. The first time, press **Set up** on
**Set up voice** (about 315 MB, downloaded once to the server), and allow the microphone when the browser asks.

**On a phone or a tablet**, tap the microphone button beside the orchestrator's button in the top bar. It turns into a Stop button
while it listens. A pause sends what you said, and so do **Stop** and **Send**; **Cancel** drops it. The same button is in the
orchestrator's chat, also on a computer. If you go to another app or lock the phone while you speak, oIDE stops listening and
sends nothing. A phone needs oIDE at an https:// address:

**Browsers give the microphone only to pages on HTTPS or on localhost.** On an address like `http://my-server:8080`
a press says so. Typing and spoken replies still work there. You have two ways to get it:

- **Put HTTPS in front of oIDE.** With a domain name that points to the server, [Caddy](https://caddyserver.com) gets
  and renews the certificate itself. In `.env`, publish oIDE to the server itself only, and name your address:

  ```sh
  OIDE_WEB_BIND=127.0.0.1
  OIDE_WEB_ALLOWED_HOSTS=oide.example.com
  ```

  Run `docker compose up -d` again, and give Caddy this `Caddyfile`:

  ```
  oide.example.com {
    reverse_proxy 127.0.0.1:8080
  }
  ```

  Any other proxy works too. It must pass the `Host` header through and must not buffer responses.
- **Use an SSH tunnel**, if only you use the server: run `ssh -L 8080:localhost:8080 my-server` on your computer and
  open `http://localhost:8080`.

What to know:

- **Where your voice goes.** The browser sends what the microphone hears to your oIDE server while it listens. It is
  turned into text there, on the server's own model, and is not stored. With a [cloud voice](#use-a-cloud-voice) the server
  passes it on to the provider.
- **The wake word** ("Hey oIDE", off by default) keeps the microphone open. While it is on, its audio is streamed to
  the server all the time, from the tab you used last only.
- **One person talks at a time.** A press in another tab, also someone else's, takes the microphone over, and what you
  were saying is not sent. The tab says so.
- **A bad connection.** If the connection drops or is too slow while you speak, nothing is sent and oIDE says so. The
  same goes for a tab you close while you speak.
- **If you refused the microphone**, allow it again in the browser's settings for this site. On an
  iPhone that is the page menu in Safari's address bar › Website Settings › Microphone; in Chrome on Android it is the icon left of
  the address › Permissions.
- The shortcut works while the page has the focus: not from another app, and not with the focus inside a preview.

## Open the Vault over HTTPS

[The Vault](/guide/screens/vault) is oIDE's encrypted place for credentials. On a server it opens only over HTTPS or on localhost, because
your passphrase travels from your browser. On plain HTTP it refuses everything and says why. An SSH tunnel to
`http://localhost:8080`, as above, works as it is.

**It stays locked after each update, restart or reboot** until someone enters the passphrase. No setting unlocks it by itself, since what the server
can read, its agents can read. So unlock it right after an update: until then agents that need it wait, those of Autopilot
and schedules included.

**If another proxy ends HTTPS in front of the `web` service, pass the protocol on.** The nginx in `web` is then reached over plain
HTTP, and that is what it tells oIDE. In `docker/nginx/default.conf.template`, change

```nginx
proxy_set_header X-Forwarded-Proto $scheme;
```

to

```nginx
proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
```

and run `docker compose up -d --build`. Then:

- **Your proxy must set the header itself** and replace what the browser sent. Caddy does, with the `Caddyfile` above. In an nginx of
  your own, add `proxy_set_header X-Forwarded-Proto $scheme;` to the block that listens on 443. With two proxies in front, the header must say `https` for each.
- **Keep `OIDE_WEB_BIND=127.0.0.1`**, so that nobody gets past that proxy to the plain HTTP port.
- **Without Docker**, your proxy sends the header straight to oIDE. Without the header, oIDE takes the page for plain HTTP.

On a server you also enter the passphrase once in each browser tab before you can allow a request or change an entry there. It counts for
12 hours, until you close or reload the tab, or until the Vault is locked. Everyone who uses this oIDE shares the one Vault.

## Get notifications on your phone

The server can send notifications to a phone or computer, also while oIDE is closed there: that
[the Vault is locked, or an agent asks for access](/guide/screens/vault#alerts-on-your-phone).

1. **Open oIDE at an https:// address** on the phone. Browsers allow notifications only there or on localhost: see
   [HTTPS](#use-the-microphone-https).
2. **On an iPhone or iPad, add oIDE to the home screen first.** In Safari, tap **Share**, then **Add to Home Screen**. Open oIDE from
   its new icon and sign in there.
3. Go to **Settings > Notifications**, give the device a name, press **Turn on** and allow notifications.
4. Press **Send a test**.

What to know:

- **They travel through the push service of your browser's maker**, such as Google or Apple. Messages are encrypted, so it cannot read
  them; it sees when one is sent and to which device. They never name an agent, a project or an entry.
- **The server needs outgoing internet access** to that service.
- **The list of devices belongs to the server.** Everyone who signs in sees it and can remove a device, and an alert goes to every
  device in it that has **Vault alerts** on.
- **While notifications are paused** (the bell in the status bar; on a phone, **More > Status**) nothing is sent, and nothing is made up
  for later. At most 10 of one kind go out in an hour.
- **If you refused them**, allow them again: on an iPhone in the Settings app under **Notifications > oIDE**, in Chrome on Android with
  the icon left of the address > **Permissions**.
- A device that no longer takes notifications disappears from the list. Turn it on again there.

## Let research agents open web pages

A [research agent](/guide/screens/artifacts#research-with-an-agent) can search the web and read pages on any server. To also open pages that are
drawn by script (price tables, app interfaces), it needs a browser: Chromium, **with Chromium's own sandbox on**. The pages come from
strangers, and the sandbox keeps one that breaks out of the browser away from your server. Without it oIDE does not offer the browser to agents.

**In Docker** the image has Chromium, but the sandbox is off, because Docker's default rules (its seccomp profile) block what it needs. To turn it on:

1. Make a copy of Docker's own profile that also allows the three calls Chromium's sandbox makes. You need `curl` and `jq`:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/moby/profiles/main/seccomp/default.json \
     | jq '.syscalls += [{"names": ["clone", "setns", "unshare"], "action": "SCMP_ACT_ALLOW"}]' \
     > docker/seccomp-chromium.json
   ```

2. Create `docker-compose.override.yml` next to `docker-compose.yml`:

   ```yaml
   services:
     oide:
       security_opt:
         - seccomp=./docker/seccomp-chromium.json
   ```

3. Add `OIDE_WEB_CHROMIUM_SANDBOX=on` to `.env` and run `docker compose up -d`.

The profile counts for the whole container, so the commands your agents run may then make these calls too. Do not use `seccomp=unconfined` instead: that
switches off all of Docker's rules.

**Without Docker** the sandbox is on by default and oIDE uses the Chrome, Chromium or Edge it finds. If it is somewhere else, set `OIDE_WEB_CHROMIUM` to its
full path. Do not run oIDE as root: Chromium's sandbox does not start then.

**To check**, look in the server's log (`docker compose logs oide`) for "research agents can open web pages in Chromium". If a research says that Chromium
could not start its sandbox, the server still blocks it. On Ubuntu 23.10 and later, use Google Chrome from its own package: Ubuntu allows its sandbox, but not that of a
Chromium you unpacked yourself.

Agents reach only public websites this way, never your server or its network.

## Use a cloud voice

The orchestrator can also talk through OpenAI Realtime or Gemini Live, on your own API key. In **Settings > Orchestrator >
Voice mode**, pick one, paste the key and press **Save key**. Usage is billed to that key. You need the microphone, so
[HTTPS or localhost](#use-the-microphone-https).

- **Where your voice goes.** From your browser to your oIDE server, and from there to OpenAI or Google. The server must be
  able to reach them.
- **Where the key is kept.** In an encrypted file in the server's profile. It is never shown again. **Everyone who can sign in to
  this server talks on that key**, and so on your bill.
- **Save the key over HTTPS or on localhost.** The page sends it to the server. On plain HTTP others on the network could read
  it, and Settings warns you before you save.
- **Only the tab you talked in plays the answer.** If you close it, or its connection drops, the server ends the connection
  to the provider at once.
- **If the key is missing or refused**, oIDE says so and goes on with the server's own speech model.

## Not available in web mode

- Desktop notifications. A phone or computer can get [notifications from the server](#get-notifications-on-your-phone) instead.
- Reveal in file manager and Open logs folder.
- Dropping files other than images from your computer onto a prompt. Attach file picks a file on the server. For an image
  on your phone or computer, use **Photo from this device** beside it.
- Grid thumbnails of designs.
- Automatic updates. Rebuild the image to update.
- Telemetry and crash reports. Nothing is started, asked or sent.
- Loopback dev servers in the Browser preview extension. They would be your browser's localhost, not
  the server's.

Secrets are kept in an encrypted file in the server's profile instead of the OS keychain. Links
opened by the server itself open in your browser, and popup blockers often stop them. Links you click
work.

## Run without Docker

```sh
pnpm --filter @oide/desktop web
```

This builds the renderer and the server, and starts it on `http://127.0.0.1:8317`. It has no login of
its own: keep it on loopback, or put a proxy that asks for a login in front of it.

On Windows the pickers start at the home drive (`C:\`). Set `OIDE_WEB_BROWSE_ROOT` to use folders on
another drive. Network shares are never browsed or picked.

Details: [web-mode](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/web-mode.md) and
[ADR 0025](https://github.com/frostlogic-ab/oIDE/blob/main/docs/adr/0025-web-mode.md).
