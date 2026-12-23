<script setup lang="ts">
// The oIDE home page, built from the "oIDE Website" design artifact (Full.dc.html). The hero (./voice.css) and
// the tour film (./hero.css) are from version 42, the sections below them from version 36.
// Used by index.md through `layout: landing` (see ./index.ts). Every other page keeps the default VitePress
// theme, restyled in ./custom.css.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useData, withBase } from 'vitepress';

const repo = 'https://github.com/frostlogic-ab/oIDE';
const releases = `${repo}/releases/latest`;
const productHunt = 'https://www.producthunt.com/products/oide';
const discord = 'https://discord.gg/CNJC7vt9K5';
// Direct links to the newest installer. release.yml uploads a copy of every installer without the
// version in its name (oIDE-mac-arm64.dmg, oIDE-linux-x64.deb, ...) next to the versioned file, so
// GitHub's /releases/latest/download/<name> redirect always serves the latest stable release.
type Arch = 'x64' | 'arm64';
const file = (name: string) => `${releases}/download/oIDE-${name}`;

const { isDark } = useData();

type Os = 'mac' | 'win' | 'linux';
const NAME: Record<Os, string> = { mac: 'macOS', win: 'Windows', linux: 'Linux' };

// The visitor's system, to name it on the download buttons. Phones and tablets get no guess.
const os = ref<Os | null>(null);
onMounted(() => {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const hint = nav.userAgentData?.platform || nav.platform || '';
  const ua = nav.userAgent || '';
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return;
  os.value = /Win/i.test(hint) ? 'win' : /Mac/i.test(hint) ? 'mac' : /Linux|X11|CrOS/i.test(hint + ua) ? 'linux' : null;
});

// Apple silicon, x64 Windows and x64 Linux unless the browser says otherwise (Chromium only).
const arch = ref<Record<Os, Arch>>({ mac: 'arm64', win: 'x64', linux: 'x64' });
onMounted(async () => {
  const uad = (navigator as Navigator & {
    userAgentData?: { getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }> };
  }).userAgentData;
  if (!os.value || !uad?.getHighEntropyValues) return;
  try {
    const { architecture } = await uad.getHighEntropyValues(['architecture']);
    if (architecture === 'arm' || architecture === 'x86') {
      arch.value = { ...arch.value, [os.value]: architecture === 'arm' ? 'arm64' : 'x64' };
    }
  } catch {
    // Keep the defaults.
  }
});

// The main installer for each system, and where the big Download button goes.
const installer = computed<Record<Os, string>>(() => ({
  mac: file(`mac-${arch.value.mac}.dmg`),
  win: file(`win-${arch.value.win}.exe`),
  linux: file(`linux-${arch.value.linux}.AppImage`),
}));
const dlHref = computed(() => (os.value ? installer.value[os.value] : '#download'));

// Click events for the site's Umami (config.ts loads its script.js). Event names and every value
// come from fixed sets in this file: no free text, no URLs. The list is in
// docs/wiki/pages/docs-site.md. umami.track sends with fetch keepalive, so a click that leaves the
// page still counts. With an ad blocker or Do Not Track the script is absent or silent, and this
// does nothing.
type SiteEvent =
  | 'download' | 'download-menu' | 'download-platform' | 'product-hunt' | 'discord' | 'github'
  | 'docs' | 'section' | 'copy-command' | 'theme-toggle' | 'hero-film' | 'hero-voice';
type Place =
  | 'nav' | 'hero' | 'close' | 'card' | 'card-alt' | 'cowork' | 'plan' | 'team' | 'download' | 'community'
  | 'compare' | 'faq' | 'footer';
type Umami = { track: (event: string, data?: Record<string, string>) => unknown };
function track(event: SiteEvent, data: Record<string, string> = {}) {
  try {
    (window as Window & { umami?: Umami }).umami?.track(event, data);
  } catch {
    // Analytics never break a click.
  }
}

// What an installer link downloads, read from our own file names (oIDE-<os>-<arch>.<format>).
// A Download button with no system detected goes to the download section: os and format 'none'.
function fileProps(href: string): Record<string, string> {
  const m = /oIDE-(mac|win|linux)-(x64|arm64)\.(dmg|zip|exe|AppImage|deb|rpm)$/.exec(href);
  return m ? { os: m[1], arch: m[2], format: m[3].toLowerCase() } : { os: 'none', arch: 'none', format: 'none' };
}
function trackDownload(place: Place, href: string) {
  track('download', { place, ...fileProps(href), detected: os.value ?? 'unknown' });
}
type Platform = Os | 'docker' | 'releases';
function pick(place: Place, platform: Platform) {
  menu.value = null;
  track('download-platform', { place, platform });
}
type GhPage = 'repo' | 'releases' | 'issues' | 'discussions' | 'security' | 'wiki';
const github = (place: Place, page: GhPage) => track('github', { place, page });
type DocPage = 'getting-started' | 'keyboard' | 'extensions' | 'contributing' | 'faq' | 'run-on-a-server';
const docs = (place: Place, page: DocPage) => track('docs', { place, page });
type Section = 'plan' | 'direct' | 'review' | 'autopilot' | 'extend' | 'team' | 'how' | 'compare' | 'download';
const section = (place: Place, id: Section) => track('section', { place, section: id });
function toggleTheme() {
  isDark.value = !isDark.value;
  track('theme-toggle', { to: isDark.value ? 'dark' : 'light' });
}

const dlLong = computed(() => (os.value ? `Download for ${NAME[os.value]}` : 'Download oIDE'));
const alsoFor = computed(() => {
  if (!os.value) return 'For macOS, Windows and Linux.';
  const rest = (['mac', 'win', 'linux'] as Os[]).filter((k) => k !== os.value);
  return `Also for ${NAME[rest[0]]} and ${NAME[rest[1]]}.`;
});

// One split-button menu open at a time; Escape or a click elsewhere closes it.
const menu = ref<'nav' | 'hero' | 'close' | null>(null);
function toggle(id: 'nav' | 'hero' | 'close') {
  menu.value = menu.value === id ? null : id;
  if (menu.value) track('download-menu', { place: id });
}
function onDocClick(e: MouseEvent) {
  if (menu.value && !(e.target as Element).closest?.('.dl')) menu.value = null;
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') menu.value = null;
}
onMounted(() => {
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onKey);
});

// The two animations: the hero's voice circle (voice.css) and the tour film (hero.css). Each has a
// Pause/Play button for keyboard and touch (WCAG 2.2.2), and also rests while it is scrolled out of
// view or the tab is hidden, so its keyframe animations cost nothing there. It resumes on its own
// unless the visitor pressed Pause. Hovering the film pauses it too (hero.css).
const tabHidden = ref(false);
function onVisibility() {
  tabHidden.value = document.hidden;
}
onMounted(() => {
  onVisibility();
  document.addEventListener('visibilitychange', onVisibility);
});
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisibility));

function usePausable(event: 'hero-film' | 'hero-voice') {
  const el = ref<HTMLElement | null>(null);
  const paused = ref(false);
  const offscreen = ref(false);
  const stopped = computed(() => paused.value || offscreen.value || tabHidden.value);
  function toggle() {
    paused.value = !paused.value;
    track(event, { action: paused.value ? 'pause' : 'play' });
  }
  let observer: IntersectionObserver | null = null;
  onMounted(() => {
    if (!el.value || !('IntersectionObserver' in window)) return;
    observer = new IntersectionObserver((entries) => {
      offscreen.value = !entries[entries.length - 1].isIntersecting;
    });
    observer.observe(el.value);
  });
  onBeforeUnmount(() => observer?.disconnect());
  return { el, paused, stopped, toggle };
}
const { el: voiceFig, paused: voicePaused, stopped: voiceStopped, toggle: toggleVoice } = usePausable('hero-voice');
const { el: stage, paused, stopped: filmStopped, toggle: toggleFilm } = usePausable('hero-film');

const platforms = [
  { os: 'mac' as Os, label: 'macOS', note: 'Apple silicon · Intel' },
  { os: 'win' as Os, label: 'Windows', note: 'x64 · ARM64' },
  { os: 'linux' as Os, label: 'Linux', note: 'AppImage · .deb · .rpm' },
];

// Download cards. Builds are on GitHub Releases with a SHA256SUMS file (.github/workflows/release.yml).
const cards = computed(() => [
  {
    os: 'mac' as Os, id: 'dl-mac', title: 'macOS', button: 'Download .dmg',
    alt: [
      { label: 'Apple silicon', href: file('mac-arm64.dmg') },
      { label: 'Intel', href: file('mac-x64.dmg') },
      { label: '.zip', href: file(`mac-${arch.value.mac}.zip`) },
    ],
    cmd: 'shasum -a 256 -c SHA256SUMS --ignore-missing', req: 'macOS 12 or later.',
  },
  {
    os: 'win' as Os, id: 'dl-win', title: 'Windows', button: 'Download installer',
    alt: [
      { label: 'x64', href: file('win-x64.exe') },
      { label: 'ARM64', href: file('win-arm64.exe') },
      { label: '.zip', href: file(`win-${arch.value.win}.zip`) },
    ],
    cmd: 'Get-FileHash .\\oIDE-*-win-x64.exe', req: 'Windows 10 or 11.',
  },
  {
    os: 'linux' as Os, id: 'dl-linux', title: 'Linux', button: 'Download AppImage',
    alt: [
      { label: '.deb', href: file(`linux-${arch.value.linux}.deb`) },
      { label: '.rpm', href: file(`linux-${arch.value.linux}.rpm`) },
      arch.value.linux === 'arm64'
        ? { label: 'x64', href: file('linux-x64.AppImage') }
        : { label: 'ARM64', href: file('linux-arm64.AppImage') },
    ],
    cmd: 'sha256sum -c SHA256SUMS --ignore-missing', req: 'Ubuntu 22.04, Fedora 39 or newer.',
  },
]);

// The team server: docker-compose.yml in the repo, behind nginx basic auth (docs/wiki/pages/web-mode.md).
const dockerCmd = 'docker compose up -d --build';

const copied = ref<Os | 'docker' | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
async function copy(key: Os | 'docker', text: string, place: Place) {
  track('copy-command', { place, command: key === 'docker' ? 'docker' : 'checksum', os: key === 'docker' ? 'none' : key });
  try {
    await navigator.clipboard.writeText(text);
    copied.value = key;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied.value = null), 1400);
  } catch {
    // Clipboard blocked: the command stays visible to select by hand.
  }
}

