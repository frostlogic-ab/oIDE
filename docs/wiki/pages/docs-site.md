# Docs site and home page

The public site at `getoide.com` (GitHub Pages custom domain, `docs/site/public/CNAME`): a marketing home page plus the user guide, the
extension author guide, the security model and the FAQ. VitePress 2 in `docs/site/`, built and
deployed by `.github/workflows/docs.yml` ([packaging](packaging.md)). Commands: `pnpm docs:dev`,
`pnpm docs:build`, `pnpm docs:preview`.
Source design: the "oIDE Website" artifact (`.oide/artifacts/oide-website/`), since version 27 a
single page, `Full.dc.html` (since version 33 with a second stylesheet, `hero.css`, for the film; since version 42 with a third,
`voice.css`, for the voice hero). The page follows version 42.
Version 42 is copied to [raw/design/website-2026-12-23/](../raw/design/website-2026-12-23/), version 36 to
[raw/design/website-2026-12-08/](../raw/design/website-2026-12-08/), version 29 to
[raw/design/website-2026-12-02/](../raw/design/website-2026-12-02/), version 28 to
[raw/design/website-2026-12-01/](../raw/design/website-2026-12-01/). The copy before that, split into parts (Main, Direct, Features and More top to bottom; Phone is Main at
390 px), is in [raw/design/website-2026-11-27/](../raw/design/website-2026-11-27/). The first version
of the design, before the "Developer Cowork" copy, is in [raw/design/website/](../raw/design/website/).

The page is positioned as a **Developer Cowork**: one workspace for you and your coding agents. The
sections follow the loop Plan, Direct, Review, then Autopilot (the board runs the loop itself). Since
artifact version 37 no section of its own explains the loop: the hero label, the FAQ and the footer
carry the name. Keep new copy in that frame.

## How it is put together

| File | Role |
| --- | --- |
| `docs/site/index.md` | Only frontmatter: `layout: landing`, title and description. The copy lives in `Landing.vue`. |
| `.vitepress/theme/index.ts` | Extends the default theme, swaps in `Layout.vue`, imports the self-hosted fonts and `custom.css`. |
| `.vitepress/theme/Layout.vue` | `layout: landing` gets `Landing.vue`; every other page gets `DefaultTheme.Layout`, with the brand lockup in its `nav-bar-title-after` slot (`siteTitle: false` in `config.ts`). |
| `.vitepress/theme/Landing.vue` | The home page from the design: nav, hero (`#voice`: the label, headline, lede, download split button and Product Hunt badge beside the voice circle and its captions, then three facts), tour (`#tour`: the 10-second film stage with its four chapters and clock), Plan (artifacts), Direct (the wall, focus view), Review (source control, with no intro of its own), Autopilot (the line, the board on Autopilot, the gate, three facts), Extend (marketplace, custom tools), Teams, How it works, Compare, Download (with the Docker card), Open source, FAQ, close, footer. |
| `.vitepress/theme/site.css` | The design's `site.css`, loaded as `<style scoped>` by `Landing.vue` so its generic class names (`.link`, `.btn`, `.wrap`) cannot reach VitePress's own components. |
| `.vitepress/theme/hero.css` | The design's `hero.css`: the tour film (stage, scenes, keyframes `k1`…) and its chapters. Every selector is prefixed with `.hx` and the file is loaded as a second `<style scoped>`, so its generic names (`.spin`, `.st`, `.cp`, `.msg`, `.toast`) reach neither the rest of the home page (`.mock-rows .st`) nor the docs. |
| `.vitepress/theme/voice.css` | The design's `voice.css`: the voice hero (dark tokens, grid, circle, captions, keyframes), plus the site's Pause button. Loaded as a third `<style scoped>`. |
| `.vitepress/theme/custom.css` | Global: VitePress variables restyled to the design's tokens for doc pages, Archivo headings, the home page's light tokens and the `on-dark` / `on-light` switch. |
| `docs/site/public/shots/` | The design's screenshots (wall, tiles, spawn, focus, source control, review, marketplace, add custom, artifacts, models, status bar). |

## Decisions

- **A shorter page** (artifact versions 37 and 42). The Developer Cowork section (`#cowork`, four
  doors) and seven blocks are gone: Boards in Plan, Spawn and Files in Direct, the intro and the
  diff-comments block in Review, the Governor (with the readiness drawing) in Autopilot, and Models
  (with the status bar picture) in Extend. Their arrays, click-event values and CSS rules went with
  them, `.feat.split.rev` included: every split block now has its text on the left. Review starts
  with Source control, so `.wrap>.feat:first-child` drops that block's top margin. The pictures stay
  in `public/shots/`, the folder of design screenshots.
- **Boards** have no block of their own in Plan since version 42 (they had one from version 13). The
  page shows a board in the hero film and in the Autopilot section, a CSS drawing (`kanban`), and the
  FAQ explains what a board is.