type Cell = { v: 'yes' | 'no' | 'some'; t: string };
const y = (t = 'Yes'): Cell => ({ v: 'yes', t });
const n = (t = 'No'): Cell => ({ v: 'no', t });
const s = (t: string): Cell => ({ v: 'some', t });
const compare: { row: string; cells: [Cell, Cell, Cell, Cell] }[] = [
  { row: 'Uses your own plan through the official CLI', cells: [y(), s('Often API pricing'), y(), y()] },
  { row: 'Claude Code, Codex and Antigravity side by side', cells: [y(), s('Their own agent first'), n("One vendor's agent"), s('By hand')] },
  { row: 'A board that starts agents and verifies their work', cells: [y('Yes, Autopilot'), s('Some, in their cloud'), n(), n()] },
  { row: 'Agents from many projects in one window', cells: [y(), n('One project per window'), s('Some'), s('By hand')] },
  { row: 'A worktree per agent, with overlap warnings', cells: [y(), s('Some'), s('Worktrees, no warnings'), n('By hand')] },
  { row: 'A marketplace of tools made for agents', cells: [y(), s('Editor extensions'), n(), n()] },
  { row: 'claude.ai designs, docs and whiteboards inside', cells: [y(), n(), n(), n()] },
  { row: 'Model routing per subagent task', cells: [y(), s('One model picker'), s('One model picker'), s('Flags and config')] },
  { row: "Self-host for a team, with each teammate's Claude plan", cells: [y('Yes, in Docker'), s('Hosted team plans'), n(), s('A shared server, by hand')] },
  { row: 'Free and open source', cells: [y('Yes, MIT'), n('Mostly not'), s('Some'), y()] },
];

const faq = [
  {
    q: 'What is a Developer Cowork?',
    a: 'It is our name for a workspace that you share with coding agents. An AI code editor helps you write code. oIDE also holds the work around the code: the boards, designs and docs your agents work from, the sessions that do the work, and the review before anything merges.',
  },
  {
    q: 'Which coding agents does oIDE run?',
    a: "Claude Code, OpenAI's Codex and Google's Antigravity. oIDE starts the official CLI of each one, the copy you installed and signed in to yourself, and you choose which one does the work when you start an agent. All three show up on the same wall and go through the same review and verification gate.",
  },
  {
    q: 'What is a board?',
    a: 'A board is the project backlog as an oIDE artifact. You and your agents add items, link the design or doc behind each one and keep them in order. When an item is ready, start an agent on it with the item and its spec as the goal, or approve it into the queue for Autopilot.',
  },
  {
    q: 'What does Autopilot do?',
    a: "It turns a board into a line that starts agents by itself. Switch it on for a board and move a card into the queue to approve it. When your plan has room, oIDE starts an agent on that card. When the agent submits, the verification gate runs the project's checks, and a reviewer agent if you turned it on, until the work is Verified. If you turned them on, oIDE then opens the pull request and auto-merges it. Autopilot runs only while oIDE is open.",
  },
  {
    q: 'Can Autopilot ship code without me?',
    a: 'Only as far as you let it. It starts only cards a person approved on this computer, never in Bypass mode, and its agents still ask you for permissions and questions. Opening pull requests and auto-merge are off until you turn them on, auto-merge expects a protected branch, and work that touches paths like .github/workflows always waits for a person.',
  },
  {
    q: 'Can I use more than one Claude subscription?',
    a: "Yes. oIDE can use several Claude subscriptions at the same time. When you spawn an agent, you choose which subscription it runs on, and its usage counts against that one. Max running stays one limit for your computer, however many subscriptions you add.",
  },
  {
    q: 'Can my team share one oIDE?',
    a: "Yes. Run oIDE with Docker Compose on a server and your team opens it in the browser, behind a password. Everyone works in the same IDE, with the same agent wall, boards and artifacts. Each teammate adds their own Claude Code account and signs in through Anthropic's own flow, and when you spawn an agent you choose which account it runs on.",
  },
  {
    q: 'Do I need an API key?',
    a: 'No. oIDE runs the Claude Code, Codex or Antigravity CLI you already use, so it works with whatever that CLI is signed in to: a Claude Pro or Max plan, a ChatGPT plan, a Google AI plan, or an API key if you prefer one. Usage counts against that account the same way it does in your terminal.',
  },
  {
    q: 'Can oIDE see my credentials?',
    a: "No. You sign in through Anthropic's, OpenAI's or Google's own flow in the CLI. oIDE starts the CLI and reads its event stream. It does not touch tokens and it does not modify the CLI.",
  },
  {
    q: 'Is oIDE made by Anthropic, OpenAI or Google?',
    a: 'No. oIDE is an independent open-source project that works with Claude Code, Codex and Antigravity. It is not affiliated with or endorsed by Anthropic, OpenAI or Google.',
  },
  {
    q: 'Can I still edit files myself?',
    a: 'Yes. There is a file editor with tabs, search and a terminal. It is simple on purpose, because most of your time in oIDE goes into directing and reviewing agents.',
  },
  {
    q: 'How many agents can I run at once?',
    a: "As many as your machine and your plan's limits allow. Settings › Agents › Max running (3 by default) queues the rest, counted across every account and CLI on this computer. The status bar shows session and weekly usage, so you can see how fast you are spending it.",
  },
  {
    q: 'Does it work with local models?',
    a: "Yes, through the CLI's own environment variables. Add an endpoint under Settings › Models and it appears next to the built-in models. A model needs tool use to work well as an agent.",
  },
];

// The board drawing in Plan (drawn in CSS, not a screenshot).
const board = [
  { id: 142, title: 'Add proration to plan changes', from: 'Doc: Proration rules · added by you', st: 'go', status: 'Ready', act: 'Start agent', next: true },
  { id: 147, title: 'Export invoices as CSV', from: 'Design: Invoice page · written up by an agent', st: 'go', status: 'Ready', act: 'Start agent' },
  { id: 143, title: 'Fix the flaky invoice test', from: 'Agent working · asked a question 2 min ago', st: 'hold', status: 'Has a question', act: 'Answer' },
  { id: 139, title: 'Retry failed Stripe webhooks', from: 'Agent finished · 8 files changed', st: 'review', status: 'Ready for review', act: 'Review diff' },
  { id: 150, title: 'Refunds fail for zero-amount invoices', from: 'From issue #212 · an agent is writing it up', st: '', status: 'Needs a spec' },
];

// The Autopilot line: six stations on one rail. 04, 05 and 06 are off by default (a dashed rail).
const line = [
  { by: '01 · You', you: true, name: 'Approve', text: "Move a card into the queue. Only a person on this computer can, and an agent's edit to the card afterwards takes the approval back." },
  { by: '02 · Autopilot', name: 'Dispatch', text: 'When a slot is free, it starts an agent on the next card, in its own worktree, on the CLI and plan Spawn would pick.' },
  { by: '03 · oIDE', name: 'Checks', text: "oIDE runs the project's own typecheck, lint, test and build. A failure goes back to the agent to fix." },
  { by: '04 · Reviewer agent', opt: true, name: 'Review', text: "A second agent checks the diff and screenshots of the running app against the card's acceptance criteria." },
  { by: '05 · oIDE', opt: true, name: 'Pull request', text: 'Once Verified, oIDE pushes exactly the tree it verified and opens the pull request.' },
  { by: '06 · Your repo', opt: true, name: 'Merge', text: 'Auto-merge into a protected branch, or merge it yourself. The card moves to Shipped.' },
];

// The board on Autopilot (drawn in CSS, not a screenshot).
type Chip = { t: string; c?: 'go' | 'hold' | 'review' | 'next' | 'ap'; dot?: boolean };
type KanbanCard = { title: string; note: string; cls?: 'next' | 'done'; chips?: Chip[] };
const kanban: { name: string; q?: boolean; cards: KanbanCard[] }[] = [
  {
    name: 'Proposed',
    cards: [
      { title: 'Refunds fail for zero-amount invoices', note: 'From a GitHub issue · labelled billing', chips: [{ t: 'Issue #212' }] },
      { title: "Dunning emails in the customer's language", note: 'Written up by an agent', chips: [{ t: 'Needs criteria', c: 'hold', dot: true }] },
    ],
  },
  {
    name: 'Queue',
    q: true,
    cards: [
      { title: 'Add proration to plan changes', note: 'Doc: Proration rules · 4 criteria', cls: 'next', chips: [{ t: 'Next', c: 'next' }, { t: 'Approved', c: 'go', dot: true }, { t: 'P1' }] },
      { title: 'Export invoices as CSV', note: 'Design: Invoice page · 3 criteria', chips: [{ t: 'Approved', c: 'go', dot: true }, { t: 'Blocked by #142', c: 'hold', dot: true }] },
    ],
  },
  {
    name: 'In progress',
    cards: [
      { title: 'Fix the flaky invoice test', note: 'Codex · gpt-5.6-terra · 6 min', chips: [{ t: 'Autopilot', c: 'ap' }, { t: 'Working', c: 'go', dot: true }] },
      { title: 'Paginate the invoices endpoint', note: 'Claude Code · Balanced · round 2', chips: [{ t: 'Autopilot', c: 'ap' }, { t: 'Fixing checks', c: 'hold', dot: true }] },
    ],
  },
  {
    name: 'In review',
    cards: [
      { title: 'Retry failed Stripe webhooks', note: 'Verified · checks 4/4 · reviewer pass', chips: [{ t: 'PR #318', c: 'review', dot: true }, { t: 'Auto-merge' }] },
    ],
  },
  {
    name: 'Shipped',
    cards: [
      { title: 'Tax IDs on invoice PDFs', note: 'Merged (pull request #311)', cls: 'done' },
      { title: 'Check webhook signatures', note: 'Merged (pull request #307)', cls: 'done' },
    ],
  },
];

// The verification gate drawing in Autopilot (drawn in CSS, not a screenshot).
const gate = [
  { id: 'R1', name: 'Checks oIDE ran', note: 'Test failed in retry.test.ts · sent back to the agent', st: 'hold', status: 'Fixed' },
  { id: 'R2', name: 'Reviewer agent', note: 'Criterion 3 not met: retries have no jitter · sent back', st: 'hold', status: 'Fixed' },
  { id: 'R3', name: 'Checks oIDE ran', note: 'Typecheck, lint, test, build', st: 'go', status: '4 of 4 passed' },
  { id: 'R3', name: 'Reviewer agent', note: '4 of 4 criteria met · 3 screenshots checked', st: 'go', status: 'Pass' },
  { id: 'PR', name: 'Verified', note: "oIDE opened pull request #318 with the gate's result", st: 'review', status: 'PR open', act: 'Open PR', next: true },
];

// The readiness drawing in Autopilot (drawn in CSS, not a screenshot).
const readiness = [
  { id: '01', name: 'Project', note: 'Open and trusted', st: 'go', status: 'Ready' },
  { id: '02', name: 'Board', note: 'Queue, In progress, In review and Shipped columns', st: 'go', status: 'Ready' },
  { id: '03', name: 'Cards', note: '1 queued card has no acceptance criteria', st: 'hold', status: 'Missing', act: 'Open it', next: true },
  { id: '04', name: 'Checks', note: '4 checks, accepted on this computer', st: 'go', status: 'Ready' },
  { id: '05', name: 'Gate', note: 'Checks, then a reviewer agent', st: 'go', status: 'Ready' },
  { id: '06', name: 'Human paths', note: '.github/workflows, .oide and 2 of yours', st: 'go', status: 'Ready' },
  { id: '07', name: 'Landing', note: 'Open the pull request once Verified', st: 'go', status: 'Ready' },
  { id: '08', name: 'Merge', note: 'Off: you merge by hand', st: '', status: 'Off' },
  { id: '09', name: 'Limits', note: 'Ceiling 80% · 20 starts a day · review limit 5', st: 'go', status: 'Ready' },
];

// The accounts drawing in Teams (drawn in CSS, not a screenshot).
const accounts = [
  { id: 'AK', name: "Ana's Max plan", from: 'billing-api, web-app · added by Ana', st: 'go', status: '4 agents', use: '38% used' },
  { id: 'BO', name: "Ben's Max plan", from: 'web-app · added by Ben', st: 'go', status: '3 agents', use: '61% used' },
  { id: 'CL', name: "Chen's Pro plan", from: 'docs-site · added by Chen', st: 'hold', status: 'Near limit', use: '92% used' },
  { id: 'DR', name: "Dana's Max plan", from: 'billing-api · added by Dana', st: 'review', status: '2 agents', use: '14% used', next: true },
];

// The image tools drawing in Files (drawn in CSS, not a screenshot).
const imageTools = [
  { id: '01', name: 'Crop', note: 'Drag on the image · Free, 1:1, 4:3, 3:2, 16:9, 9:16', st: '', value: '16:9' },
  { id: '02', name: 'Resize', note: 'Width and height, keep the aspect ratio', st: '', value: '50%' },
  { id: '03', name: 'Format', note: 'PNG, JPEG, WebP or ICO', st: '', value: 'WebP · 80%' },
  { id: '04', name: 'Optimize for web', note: 'WebP at 80%, at most 1920 px on the long side', st: 'go', value: '1.8 MB → 212 KB', act: 'Apply', next: true },
];

const img = (name: string) => withBase(`/shots/${name}`);
</script>