- **Several Claude subscriptions.** The How it works node, the
  "You also need Claude Code" note and the FAQ say an agent can run on any of the user's signed-in
  subscriptions (see the accounts service in `apps/desktop/src/main/services/accounts.ts`).
- **Teams on a server** (artifact version 16). A Teams section (`#team`, in the nav), a Docker
  card under the desktop downloads (`#dl-docker`, also in every download menu), a compare row and a
  FAQ entry present [web mode](web-mode.md): Docker Compose behind nginx basic auth, one shared oIDE
  in the browser, each teammate on their own Claude Code account ([claude-accounts](claude-accounts.md)).
  The copy command is `docker compose up -d --build` in a clone (no published image), and the copy
  never says oIDE pools or picks plans by itself. The accounts picture is a CSS drawing (`accounts`).
  The guide page `guide/run-on-a-server.md` holds the details.
- **Source control and Max running.** Source control has a tick for rebase or merge on a diverged
  main. Since the ADR 0024 amendment (2026-12-10) Max running is one limit for the whole computer:
  the site's FAQ, guides and contributing page say so. The Files block on the image tools and on
  files opened from outside projects ([screen-files](screen-files.md),
  [file-associations](file-associations.md)) left the page with version 42.
- **Claude Code and Antigravity** (artifact version 19, after ADR 0030 and #128). The hero, How it works ("Your agent CLI", "Anthropic or Google"),
  the "You also need Claude Code or Antigravity" note, the compare row ("your own plan"), the FAQ
  (a "Which coding agents does oIDE run?" entry; API key, credentials and "made by" answers) and the
  legal line name both CLIs. Several-subscriptions copy stays Claude-only, since accounts are per
  Claude Code sign-in. The Teams section, its FAQ and compare row keep the site's own wording (each
  teammate's Claude Code account, never "pooled" plans), which differs from the design's.
- **Autopilot and Codex** (artifact version 29, the 1.0 release). An Autopilot section (`#autopilot`,
  in the nav and the footer) shows the six-station line with a
  card travelling along the rail (`line`, `.line`; the animation stops under reduced motion), a
  CSS drawing of a board on Autopilot (`kanban`, `.kb-cols`), the verification gate (`gate`) and
  three facts on what Autopilot never does by itself. Stations 04 (the reviewer agent), 05 and 06 are drawn as
  optional (dashed), since all three are off by default. The copy follows [autopilot](autopilot.md) and
  [verification](verification.md). Codex joins Claude Code and Antigravity wherever the copy names
  the CLIs (`codex`, "Anthropic, OpenAI or Google", Codex 0.172 or later in "You also need",
  OpenAI in the legal line); presets stay Claude Code only. Two compare rows (three CLIs side by
  side; a board that starts agents and verifies their work) and two Autopilot FAQ entries were added.
  Since artifact version 36 the Autopilot and Download section labels
  read just "Autopilot" and "Download" (no "1.0"). Extend is now plain and Teams
  `alt`. The Teams compare row keeps the site's "each teammate's Claude plan" wording.
- **The voice hero** (artifact version 42). The first section is `<section class="hero voice" id="voice">`:
  the headline "Orchestrate with voice" and the download call to action (same `track` events and
  places as before) beside `.voice-fig`, the app's [orchestrator](orchestrator.md) circle drawn large. One 16-second loop
  goes through its four looks (Ready, Listening, Thinking, Speaking), and the caption under the circle changes with
  it. Three facts follow (hold a key, say "cancel", speech stays on the computer by default); keep them true to
  the app. The hero is a dark stage in both themes: `.site .voice` sets its own dark tokens, and
  `voice.css` overrides the `on-dark` / `on-light` switch of `custom.css` so light mode shows the dark
  Product Hunt badge too. The circle and captions pause together (`.voice-fig.is-paused`) while they are out of view,
  in a hidden tab, or after the Pause/Play `<button>` (`.voice-pp`, not in the design; WCAG 2.2.2). The button sits
  beside `.voice-fig`, not in it, because assistive technology ignores controls inside `role="img"`. Under
  `prefers-reduced-motion: reduce` the circle rests on the Ready look and the button is hidden.
  The hero's download menu opens rightwards at every width: with no system detected the button is narrower than
  the menu, so check menu changes with an Android user agent too.
- **The tour film** (artifact versions 33 to 36; the hero until version 42 moved it down). The film is in
  `<section class="sec alt hx" id="tour">`, right below the hero: the label "From design to merge", the
  heading "Plan it with an agent. Watch the board ship it." and a paragraph.
  Below it the `.hx-stage.v-film` stage plays a 10-second loop in a 1120:630 app window: a design
  agent drafts the Invite teammates wireframe (scene A), the design becomes six stories on a board,
  and Autopilot takes each card through its agent, the checks, a reviewer agent, a PR and a merge
  (scene B). The four `ol.chap` chapters fill their bars and the clock counts in step; hovering the
  stage pauses all of it (`animation-play-state`). A Pause/Play `<button>` (`.hx-pp`, `aria-pressed`,
  inline stroke icon) under the clock's "10-second tour" caption does the same for keyboard and touch
  (WCAG 2.2.2); it is not in the design, which only had "hover to pause". The film also pauses
  (`.hx-stage.is-paused`) while an `IntersectionObserver` sees the stage out of view or
  `document.hidden` is true, and resumes on its own unless the visitor pressed Pause
  (`usePausable` in `Landing.vue`, shared with the voice circle). The pause rule is `!important` because the keyframe rules' `animation` shorthands reset the play state, which had
  left hover pausing only the clock and a few spinners. Hover pauses only under `(hover: hover)`:
  a tap leaves `:hover` stuck on touch screens, which kept the film paused after Play. Everything inside the stage is sized in
  `--u` = 1/1120 of the stage width (`cqw`, `container-type: inline-size`), so it scales down to
  phone widths. The stage is a dark app window in both themes; the text around it uses the theme
  variables. Under `prefers-reduced-motion: reduce` every element rests on its static style, which
  is the film's last frame (the finished board with "Board complete · 6 of 6 stories shipped"), and
  hero.css pins that frame and hides the caption and the Pause button. The four numbered claims (`.moat`)
  and the wall screenshot with pins (`.hero-shot`) are gone, with their rules; `public/shots/wall.jpg`
  stays in the folder of design screenshots. The `.stg` mono font names the self-hosted
  "JetBrains Mono Variable" first.
- **Spacing** (artifact version 28): `site.css` takes the design's larger section padding and gaps.
  The site's own `.cmd-label` rule differs from the design's and was left as it is.
- **Discord.** The community invite (`discord` in `Landing.vue`) is in the nav, a fourth Open
  source door (`.doors.four`) and the footer.
- **Header fit** (artifact versions 40 and 41). The nav holds five links (How it works `#tour`, Voice,
  Autopilot, Teams, Docs) plus GitHub, Discord, the theme toggle and Download; the design has no
  theme toggle. Links never wrap (9px side padding). At 1080px and below GitHub and Discord show as
  icons, named by `aria-label`, and Download drops the system name; at 960px the links hide; at 480px
  Download shows only its icon, with its text hidden visually so its accessible name stays "Download".
  With every label the header needs about 1025px on Windows, the longest system name: measure again
  before adding a link. Compare, Extensions and Artifacts (`#plan`) are in the footer's Product column,
  which also keeps Teams (not in the design). The How it works section (`#how`) has no link of its own.
- **Product Hunt badge is self-hosted** (`public/product-hunt-dark.svg`, `product-hunt-light.svg`).
  The design embeds Product Hunt's live badge image from `api.producthunt.com`, which would leak
  each visitor's IP to Product Hunt. The local copies are
  Product Hunt's own "Find us on" badge with the live vote count removed, so it cannot go stale.
  The link to the Product Hunt page stays.
- **Logo.** The app's own mark (`public/logo-mark.svg`, `logo-mark-light.svg`, from
  [design-system](design-system.md) and `tools/brand/`) replaces the design's outlined square in the nav and footer. Both headers (home page nav and docs nav) use
  the app header lockup: the 28px mark beside "oIDE", linking to the site root (https://getoide.com/);
  the footer keeps mark + "oIDE".
- **Light and dark** follow VitePress's `<html class="dark">` (set by an inline script before
  hydration, default dark, toggled by the sun/moon button or the docs' switch). The home page never
  derives a class from `isDark`, and theme-dependent bits (logo, toggle icon) are drawn twice and
  hidden with CSS, so the server render and the client always match.
- **Fonts are self-hosted** (`@fontsource-variable/archivo` with the width axis,
  `@fontsource-variable/jetbrains-mono`; Inter ships with VitePress). The site loads nothing from
  third-party hosts, in line with the [telemetry](telemetry.md) stance. The one exception is the
  maintainers' own Umami (below).
- **Website analytics.** `.vitepress/config.ts` adds Umami's `script.js` (page views; it follows
  VitePress's client-side navigation through `history.pushState`) and `recorder.js` (session
  replay) from `data.frostlogic.se` to every page's `<head>`, website id
  `1c1217fb-e061-4b5c-a9c1-cd9b84b1cc1c`. That is a separate Umami website from the desktop app's
  telemetry (`OFFICIAL_UMAMI_WEBSITE_ID`), so site visitors and app installs are never joined. The
  app's rules (opt-in, main process only, no session recording) are about the app; the site's
  analytics are disclosed in `PRIVACY.md` and the user guide's privacy page.
- **Click events** (home page only). `Landing.vue` calls `window.umami.track(name, data)` from the
  `@click` of every button and link except the logo and the skip link. The tracker sends with
  `fetch` keepalive, so clicks that leave the page still count, and nothing intercepts navigation
  (no `data-umami-event` attributes, which would `preventDefault` and break VitePress's router and
  smooth hash scrolling). With an ad blocker or Do Not Track, `window.umami` is missing or silent
  and the click works as before. Names and values come only from fixed unions in `Landing.vue`:

  | Event | Data | Fired by |
  | --- | --- | --- |
  | `download` | `place` (nav, hero, close, card, card-alt), `os`/`arch`/`format` of the file (`none` when the system is unknown and the button scrolls to `#download`), `detected` (the visitor's system or `unknown`) | every Download button and installer link |
  | `download-menu` | `place` (nav, hero, close) | opening a split button's platform menu |
  | `download-platform` | `place`, `platform` (mac, win, linux, docker, releases) | a platform menu item, and the hero's "Self-host with Docker" |
  | `product-hunt` | `place` (hero) | the Product Hunt badge |
  | `discord` | `place` (nav, community, footer) | every Discord link |
  | `github` | `place`, `page` (repo, releases, issues, discussions, security, wiki) | every GitHub link |
  | `docs` | `place`, `page` (getting-started, keyboard, extensions, contributing, faq, run-on-a-server) | links into the docs |
  | `section` | `place` (nav, footer), `section` (tour, voice, plan, direct, autopilot, extend, compare, team, download; the nav sends tour, voice, autopilot and team) | in-page anchors |
  | `copy-command` | `place` (team, card, download), `command` (docker, checksum), `os` | Copy buttons |
  | `theme-toggle` | `to` (dark, light) | the theme switch |
  | `hero-film` | `action` (pause, play) | the tour film's Pause/Play button (not hover, scrolling or a hidden tab); the name is from when the film was the hero |
  | `hero-voice` | `action` (pause, play) | the voice circle's Pause/Play button (not scrolling or a hidden tab) |

  In Umami: Events shows the counts; open an event to break it down by a property (for example
  `download` by `os`, or by `place` to see which button converts). Docs pages (the default VitePress
  layout) send page views only.
- **Links**: `repo` in `Landing.vue` and `.vitepress/config.ts` is `https://github.com/frostlogic-ab/oIDE`;
  every repository, issue, discussion and download link is built from it. Base path `/`.
  On the home page, links to GitHub pages open in a new tab (`target="_blank" rel="noopener noreferrer"`),
  "All downloads on GitHub Releases" included; direct installer links do not. The footer's Security
  policy goes to `${repo}/security/policy`. Docs links are `withBase(...)` links in the same tab, where
  the design has absolute `https://getoide.com/...` addresses.
  Releases there are published by the [release pipeline](release-pipeline.md).
- **Downloads** link straight to the newest installer file:
  `releases/latest/download/oIDE-<os>-<x64|arm64>.<ext>`. Release file names carry the version, so
  the [release pipeline](release-pipeline.md) also uploads a version-free copy of each installer for
  these links. The visitor's system is detected after mount (none on phones and tablets); the main
  Download buttons fetch that system's installer (Apple silicon .dmg, x64 .exe, x64 AppImage, or
  the arm64/x64 build when Chromium's `userAgentData` reports the architecture) and fall back to the
  `#download` cards when the system is unknown. Each card's button and links (arch, `.zip`, `.deb`,
  `.rpm`) are direct file links too; only "All downloads on GitHub Releases" opens the release page.
- **No package managers.** The design shows `brew install --cask oide` and `winget install oide`;
  neither exists, so each card shows the command to check the download against the release's
  `SHA256SUMS` instead. Add the package-manager commands back once a cask or winget manifest ships.
- **macOS builds** are per architecture (arm64, x64), not universal, so the menu says
  "Apple silicon · Intel". Requirements on the cards: macOS 12+, Windows 10/11, Ubuntu 22.04 /
  Fedora 39+ (Electron 45).
- **Additions to the design:** skip link, theme toggle (hidden under 420 px), Escape and
  outside-click close the download menus, "More in the full FAQ" link, the FAQ answer on running
  many agents names Settings › Agents › Max running. The nav download label drops "for <OS>"
  at 1080 px (see Header fit).

## Changing it

Edit copy in `Landing.vue` (lists such as the compare table, FAQ and download cards are arrays in
its script). Keep claims in step with the user guide and [constraints](constraints.md): no
"Claude" in the product name, and say plainly that oIDE is not made by Anthropic. Check both themes
and a 390 px viewport with `pnpm docs:build && pnpm docs:preview`.