<template>
  <div class="site">
    <a class="skip" href="#top">Skip to content</a>

    <header class="nav">
      <div class="wrap">
        <a class="brand" :href="withBase('/')"><img class="on-dark" :src="withBase('/logo-mark.svg')" width="28" height="28" alt="" /><img class="on-light" :src="withBase('/logo-mark-light.svg')" width="28" height="28" alt="" />oIDE</a>
        <nav class="nav-links" aria-label="Main">
          <a href="#plan" @click="section('nav', 'plan')">Features</a>
          <a href="#autopilot" @click="section('nav', 'autopilot')">Autopilot</a>
          <a href="#extend" @click="section('nav', 'extend')">Extensions</a>
          <a href="#team" @click="section('nav', 'team')">Teams</a>
          <a href="#how" @click="section('nav', 'how')">How it works</a>
          <a href="#compare" @click="section('nav', 'compare')">Compare</a>
          <a :href="withBase('/guide/getting-started')" @click="docs('nav', 'getting-started')">Docs</a>
        </nav>
        <a class="nav-gh" :href="repo" aria-label="GitHub" @click="github('nav', 'repo')">
          <svg class="ic solid" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" /></svg>
          <span>GitHub</span>
        </a>
        <a class="nav-gh nav-dc" :href="discord" target="_blank" rel="noopener noreferrer" aria-label="Discord" @click="track('discord', { place: 'nav' })">
          <svg class="ic solid" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" /></svg>
          <span>Discord</span>
        </a>
        <button class="theme-toggle" type="button" aria-label="Switch between dark and light theme" @click="toggleTheme">
          <svg class="ic on-dark" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
          <svg class="ic on-light" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>
        </button>
        <div class="dl">
          <a class="btn btn-primary dl-main" :href="dlHref" @click="trackDownload('nav', dlHref)">
            <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg><span>Download<span v-if="os" class="os-name"> for {{ NAME[os] }}</span></span>
          </a>
          <button class="btn btn-primary dl-caret" type="button" :aria-expanded="menu === 'nav'" aria-label="Choose another platform" @click="toggle('nav')">
            <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </button>
          <div v-if="menu === 'nav'" class="dl-menu">
            <a v-for="p in platforms" :key="p.os" :href="`#dl-${p.os}`" @click="pick('nav', p.os)">{{ p.label }} <small>{{ p.note }}</small></a>
            <a href="#dl-docker" @click="pick('nav', 'docker')">Docker <small>Self-host for a team</small></a>
            <a class="all" :href="releases" @click="pick('nav', 'releases')">All downloads on GitHub Releases</a>
          </div>
        </div>
      </div>
    </header>

    <main id="top">
      <!-- HERO: the orchestrator, as the app draws it (voice.css). A dark stage in both themes. -->
      <section class="hero voice" id="voice">
        <div class="wrap voice-grid">
          <div class="voice-copy">
            <span class="label go"><i></i>Developer Cowork · open source</span>
            <h1><span>Orchestrate</span> <span class="punch">with voice</span></h1>
            <p class="lede">oIDE is one workspace for you and your coding agents. Say what you want built: the orchestrator hands the work to the right agents, opens the right screen and tells you when something needs you, <b>on the Claude Code, Codex or Antigravity plan you already have</b>.</p>
            <div class="cta">
              <div class="cta-btns">
                <div class="dl">
                  <a class="btn btn-primary btn-lg dl-main" :href="dlHref" @click="trackDownload('hero', dlHref)">
                    <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg><span>{{ dlLong }}</span>
                  </a>
                  <button class="btn btn-primary btn-lg dl-caret" type="button" :aria-expanded="menu === 'hero'" aria-label="Choose another platform" @click="toggle('hero')">
                    <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                  </button>
                  <div v-if="menu === 'hero'" class="dl-menu">
                    <a v-for="p in platforms" :key="p.os" :href="`#dl-${p.os}`" @click="pick('hero', p.os)">{{ p.label }} <small>{{ p.note }}</small></a>
                    <a href="#dl-docker" @click="pick('hero', 'docker')">Docker <small>Self-host for a team</small></a>
                    <a class="all" :href="releases" @click="pick('hero', 'releases')">All downloads on GitHub Releases</a>
                  </div>
                </div>
                <a class="btn btn-ghost btn-lg" :href="repo" @click="github('hero', 'repo')">Star on GitHub</a>
              </div>
              <small>Free, MIT licensed. {{ alsoFor }} <a href="#dl-docker" @click="pick('hero', 'docker')">Self-host with Docker</a>.</small>
              <div class="ph-badge">
                <a :href="productHunt" target="_blank" rel="noopener noreferrer" @click="track('product-hunt', { place: 'hero' })"><img class="on-dark" :src="withBase('/product-hunt-dark.svg')" width="250" height="54" alt="oIDE on Product Hunt" /><img class="on-light" :src="withBase('/product-hunt-light.svg')" width="250" height="54" alt="oIDE on Product Hunt" /></a>
              </div>
            </div>
          </div>
          <div class="voice-side">
            <div ref="voiceFig" class="voice-fig" :class="{ 'is-paused': voiceStopped }" role="img" aria-label="The orchestrator: a circle of three thin rings of blue light turning in 3D. It opens into one circle while it listens to you, spins faster while it thinks, and ripples outward while it speaks.">
              <div class="orb">
                <span class="orb-glow"></span>
                <span class="orb-look is-ready"><span class="orb-in"><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span></span></span>
                <span class="orb-look is-listen"><span class="orb-in"><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span></span></span>
                <span class="orb-look is-think"><span class="orb-in"><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span></span></span>
                <span class="orb-look is-speak"><span class="orb-in"><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span><span class="orb-ring"><i></i></span></span></span>
              </div>
              <div class="voice-say">
                <span class="is-ready"><b>Ready</b>Hold Ctrl+Space and talk.</span>
                <span class="is-listen"><b>Listening</b>“Plan team invites, then show me the cards.”</span>
                <span class="is-think"><b>Thinking</b>Handing the design to its agent</span>
                <span class="is-speak"><b>Speaking</b>“Six cards are ready. Should I approve them?”</span>
              </div>
            </div>
            <button type="button" class="voice-pp" :aria-label="voicePaused ? 'Play the circle animation' : 'Pause the circle animation'" @click="toggleVoice"><svg v-if="voicePaused" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5v13l11-6.5z"></path></svg><svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.5v13M15.5 5.5v13"></path></svg>{{ voicePaused ? 'Play' : 'Pause' }}</button>
          </div>
        </div>
        <div class="wrap">
          <ul class="facts">
            <li><b>Hold a key and talk</b><span>Press Ctrl+Space in the desktop app, or turn on “Hey oIDE” and skip the key.</span></li>
            <li><b>Say “cancel” to stop it</b><span>Merges, approvals and deletes count down before they run.</span></li>
            <li><b>Your voice stays with you</b><span>Speech runs on your computer by default. In that mode, no audio is stored or sent.</span></li>
          </ul>
        </div>
      </section>

      <!-- TOUR: the whole flow, played in the app window (hero.css). The stage is a dark app window in both themes. -->
      <section class="sec alt hx" id="tour">
        <div class="wrap">
          <div class="sec-head">
            <span class="label"><i></i>From design to merge</span>
            <h2><span class="s">Plan it with an agent.</span> <span class="s">Watch the board ship it.</span></h2>
            <p>Shape a design with an agent you can steer. Agents break it into stories with a spec and acceptance criteria for each, then Autopilot codes, checks, reviews and merges them card by card.</p>
          </div>
        </div>
        <div ref="stage" class="hx-stage v-film" :class="{ 'is-paused': filmStopped }">
          <div class="stg" role="img" aria-label="A ten-second animation of oIDE. You ask a design agent for a team invites screen, it draws the wireframe, and you pin a comment that changes the role field to a select. The design moves to a board, where agents split it into six stories, each with a spec and four acceptance criteria. You approve them and switch on Autopilot. Each card gets its own agent, passes the checks and a reviewer agent, opens a pull request and is merged, until the board reads: Board complete, 6 of 6 stories shipped.">
            <div class="win"><div class="scn">
              <div class="hdr">
                <img :src="withBase('/logo-mark.svg')" alt="" class="lg" /><b class="nm">oIDE</b>
                <span class="crumb">billing-web</span>
                <span class="ttl t-a">Design · <b>Invite teammates</b></span>
                <span class="ttl t-b">Board · <b>Team invites</b></span>
                <span class="appr">Approve 6</span>
                <span class="apw"><span class="tg"><i></i></span><b>Autopilot</b></span>
              </div>

              <div class="scA">
                <div class="agp">
                  <div class="agh"><i></i><b>Design agent</b><span class="mdl">Opus</span></div>
                  <div class="msg you m1">Plan team invites for billing-web: invite by email, pick a role, see who is pending.</div>
                  <div class="aln m2"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>Read 14 files in src/settings</div>
                  <div class="tool m3"><span class="spin"></span><span class="ok"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></span>artifacts_write · Invite teammates</div>
                  <div class="msg you m4">Make the role a select, not free text.</div>
                  <div class="aln m5"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>Updated the design to v2</div>
                  <div class="aln m6"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>Ready to break into stories</div>
                  <div class="inp">Reply, or pin a comment on the design</div>
                </div>
                <div class="cvs">
                  <span class="fl fl-v1">Invite teammates · v1</span><span class="fl fl-v2">Invite teammates · v2</span>
                  <div class="wf"><div class="wf-title p-title">Invite teammates</div><div class="wf-sub p-sub">People you invite can open billing-web.</div><div class="wf-in p-email">name@company.com</div><div class="wf-in wf-role p-role"><span>Member</span><svg class="wf-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg></div><div class="wf-btn p-send">Send invite</div><div class="wf-lab p-plabel">Pending · 3</div><div class="wf-row r1 p-r1"><i class="wf-av" style="background:#C4A7E7"></i><b>ana@northwind.io</b><small>Invited 2 days ago</small><em>Admin</em><span class="rv">Revoke</span></div><div class="wf-row r2 p-r2"><i class="wf-av" style="background:#7FC8A9"></i><b>li.wei@northwind.io</b><small>Invited yesterday</small><em>Member</em><span class="rv">Revoke</span></div><div class="wf-row r3 p-r3"><i class="wf-av" style="background:#EDA86A"></i><b>sam@northwind.io</b><small>Invited 3 hours ago</small><em>Viewer</em><span class="rv">Revoke</span></div><div class="wf-link p-link"><span>oide.app/i/7f3k-team</span><em>Copy link</em></div><span class="sel"></span></div>
                  <div class="cmt"><b>You</b>Make this a select</div>
                  <div class="cur cur-a"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 1.5l11 6.2-4.9 1.2L6 13.6z"></path></svg><span>Design agent</span></div>
                  <div class="cur cur-y"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 1.5l11 6.2-4.9 1.2L6 13.6z"></path></svg><span>You</span></div>
                </div>
              </div>

              <div class="scB">
                <div class="src"><span class="thumb"><i></i><i></i><i></i></span>From design <b>Invite teammates v2</b><em>6 stories · 24 criteria</em></div>
                <div class="kcol kcol0"><h5>Proposed</h5></div><div class="kcol kcol1"><h5>Queue</h5></div><div class="kcol kcol2"><h5>In progress</h5></div><div class="kcol kcol3"><h5>In review</h5></div><div class="kcol kcol4"><h5>Shipped</h5></div>
                <div class="kd kc0"><span class="ring"></span><span class="focus"></span><b>Invite form and validation</b><span class="sts"><span class="st st0"><span class="cp">Spec · 4 criteria</span></span><span class="st st1"><span class="cp go"><i></i>Approved</span></span><span class="st st2"><span class="cp ag"><span class="spin"></span>Claude Code</span><span class="cp">worktree</span></span><span class="st st3"><span class="cp go"><i></i>Checks 4/4</span><span class="cp rv"><i></i>Reviewer</span></span><span class="st st4"><span class="cp rv"><i></i>PR #412</span><span class="cp go"><i></i>Merged</span></span></span><span class="pb"><i></i></span><span class="dim"></span></div><div class="kd kc1"><span class="ring"></span><span class="focus"></span><b>Role select with defaults</b><span class="sts"><span class="st st0"><span class="cp">Spec · 4 criteria</span></span><span class="st st1"><span class="cp go"><i></i>Approved</span></span><span class="st st2"><span class="cp ag"><span class="spin"></span>Codex</span><span class="cp">worktree</span></span><span class="st st3"><span class="cp go"><i></i>Checks 4/4</span><span class="cp rv"><i></i>Reviewer</span></span><span class="st st4"><span class="cp rv"><i></i>PR #413</span><span class="cp go"><i></i>Merged</span></span></span><span class="pb"><i></i></span><span class="dim"></span></div><div class="kd kc2"><span class="ring"></span><span class="focus"></span><b>Send the invite email</b><span class="sts"><span class="st st0"><span class="cp">Spec · 4 criteria</span></span><span class="st st1"><span class="cp go"><i></i>Approved</span></span><span class="st st2"><span class="cp ag"><span class="spin"></span>Claude Code</span><span class="cp">worktree</span></span><span class="st st3"><span class="cp go"><i></i>Checks 4/4</span><span class="cp rv"><i></i>Reviewer</span></span><span class="st st4"><span class="cp rv"><i></i>PR #414</span><span class="cp go"><i></i>Merged</span></span></span><span class="pb"><i></i></span><span class="dim"></span></div><div class="kd kc3"><span class="ring"></span><span class="focus"></span><b>Pending invites list</b><span class="sts"><span class="st st0"><span class="cp">Spec · 4 criteria</span></span><span class="st st1"><span class="cp go"><i></i>Approved</span></span><span class="st st2"><span class="cp ag"><span class="spin"></span>Codex</span><span class="cp">worktree</span></span><span class="st st3"><span class="cp go"><i></i>Checks 4/4</span><span class="cp rv"><i></i>Reviewer</span></span><span class="st st4"><span class="cp rv"><i></i>PR #415</span><span class="cp go"><i></i>Merged</span></span></span><span class="pb"><i></i></span><span class="dim"></span></div><div class="kd kc4"><span class="ring"></span><span class="focus"></span><b>Revoke a pending invite</b><span class="sts"><span class="st st0"><span class="cp">Spec · 4 criteria</span></span><span class="st st1"><span class="cp go"><i></i>Approved</span></span><span class="st st2"><span class="cp ag"><span class="spin"></span>Claude Code</span><span class="cp">worktree</span></span><span class="st st3"><span class="cp go"><i></i>Checks 4/4</span><span class="cp rv"><i></i>Reviewer</span></span><span class="st st4"><span class="cp rv"><i></i>PR #416</span><span class="cp go"><i></i>Merged</span></span></span><span class="pb"><i></i></span><span class="dim"></span></div><div class="kd kc5"><span class="ring"></span><span class="focus"></span><b>Copy an invite link</b><span class="sts"><span class="st st0"><span class="cp">Spec · 4 criteria</span></span><span class="st st1"><span class="cp go"><i></i>Approved</span></span><span class="st st2"><span class="cp ag"><span class="spin"></span>Codex</span><span class="cp">worktree</span></span><span class="st st3"><span class="cp go"><i></i>Checks 4/4</span><span class="cp rv"><i></i>Reviewer</span></span><span class="st st4"><span class="cp rv"><i></i>PR #417</span><span class="cp go"><i></i>Merged</span></span></span><span class="pb"><i></i></span><span class="dim"></span></div>
                <div class="spec">
                  <b>Invite form and validation</b>
                  <span class="meta">Story 1 of 6 · from Invite teammates v2</span>
                  <span class="lab">Acceptance criteria</span>
                  <span class="ac ac0"><span class="bx"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></span>Rejects text that is not an email</span><span class="ac ac1"><span class="bx"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></span>Shows an error for a duplicate invite</span><span class="ac ac2"><span class="bx"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></span>Role defaults to Member</span><span class="ac ac3"><span class="bx"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></span>Submits with Enter, no mouse needed</span>
                  <span class="sf sf1"><span>Files</span>InviteForm.tsx · invites.ts</span>
                  <span class="sf"><span>Checks</span>typecheck · lint · test · build</span>
                </div>
                <div class="toast"><span class="tk"><svg class="ck" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></span><span><b>Board complete.</b> 6 of 6 stories shipped, 6 pull requests merged.</span></div>
              </div>

              <div class="sbar">
                <span class="sbt sb0"><i class="vi"></i>Design agent · drafting</span>
                <span class="sbt sb1"><i></i>6 stories · 24 criteria · waiting for your approval</span>
                <span class="sbt sb2"><i class="go"></i>Autopilot · agents running · gate on</span>
                <span class="sbt sb3"><i class="go"></i>Autopilot · board complete</span>
                <span class="mt mt0">Claude Max<span class="mb"><i></i></span></span>
                <span class="mt mt1">Codex<span class="mb"><i></i></span></span>
              </div>
            </div></div>
          </div>
          <ol class="chap"><li class="ch0"><span class="cbar" aria-hidden="true"><i></i></span><b>01 · Plan</b><span>Shape the design with an agent. Steer it with comments.</span></li><li class="ch1"><span class="cbar" aria-hidden="true"><i></i></span><b>02 · Break down</b><span>Agents split it into stories, each with a spec and acceptance criteria.</span></li><li class="ch2"><span class="cbar" aria-hidden="true"><i></i></span><b>03 · Autopilot</b><span>Every card gets its own agent, your checks and a reviewer agent.</span></li><li class="ch3"><span class="cbar" aria-hidden="true"><i></i></span><b>04 · Ship</b><span>Verified work opens a pull request and merges, until the board is done.</span></li><li class="clock"><span class="tmr" aria-hidden="true"></span><small>10-second tour</small><button type="button" class="hx-pp" :aria-pressed="paused" @click="toggleFilm"><svg v-if="paused" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5v13l11-6.5z"></path></svg><svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.5v13M15.5 5.5v13"></path></svg>{{ paused ? 'Play' : 'Pause' }}</button></li></ol>
        </div>
      </section>

      <!-- THE LOOP: what "Developer Cowork" means -->
      <section class="sec alt" id="cowork">
        <div class="wrap">
          <div class="sec-head">
            <span class="label go"><i></i>Developer Cowork</span>
            <h2><span class="s">One workspace for the plan,</span> <span class="s">the agents and the review.</span></h2>
            <p>Writing the code is one part of shipping it. Someone has to decide what gets built, and someone has to check the result. oIDE keeps all three in one window, and your agents take part in each. Once you trust the line, a board can run all three on its own.</p>
          </div>
          <div class="doors four">
            <a href="#plan" @click="section('cowork', 'plan')"><em class="step">01 · Plan</em><b>Decide what gets built</b><span>Keep the work on a board and write the spec as a design, a doc or a whiteboard. Your agents read and write all of them.</span><code>Plan in oIDE →</code></a>
            <a href="#direct" @click="section('cowork', 'direct')"><em class="step">02 · Direct</em><b>Hand it to an agent</b><span>Start a session for each task, across all your repos. The wall shows who is working and who needs you.</span><code>The agent wall →</code></a>
            <a href="#review" @click="section('cowork', 'review')"><em class="step">03 · Review</em><b>Check it, then merge</b><span>Each agent works in its own worktree. Comment on the diff, the agent fixes it, and nothing reaches main until you say so.</span><code>Review and merge →</code></a>
            <a href="#autopilot" @click="section('cowork', 'autopilot')"><em class="step">04 · Autopilot</em><b>Let the board run it</b><span>Approve cards into the queue. Autopilot starts the agents, the gate verifies their work, and verified work opens its own pull request.</span><code>The Autopilot line →</code></a>
          </div>
        </div>
      </section>

      <!-- PLAN -->
      <section class="sec" id="plan">
        <div class="wrap">
          <div class="sec-head">
            <span class="label"><i></i>Plan</span>
            <h2>Give every agent a plan to work from.</h2>
            <p>An agent does its best work from a clear brief. In oIDE the brief sits next to the code, as boards, designs, docs and whiteboards that you and your agents both edit.</p>
          </div>

          <article class="feat">
            <div class="feat-head">
              <span class="label"><i></i>Artifacts</span>
              <h3>Designs, docs and whiteboards next to the code</h3>
              <div class="feat-body">
                <p>Import artifacts from claude.ai or let an agent write one. Hand a design to an agent as its spec, and see which agents are reading or writing each artifact.</p>
                <ul class="ticks">
                  <li>Open an artifact and tell its agent what to change, or pin a comment on the preview.</li>
                  <li>Every change is a version you can compare or restore.</li>
                </ul>
              </div>
            </div>
            <figure class="fig">
              <div class="shot"><img :src="img('artifacts.jpg')" width="2766" height="972" loading="lazy" alt="Artifacts library with design, doc and whiteboard cards from three projects. The selected design, Main window v2, is synced from claude.ai and read by two agents, with buttons Open, Give to an agent and Open in claude.ai." /></div>
              <figcaption><b>Artifacts.</b> "Give to an agent" starts a new agent with the artifact attached.</figcaption>
            </figure>
          </article>

          <article class="feat split">
            <div class="feat-copy">
              <span class="label go"><i></i>Boards</span>
              <h3><span class="s">One board,</span> <span class="s">kept by you and your agents</span></h3>
              <p>The project backlog lives in oIDE now, as a board. You and your agents both add items and keep them in order, and agents do the upkeep. When an item is ready, start an agent on it from the board, or move it into the queue and let <a href="#autopilot" @click="section('plan', 'autopilot')">Autopilot</a> start it.</p>
              <ul class="ticks">
                <li>Agents write up new items and link the design or doc that describes them.</li>
                <li>GitHub issues with a label arrive as cards, read through your own <span class="mono">gh</span>.</li>
                <li>You decide what goes in and what comes first. Cards can wait for others with Blocked by.</li>
                <li>Start an agent session from any item, with the item and its spec as the goal.</li>
              </ul>
            </div>
            <figure class="fig">
              <div class="shot mock" role="img" aria-label="Drawing of an oIDE board for the project billing-api. Five items, each with a number, a title, where it came from and a status. Two are ready and have a Start agent button. One has an agent working on it that asked a question, one is ready for review, and one is being written up by an agent.">
                <div class="mock-bar"><b>Board</b><span class="proj">billing-api</span><span class="mock-pm"><i></i>An agent sorted 3 items · 12 min ago</span></div>
                <ul class="mock-rows">
                  <li v-for="b in board" :key="b.id" :class="{ next: b.next }">
                    <span class="id">#{{ b.id }}</span>
                    <div class="what"><b>{{ b.title }}</b><small>{{ b.from }}</small></div>
                    <div class="do"><span class="st" :class="b.st"><i></i>{{ b.status }}</span><span v-if="b.act" class="act" :class="{ primary: b.next }">{{ b.act }}</span></div>
                  </li>
                </ul>
              </div>
              <figcaption><b>Boards.</b> Start an agent from any ready item, and its status follows the agent.</figcaption>
            </figure>
          </article>
        </div>
      </section>

      <!-- DIRECT -->
      <section class="sec alt" id="direct">
        <div class="wrap">
          <div class="sec-head">
            <span class="label go"><i></i>Direct</span>
            <h2><span class="s">Hand out goals.</span> <span class="s">Step in only when asked.</span></h2>
            <p>The wall shows every agent you have running. Most of the time you just watch. When one of them needs you, it says so.</p>
          </div>

          <article class="feat">
            <div class="feat-head">
              <span class="label hold"><i></i>The wall</span>
              <h3>An agent that needs you shows it on its tile</h3>
              <div class="feat-body">
                <p>Three things stop an agent: it wants permission, it has a question, or it is finished. Each one shows up in color on the wall, and you deal with it right there. <span class="kbd">N</span> jumps to the next agent that is waiting.</p>
              </div>
            </div>
            <div class="fig tiles">
              <figure class="tile">
                <div class="shot"><img :src="img('tile-permission.jpg')" width="836" height="592" loading="lazy" alt="Agent tile marked Needs permission: a subagent wants to run npm install node-pty. Buttons: Allow once, Always in oide, Deny." /></div>
                <b><i></i>Needs permission</b>
                <span>Allow once, always allow in this project, or deny. The prompt names the subagent that asked.</span>
              </figure>
              <figure class="tile">
                <div class="shot"><img :src="img('tile-question.jpg')" width="836" height="540" loading="lazy" alt="Agent tile marked Has a question, asking whether invoice dates should use the customer's timezone or UTC, with a reply box and a Send button." /></div>
                <b><i></i>Has a question</b>
                <span>Type the answer on the tile. The agent picks up where it stopped.</span>
              </figure>
              <figure class="tile">
                <div class="shot"><img :src="img('tile-review.jpg')" width="836" height="540" loading="lazy" alt="Agent tile marked Ready for review with a summary, 8 files changed, and buttons Review diff and Open PR." /></div>
                <b class="review"><i></i>Ready for review</b>
                <span>Read the agent's summary, then open the diff or go straight to a pull request.</span>
              </figure>
            </div>
          </article>

          <article class="feat split">
            <div class="feat-copy">
              <span class="label"><i></i>Spawn</span>
              <h3>Start an agent with a goal, a mode and a budget</h3>
              <p>Describe the outcome and attach what the agent should read. Then choose Claude Code, Codex or Antigravity, how much freedom it gets and how much of your plan it may spend.</p>
              <ul class="ticks">
                <li>Attach a design, a doc, a file or a URL as context.</li>
                <li>Every Claude Code permission mode, from Manual to Bypass, with Auto as the default. Codex agents get Codex's own approval policy and sandbox.</li>
                <li>Cheap, Balanced or Quality decides which model leads and which ones do the subagent work.</li>
                <li>Run the same goal as several parallel attempts and keep the best one.</li>
                <li>Save the goal as a schedule: every weekday at 07:00, or every six hours. Each run is a normal agent in its own worktree.</li>
                <li>Signed in to more than one Claude subscription? Choose which one this agent runs on, and its usage counts against that plan.</li>
              </ul>
            </div>
            <figure class="fig">
              <div class="shot fade"><img :src="img('spawn.jpg')" width="1440" height="1160" loading="lazy" alt="Spawn an agent dialog: a goal, context chips, project and worktree pickers, five permission modes with Auto selected, and model presets Cheap, Balanced, Quality and Custom." /></div>
            </figure>
          </article>

          <article class="feat">
            <div class="feat-head">
              <span class="label"><i></i>Focus view</span>
              <h3><span class="s">Open one agent.</span> <span class="s">Keep the other five in reach.</span></h3>
              <div class="feat-body">
                <p>The focus view has the full transcript, the plan, the changed files and a real terminal. Subagents get their own cards and a timeline, each with its model, effort and token count.</p>
                <ul class="ticks">
                  <li><span class="kbd">J</span> <span class="kbd">K</span> move between agents without going back to the wall.</li>
                  <li>A context ring per agent. Compact the conversation when it fills up.</li>
                </ul>
              </div>
            </div>
            <figure class="fig">
              <div class="shot"><img :src="img('focus.jpg')" width="2334" height="1520" loading="lazy" alt="Focus view of the agent 'Wire the Claude Code CLI bridge': the transcript with file edits and three subagent cards, and a Subagents panel with a timeline and each subagent's model, status and tokens." /></div>
              <figcaption><b>Focus view.</b> The lead agent's transcript on the left, its three subagents on the right.</figcaption>
            </figure>
          </article>

          <article class="feat split rev">
            <div class="feat-copy">
              <span class="label go"><i></i>Files · new</span>
              <h3><span class="s">Open any file.</span> <span class="s">Fix an image on the spot.</span></h3>
              <p>Images and SVGs open as a preview, with tools to crop, resize, convert and optimize them before an agent ships them. Files from outside your projects open too, straight from your file manager.</p>
              <ul class="ticks">
                <li>Crop to a ratio, resize, convert to PNG, JPEG, WebP or ICO, or optimize for the web. Save a copy or replace the original.</li>
                <li>An SVG shows its source beside the live image as you edit it.</li>
                <li>On Windows the installer can make oIDE the default editor for .js, .ts, .html, .css and .md files. It is off unless you tick it.</li>
              </ul>
            </div>
            <figure class="fig">
              <div class="shot mock" role="img" aria-label="Drawing of the Edit image panel in oIDE's Files view for hero.png in web-app, 2400 by 1600 pixels and 1.8 MB. Four tools are listed: Crop set to 16:9, Resize set to 50 percent, Format set to WebP at 80 percent, and Optimize for web, which makes the file 212 KB, with an Apply button.">
                <div class="mock-bar"><b>Edit image</b><span class="proj">web-app/public/hero.png</span><span class="mock-pm"><i></i>2400 × 1600 · 1.8 MB</span></div>
                <ul class="mock-rows">
                  <li v-for="t in imageTools" :key="t.id" :class="{ next: t.next }">
                    <span class="id">{{ t.id }}</span>
                    <div class="what"><b>{{ t.name }}</b><small>{{ t.note }}</small></div>
                    <div class="do"><span class="st" :class="t.st"><i></i>{{ t.value }}</span><span v-if="t.act" class="act primary">{{ t.act }}</span></div>
                  </li>
                </ul>
              </div>
              <figcaption><b>Image tools.</b> The result line shows the new size and weight before you save.</figcaption>
            </figure>
          </article>
        </div>
      </section>

      <!-- REVIEW -->
      <section class="sec" id="review">
        <div class="wrap">
          <div class="sec-head">
            <span class="label review"><i></i>Review</span>
            <h2>Nothing reaches main until you say so.</h2>
            <p>Every agent works on its own branch in its own git worktree. You review the result the way you would review a teammate's pull request.</p>
          </div>

          <article class="feat">
            <div class="feat-head">
              <span class="label review"><i></i>Source control</span>
              <h3>Every project, every worktree, one screen</h3>
              <div class="feat-body">
                <p>See what each agent changed, which branches are behind, and what is ready for review. oIDE warns you when two agents edit the same file, before it turns into a merge conflict.</p>
                <ul class="ticks">
                  <li>Main ahead of origin and behind it? Pull asks whether to rebase or merge, then pushes. A conflict changes nothing, and an agent can combine both sides in its own worktree.</li>
                </ul>
              </div>
            </div>
            <figure class="fig">
              <div class="shot"><img :src="img('source-control.jpg')" width="2766" height="992" loading="lazy" alt="Source control screen: the oide project with its main branch state and three agent worktrees with status and diff stats, a review queue, and a heads-up that two worktrees change the same file." /></div>
              <figcaption><b>Source control.</b> One card per repository. The heads-up on the right appeared because two agents both edited <span class="mono">package.json</span>.</figcaption>
            </figure>
          </article>

          <article class="feat split rev">
            <div class="feat-copy">
              <span class="label review"><i></i>Review</span>
              <h3><span class="s">Comment on the diff.</span> <span class="s">The agent fixes it.</span></h3>
              <p>Leave comments on lines and send them back as one round of feedback. The agent revises in the same worktree. When you are happy, open a pull request or merge locally.</p>
              <ul class="ticks">
                <li>The agent's summary, the checks oIDE ran and screenshots of the running app sit next to the diff.</li>
                <li>Unified or split view, with a Viewed mark per file.</li>
              </ul>
            </div>
            <figure class="fig">
              <div class="shot"><img :src="img('review.jpg')" width="1646" height="1172" loading="lazy" alt="A diff of retry.ts with added lines in green, and an inline comment box on line 12 saying: Add jitter so retries from many events don't line up. Button: Add to feedback." /></div>
            </figure>
          </article>
        </div>
      </section>

      <!-- AUTOPILOT: the board runs the line -->
      <section class="sec alt factory" id="autopilot">
        <div class="wrap">
          <div class="sec-head">
            <span class="label go"><i></i>Autopilot</span>
            <h2><span class="s">Approve the card.</span> <span class="s">The line does the rest.</span></h2>
            <p>Switch a board to Autopilot and oIDE runs it as a software factory, on your own plans. Every card you approve into the queue starts an agent. A verification gate checks the work until it is Verified, and verified work opens its own pull request. You decide what goes in, and nothing leaves the line that the gate did not pass.</p>
          </div>

          <ol class="line" aria-label="The Autopilot line, in six stations">
            <li v-for="st in line" :key="st.by" :class="{ opt: st.opt }"><span class="rail" aria-hidden="true"><i></i></span><em class="by" :class="{ you: st.you }">{{ st.by }}</em><b>{{ st.name }}</b><span>{{ st.text }}</span></li>
          </ol>
          <p class="line-note">Stations 04, 05 and 06 stay off until you turn them on. Without the reviewer agent the gate runs the checks alone, and without 05 and 06 the line stops at Verified and waits for you in Review.</p>

          <figure class="fig">
            <div class="shot mock kb" role="img" aria-label="Drawing of the billing-api board with Autopilot switched on. The header reads: Next, Add proration to plan changes, waiting for a free slot, and Ready 9 of 9. Five columns: Proposed with two cards, one imported from GitHub issue 212; Queue with two approved cards, the first marked Next and the second blocked; In progress with two cards started by Autopilot, one on Codex and one fixing failed checks on Claude Code; In review with a Verified card and its pull request 318; and Shipped with two merged cards. The status bar reads Autopilot, 2 running, 1 waiting, with a Pause button, and plan meters for Claude Max and Codex.">
              <div class="mock-bar"><b>Board</b><span class="proj">billing-api</span><span class="ap"><span class="sw on"></span>Autopilot</span><span class="kb-line">Next: Add proration to plan changes · waiting for a free slot</span><span class="mock-pm"><i></i>Ready: 9 of 9</span></div>
              <div class="kb-cols">
                <div v-for="col in kanban" :key="col.name" class="kb-col" :class="{ q: col.q }">
                  <h5>{{ col.name }}<span>{{ col.cards.length }}</span></h5>
                  <div v-for="c in col.cards" :key="c.title" class="kc" :class="c.cls">
                    <b>{{ c.title }}</b><small>{{ c.note }}</small>
                    <div v-if="c.chips" class="chips"><span v-for="ch in c.chips" :key="ch.t" class="chip" :class="ch.c"><i v-if="ch.dot"></i>{{ ch.t }}</span></div>
                  </div>
                </div>
              </div>
              <div class="kb-status"><span class="ap-st"><i></i>Autopilot · 2 running · 1 waiting</span><span class="kb-btn">Pause</span><span class="meter">Claude Max<span class="bar"><i style="width: 62%"></i></span>62%</span><span class="meter">Codex<span class="bar"><i style="width: 18%"></i></span>18%</span></div>
            </div>
            <figcaption><b>A board on Autopilot.</b> The Next chip marks the card that starts when a slot frees up. Each card follows its agent through the gate to Shipped.</figcaption>
          </figure>

          <article class="feat split">
            <div class="feat-copy">
              <span class="label review"><i></i>Verification gate</span>
              <h3><span class="s">Done means Verified,</span> <span class="s">not "the agent says so"</span></h3>
              <p>When an agent submits, the gate takes over: check, review, send back, until the work is Verified or needs a person. It runs for agents you start by hand too.</p>
              <ul class="ticks">
                <li>Checks come from the project's <span class="mono">.oide/checks.json</span> in your main checkout, accepted once per computer. An agent can't edit its way past them.</li>
                <li>Turn on the reviewer agent and it reads the card's acceptance criteria, the diff and the screenshots the agent took of its running app.</li>
                <li>Work that touches <span class="mono">.github/workflows</span>, <span class="mono">.oide</span> or paths you add always waits for a person.</li>
                <li>Change Verified work and the gate runs again on its own.</li>
              </ul>
            </div>
            <figure class="fig">
              <div class="shot mock" role="img" aria-label="Drawing of the verification gate for the card Retry failed Stripe webhooks. Round 1: the checks oIDE ran found a failing test and sent the work back. Round 2: the reviewer agent found one acceptance criterion unmet and sent it back. Round 3: four of four checks passed and the reviewer agent found all four criteria met, after checking three screenshots. The gate reads Verified, and oIDE opened pull request 318.">
                <div class="mock-bar"><b>Verification</b><span class="proj">Retry failed Stripe webhooks</span><span class="mock-pm"><i></i>Verified after 2 rounds of fixes</span></div>
                <ul class="mock-rows">
                  <li v-for="(r, i) in gate" :key="i" :class="{ next: r.next }">
                    <span class="id">{{ r.id }}</span>
                    <div class="what"><b>{{ r.name }}</b><small>{{ r.note }}</small></div>
                    <div class="do"><span class="st" :class="r.st"><i></i>{{ r.status }}</span><span v-if="r.act" class="act primary">{{ r.act }}</span></div>
                  </li>
                </ul>
              </div>
              <figcaption><b>The gate.</b> Every round is on the card, so you can see why work was sent back.</figcaption>
            </figure>
          </article>

          <article class="feat split rev">
            <div class="feat-copy">
              <span class="label hold"><i></i>Governor</span>
              <h3><span class="s">It spends your plan</span> <span class="s">the way you would</span></h3>
              <p>Autopilot starts one agent at a time and holds whenever a limit says so. The board says what it is waiting for, and Pause in the status bar holds every board at once.</p>
              <ul class="ticks">
                <li>Holds at 80% of your Claude plan's usage window, after 20 starts per board a day, and when 5 of its agents wait for you. All three are settings.</li>
                <li>Waits out rate limits, respects Max running, and starts at most one agent a minute per account.</li>
                <li>The readiness panel lists the nine switches the line needs, each with the button that sets it.</li>
              </ul>
            </div>
            <figure class="fig">
              <div class="shot mock" role="img" aria-label="Drawing of the Autopilot readiness panel for the billing-api board, reading Ready 8 of 9. Project, Board, Checks, Gate, Human paths, Landing and Limits are ready. Cards is missing, because one queued card has no acceptance criteria, with an Open it button. Merge is off, so you merge by hand.">
                <div class="mock-bar"><b>Autopilot readiness</b><span class="proj">billing-api</span><span class="mock-pm"><i></i>Ready: 8 of 9</span></div>
                <ul class="mock-rows">
                  <li v-for="r in readiness" :key="r.id" :class="{ next: r.next }">
                    <span class="id">{{ r.id }}</span>
                    <div class="what"><b>{{ r.name }}</b><small>{{ r.note }}</small></div>
                    <div class="do"><span class="st" :class="r.st"><i></i>{{ r.status }}</span><span v-if="r.act" class="act primary">{{ r.act }}</span></div>
                  </li>
                </ul>
              </div>
              <figcaption><b>Readiness.</b> Each line opens the setting that fixes it.</figcaption>
            </figure>
          </article>

          <ul class="facts">
            <li><b>Only cards you approved</b><span>Agents can write up cards, but only a person on this computer can approve one into the queue. If an agent or a pull changes a card, its approval no longer holds.</span></li>
            <li><b>Never Bypass, no answers on your behalf</b><span>Autopilot agents start in Auto at most, ask you for permissions and questions like any agent, and can't start agents of their own.</span></li>
            <li><b>Yours to switch on</b><span>Autopilot is off for every board until you turn it on, on this computer. No agent, extension or file can switch it, and it runs only while oIDE is open.</span></li>
          </ul>
        </div>
      </section>

      <!-- EXTEND -->
      <section class="sec" id="extend">
        <div class="wrap">
          <div class="sec-head">
            <span class="label hold"><i></i>Extend</span>
            <h2>Give each agent the right tools and the right model.</h2>
            <p>An agent is only as good as what it can reach. oIDE has a marketplace of tools made for agents, connects any MCP server, and lets you choose which model does which job.</p>
          </div>

          <article class="feat">
            <div class="feat-head">
              <span class="label hold"><i></i>Marketplace</span>
              <h3>A marketplace where the customer is the agent</h3>
              <div class="feat-body">
                <p>Extensions add tools that agents can call: inspect a database, preview the app in a browser, deploy a branch. Every extension declares what its tools do. Read-only tools just run. Tools that change things ask first.</p>
              </div>
            </div>
            <figure class="fig">
              <div class="shot"><img :src="img('marketplace.jpg')" width="2766" height="1120" loading="lazy" alt="Extension marketplace listing agent tools: Postgres inspector, Browser preview, Preview deploys, Git, Error tracker and a custom Team wiki. A detail panel lists the three read-only tools Postgres inspector gives agents and the projects it is enabled for." /></div>
              <figcaption><b>Marketplace.</b> Install per project. The panel on the right lists exactly which tools an extension hands to agents.</figcaption>
            </figure>
          </article>

          <article class="feat split">
            <div class="feat-copy">
              <span class="label hold"><i></i>Custom tools</span>
              <h3><span class="s">Not in the marketplace?</span> <span class="s">Paste the URL.</span></h3>
              <p>Give oIDE the address of any MCP server. It works out how to connect, how to sign in and which tools the server offers.</p>
              <ul class="ticks">
                <li>Imports the servers you already set up in other apps on this computer.</li>
                <li>Switch single tools off, or make one ask first.</li>
                <li>Keep it to yourself, or share it with the project through git.</li>
              </ul>
            </div>
            <figure class="fig">
              <div class="shot fade"><img :src="img('add-custom.jpg')" width="1440" height="1280" loading="lazy" alt="Add a custom tool dialog. After pasting an MCP server URL, oIDE reports the server it reached, that it uses OAuth sign-in, and six tools found, each labelled read only or asks first." /></div>
            </figure>
          </article>

          <article class="feat split rev">
            <div class="feat-copy">
              <span class="label hold"><i></i>Models</span>
              <h3>Decide where your usage goes</h3>
              <p>A preset sets which model leads and which models take the simple, standard and complex subagent tasks, each with its own effort level. Add a local or self-hosted model and it shows up in every picker. Presets are for Claude Code. Codex and Antigravity agents run one model each, picked in Spawn.</p>
              <div class="usage">
                <div class="shot"><img :src="img('statusbar.jpg')" width="1008" height="52" loading="lazy" alt="Status bar reading: Max plan, Session 62 percent, Week 38 percent, 3 projects open." /></div>
                <span>Claude Code's session and weekly usage, and Codex's plan usage, stay in the status bar, so you see what a wall of agents costs you.</span>
              </div>
            </div>
            <figure class="fig">
              <div class="shot"><img :src="img('models.jpg')" width="1584" height="1000" loading="lazy" alt="Models settings. The Balanced preset uses Opus as orchestrator and routes simple subagent tasks to Haiku, standard tasks to Sonnet and complex tasks to Opus, each with an effort level." /></div>
            </figure>
          </article>
        </div>
      </section>

      <!-- TEAMS: oIDE on a server, each teammate on their own Claude plan -->
      <section class="sec alt" id="team">
        <div class="wrap">
          <div class="sec-head">
            <span class="label go"><i></i>Teams · new</span>
            <h2><span class="s">Run it on a server.</span> <span class="s">Work in it together.</span></h2>
            <p>oIDE now runs in a web browser too. Start it with Docker Compose on a server you control, and your team opens the same oIDE in the browser, behind a password, with each teammate's Claude subscription side by side.</p>
          </div>

          <article class="feat split">
            <div class="feat-copy">
              <span class="label"><i></i>Team server</span>
              <h3>One IDE for the whole team</h3>
              <p>Docker Compose starts oIDE behind nginx with a password (HTTP basic auth), and everyone opens it in their browser. The agent wall, the boards, the artifacts and the reviews are shared, so you see each other's agents and can pick up where a teammate left off.</p>
              <ul class="ticks">
                <li>Each teammate adds their own Claude Code account and signs in from a terminal inside oIDE, through Anthropic's own flow.</li>
                <li>Choose which account each agent runs on; the status bar shows how much of each plan is used.</li>
                <li>Code, sessions and sign-ins stay in Docker volumes on your server. Put HTTPS in front of it before you open it to the internet.</li>
              </ul>
              <span class="cmd-label">In a clone of the oIDE repo, after you copy .env.example to .env</span>
              <div class="cmd">
                <code>{{ dockerCmd }}</code>
                <button type="button" aria-label="Copy the Docker Compose command" @click="copy('docker', dockerCmd, 'team')">{{ copied === 'docker' ? 'Copied' : 'Copy' }}</button>
              </div>
              <p class="os-req"><a :href="withBase('/guide/run-on-a-server')" @click="docs('team', 'run-on-a-server')">Run oIDE on a server</a>: settings, sign-in and security.</p>
            </div>
            <figure class="fig">
              <div class="shot mock" role="img" aria-label="Drawing of the Claude Code accounts on an oIDE server at oide.acme.dev, with nine agents running. Four teammates' accounts are listed, each with its owner, the projects and number of agents that run on it, and how much of its weekly usage is used. One plan is near its limit.">
                <div class="mock-bar"><b>Accounts</b><span class="proj">oide.acme.dev</span><span class="mock-pm"><i></i>4 accounts · 9 agents running</span></div>
                <ul class="mock-rows">
                  <li v-for="a in accounts" :key="a.id" :class="{ next: a.next }">
                    <span class="id">{{ a.id }}</span>
                    <div class="what"><b>{{ a.name }}</b><small>{{ a.from }}</small></div>
                    <div class="do"><span class="st" :class="a.st"><i></i>{{ a.status }}</span><span class="use">{{ a.use }}</span></div>
                  </li>
                </ul>
              </div>
              <figcaption><b>Accounts.</b> Every agent runs on the account you pick for it, and its usage counts against that plan.</figcaption>
            </figure>
          </article>
        </div>
      </section>

      <!-- HOW IT WORKS -->
      <section class="sec" id="how">
        <div class="wrap">
          <div class="sec-head">
            <span class="label"><i></i>How it works</span>
            <h2><span class="s">oIDE directs.</span> <span class="s">Your own CLI does the work.</span></h2>
            <p>oIDE has no model of its own and no sign-in of its own. It starts the Claude Code, Codex or Antigravity CLI you already installed, one process per agent, and shows you what each one is doing.</p>
          </div>
          <div class="flow">
            <div class="node"><span class="who">You</span><b>Set the goals</b><p>Spawn agents, answer them, review what they made.</p></div>
            <div class="link">goals, answers</div>
            <div class="node hub"><span class="who">oIDE</span><b>Runs the wall</b><p>Creates a worktree for each agent, starts a CLI process in it, and turns its event stream into a tile.</p></div>
            <div class="link">starts it, reads its events</div>
            <div class="yours">
              <span class="yours-tag">Your side: sign-in and tokens stay here</span>
              <div class="node"><span class="who">Your agent CLI</span><b>Does the work</b><p>The official <code>claude</code>, <code>codex</code> or <code>agy</code> CLI, unmodified, with its own permissions, hooks and settings.</p></div>
              <div class="link">your sign-in</div>
              <div class="node"><span class="who">Anthropic, OpenAI or Google</span><b>Your own plans</b><p>Usage counts against the subscription each agent runs on, the same way it does in a terminal.</p></div>
            </div>
          </div>
          <ul class="facts">
            <li><b>oIDE never holds your credentials</b><span>You sign in through Anthropic's, OpenAI's or Google's own flow in the CLI. oIDE does not read, store or send tokens.</span></li>
            <li><b>The same rules as your terminal</b><span>Permissions, hooks and project settings are the CLI's own. oIDE only shows the prompts.</span></li>
            <li><b>Local first, or self-hosted</b><span>Sessions, history and settings live on your machine, or on your own server when you run oIDE in Docker, and in each project's <span class="mono">.oide/</span> folder.</span></li>
          </ul>
        </div>
      </section>

      <!-- COMPARE -->
      <section class="sec alt" id="compare">
        <div class="wrap">
          <div class="sec-head">
            <span class="label"><i></i>Compare</span>
            <h2>Where oIDE fits</h2>
            <p>Plenty of tools run one coding agent well, and several run a few in parallel. oIDE is the workspace around them: shared specs, many sessions across all your projects, better tools, and a review before anything merges.</p>
          </div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col"><span class="sr-only">Capability</span></th>
                  <th scope="col" class="us">oIDE</th>
                  <th scope="col">AI code editors</th>
                  <th scope="col">Agent desktop apps</th>
                  <th scope="col">Terminal tabs</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in compare" :key="r.row">
                  <th scope="row">{{ r.row }}</th>
                  <td v-for="(c, i) in r.cells" :key="i" :class="{ us: i === 0 }"><span :class="c.v">{{ c.t }}</span></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="fine">These are categories, not specific products. Last checked December 2026. <a :href="`${repo}/issues`" @click="github('compare', 'issues')">Open an issue</a> if a row is out of date.</p>
        </div>
      </section>

      <!-- DOWNLOAD -->
      <section class="sec" id="download">
        <div class="wrap">
          <div class="sec-head">
            <span class="label go"><i></i>Download</span>
            <h2>Get oIDE for your desktop or your server</h2>
            <p>The same app on all three platforms, plus a Docker Compose setup that serves it to a browser, for teams. The desktop app checks for updates and asks before it installs one.</p>
          </div>
          <div class="os-grid">
            <div v-for="c in cards" :id="c.id" :key="c.id" class="os" :class="{ 'yours-os': os === c.os }">
              <div class="os-top"><h3>{{ c.title }}</h3><span v-if="os === c.os" class="os-flag">Your system</span></div>
              <a class="btn btn-primary" :href="installer[c.os]" @click="trackDownload('card', installer[c.os])">{{ c.button }}</a>
              <div class="os-alt"><a v-for="a in c.alt" :key="a.label" :href="a.href" @click="trackDownload('card-alt', a.href)">{{ a.label }}</a></div>
              <span class="cmd-label">Check the download against SHA256SUMS</span>
              <div class="cmd">
                <code>{{ c.cmd }}</code>
                <button type="button" :aria-label="`Copy the ${c.title} checksum command`" @click="copy(c.os, c.cmd, 'card')">{{ copied === c.os ? 'Copied' : 'Copy' }}</button>
              </div>
              <p class="os-req">{{ c.req }}</p>
            </div>
          </div>
          <div id="dl-docker" class="selfhost">
            <div class="selfhost-copy">
              <div class="os-top"><h3>Docker</h3><span class="os-flag">For teams · new</span></div>
              <p>Run oIDE on a server and open it in the browser, behind a password. Your team shares one IDE, each teammate on their own Claude subscription.</p>
            </div>
            <div class="selfhost-cmd">
              <span class="cmd-label">In a clone of the oIDE repo, after you copy .env.example to .env</span>
              <div class="cmd">
                <code>{{ dockerCmd }}</code>
                <button type="button" aria-label="Copy the Docker Compose command" @click="copy('docker', dockerCmd, 'download')">{{ copied === 'docker' ? 'Copied' : 'Copy' }}</button>
              </div>
              <p class="os-req">Docker Compose 2.17 or newer. Set a password in <span class="mono">.env</span>, then open port 8080. Notifications and auto-update stay in the desktop app. <a :href="withBase('/guide/run-on-a-server')" @click="docs('download', 'run-on-a-server')">Run oIDE on a server</a></p>
            </div>
          </div>
          <p class="need">
            <i aria-hidden="true"></i>
            <span><b>You also need Claude Code, Codex or Antigravity.</b> oIDE uses the CLI that you install and sign in to yourself: Claude Code on a Claude Pro or Max plan or an API key, Codex 0.172 or later on your ChatGPT plan, Antigravity on your Google account. Have more than one Claude subscription? oIDE can use them side by side. On first launch oIDE looks for all three and points you to the install guide if none is there. <a :href="withBase('/guide/getting-started')" @click="docs('download', 'getting-started')">Getting started</a></span>
          </p>
        </div>
      </section>

      <!-- OPEN SOURCE -->
      <section class="sec alt" id="open">
        <div class="wrap">
          <div class="sec-head">
            <span class="label"><i></i>Open source</span>
            <h2>Built in the open, extended by anyone</h2>
            <p>oIDE is MIT licensed. The app, the marketplace index and every first-party extension live on GitHub, and the community meets on Discord.</p>
          </div>
          <div class="doors four">
            <a :href="withBase('/guide/getting-started')" @click="docs('community', 'getting-started')"><b>Read the docs</b><span>Getting started, keyboard shortcuts, settings, and how agents, worktrees and permissions fit together.</span><code>Guide →</code></a>
            <a :href="withBase('/extensions/')" @click="docs('community', 'extensions')"><b>Write an extension</b><span>Package an MCP server or a view, declare its tools and what they are allowed to do, and publish it.</span><code>Extension author guide →</code></a>
            <a :href="withBase('/contributing')" @click="docs('community', 'contributing')"><b>Contribute</b><span>Pick up a good first issue, propose a feature, or share the techniques that make your agents better.</span><code>Contributing →</code></a>
            <a :href="discord" target="_blank" rel="noopener noreferrer" @click="track('discord', { place: 'community' })"><b>Join the Discord</b><span>Ask questions, show what your agents built, and talk with the people who make oIDE.</span><code>discord.gg/CNJC7vt9K5 →</code></a>
          </div>
        </div>
      </section>

      <!-- FAQ -->
      <section class="sec">
        <div class="wrap faq-grid">
          <div class="sec-head"><span class="label"><i></i>FAQ</span><h2>Questions people ask first</h2></div>
          <div class="faq">
            <details v-for="(f, i) in faq" :key="f.q" :open="i === 0"><summary>{{ f.q }}</summary><p>{{ f.a }}</p></details>
            <p class="faq-more">More in the <a :href="withBase('/faq')" @click="docs('faq', 'faq')">full FAQ</a>.</p>
          </div>
        </div>
      </section>

      <!-- CLOSE -->
      <section class="sec alt">
        <div class="wrap close">
          <h2><span class="s">Stop babysitting terminals.</span> <span class="s">Give your agents a place to work.</span></h2>
          <div class="dl">
            <a class="btn btn-primary btn-lg dl-main" :href="dlHref" @click="trackDownload('close', dlHref)">
              <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg><span>{{ dlLong }}</span>
            </a>
            <button class="btn btn-primary btn-lg dl-caret" type="button" :aria-expanded="menu === 'close'" aria-label="Choose another platform" @click="toggle('close')">
              <svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
            </button>
            <div v-if="menu === 'close'" class="dl-menu up">
              <a v-for="p in platforms" :key="p.os" :href="`#dl-${p.os}`" @click="pick('close', p.os)">{{ p.label }} <small>{{ p.note }}</small></a>
              <a href="#dl-docker" @click="pick('close', 'docker')">Docker <small>Self-host for a team</small></a>
            </div>
          </div>
        </div>
      </section>
    </main>

    <footer class="foot-band">
      <div class="wrap">
        <div class="foot">
          <div>
            <a class="brand" :href="withBase('/')"><img class="on-dark" :src="withBase('/logo-mark.svg')" width="24" height="24" alt="" /><img class="on-light" :src="withBase('/logo-mark-light.svg')" width="24" height="24" alt="" />oIDE</a>
            <p>The open-source Developer Cowork: one workspace for you, your team and your coding agents.</p>
          </div>
          <div>
            <h4>Product</h4>
            <ul>
              <li><a href="#plan" @click="section('footer', 'plan')">Features</a></li>
              <li><a href="#direct" @click="section('footer', 'direct')">The agent wall</a></li>
              <li><a href="#autopilot" @click="section('footer', 'autopilot')">Autopilot</a></li>
              <li><a href="#extend" @click="section('footer', 'extend')">Extensions</a></li>
              <li><a href="#team" @click="section('footer', 'team')">Teams</a></li>
              <li><a href="#download" @click="section('footer', 'download')">Download</a></li>
              <li><a :href="`${repo}/releases`" @click="github('footer', 'releases')">Release notes</a></li>
            </ul>
          </div>
          <div>
            <h4>Docs</h4>
            <ul>
              <li><a :href="withBase('/guide/getting-started')" @click="docs('footer', 'getting-started')">Getting started</a></li>
              <li><a :href="withBase('/guide/using-oide#keyboard')" @click="docs('footer', 'keyboard')">Keyboard shortcuts</a></li>
              <li><a :href="withBase('/extensions/')" @click="docs('footer', 'extensions')">Writing extensions</a></li>
              <li><a :href="withBase('/guide/run-on-a-server')" @click="docs('footer', 'run-on-a-server')">Run on a server</a></li>
              <li><a :href="`${repo}/blob/main/docs/wiki/index.md`" @click="github('footer', 'wiki')">Architecture wiki</a></li>
            </ul>
          </div>
          <div>
            <h4>Community</h4>
            <ul>
              <li><a :href="discord" target="_blank" rel="noopener noreferrer" @click="track('discord', { place: 'footer' })">Discord</a></li>
              <li><a :href="repo" @click="github('footer', 'repo')">GitHub</a></li>
              <li><a :href="`${repo}/discussions`" @click="github('footer', 'discussions')">Discussions</a></li>
              <li><a :href="`${repo}/issues`" @click="github('footer', 'issues')">Issues</a></li>
              <li><a :href="`${repo}/blob/main/SECURITY.md`" @click="github('footer', 'security')">Security policy</a></li>
            </ul>
          </div>
        </div>
        <p class="legal">oIDE is an independent open-source project released under the MIT License. It is not affiliated with, sponsored by or endorsed by Anthropic, OpenAI or Google. Claude and Claude Code are trademarks of Anthropic, PBC, Codex and OpenAI are trademarks of OpenAI, and Antigravity is a trademark of Google LLC. They are used here only to describe compatibility.</p>
      </div>
    </footer>
  </div>
</template>

<style scoped src="./site.css"></style>
<style scoped src="./hero.css"></style>
<style scoped src="./voice.css"></style>
