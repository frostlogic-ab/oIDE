// VitePress config for the oIDE docs site (https://getoide.com/, GitHub Pages custom domain).
// Build: pnpm docs:build   Dev: pnpm docs:dev   Deployed by .github/workflows/docs.yml.
import { defineConfig } from 'vitepress';

const repo = 'https://github.com/frostlogic-ab/oIDE';

// Umami website analytics for getoide.com. A separate Umami website from the desktop app's
// telemetry (OFFICIAL_UMAMI_WEBSITE_ID in packages/protocol/src/distribution.ts).
const umamiHost = 'https://data.frostlogic.se';
const umamiWebsiteId = '1c1217fb-e061-4b5c-a9c1-cd9b84b1cc1c';

export default defineConfig({
  title: 'oIDE',
  description: 'The open-source Developer Cowork: plan, run many Claude Code CLI agents in parallel across all your projects, and review every change, in one window.',
  lang: 'en-US',
  base: '/',
  cleanUrls: true,
  sitemap: { hostname: 'https://getoide.com' },
  lastUpdated: true,
  appearance: 'dark',
  head: [
    // Brand assets: docs/brand (copied to docs/site/public by tools/brand/build-brand.mjs).
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
    ['meta', { name: 'theme-color', content: '#0E1013' }],
    ['meta', { property: 'og:image', content: 'https://getoide.com/social-preview.png' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { property: 'og:title', content: 'oIDE' }],
    ['meta', { property: 'og:description', content: 'The open-source Developer Cowork: plan, run and review many Claude Code CLI agents in one window. MIT.' }],
    // Website analytics (getoide.com only; the desktop app loads no scripts, see guide/privacy.md):
    // the maintainers' Umami, page views and session replay.
    ['script', { defer: '', src: `${umamiHost}/script.js`, 'data-website-id': umamiWebsiteId }],
    ['script', { defer: '', src: `${umamiHost}/recorder.js`, 'data-website-id': umamiWebsiteId }],
  ],
  themeConfig: {
    // The title text is drawn by Layout.vue (the mark and "oIDE"), like the app header.
    siteTitle: false,
    logo: { light: '/logo-mark-light.svg', dark: '/logo-mark.svg', alt: '' },
    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '/guide/' },
      { text: 'Extensions', link: '/extensions/', activeMatch: '/extensions/' },
      { text: 'FAQ', link: '/faq' },
      { text: 'Contributing', link: '/contributing' },
      {
        text: 'Links',
        items: [
          { text: 'Releases', link: `${repo}/releases` },
          { text: 'Wiki (internals)', link: `${repo}/blob/main/docs/wiki/index.md` },
          { text: 'Marketplace index', link: 'https://github.com/oide-dev/oide-marketplace' },
          { text: 'Security policy', link: `${repo}/blob/main/SECURITY.md` },
        ],
      },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Start',
          items: [
            { text: 'Getting started', link: '/guide/getting-started' },
            { text: 'Using oIDE', link: '/guide/using-oide' },
            { text: 'Run on a server', link: '/guide/run-on-a-server' },
          ],
        },
        {
          text: 'Screens',
          collapsed: false,
          items: [
            { text: 'Wall', link: '/guide/screens/wall' },
            { text: 'Focus', link: '/guide/screens/focus' },
            { text: 'Spawn', link: '/guide/screens/spawn' },
            { text: 'Source control', link: '/guide/screens/source-control' },
            { text: 'Vault', link: '/guide/screens/vault' },
            { text: 'Review', link: '/guide/screens/review' },
            { text: 'Files', link: '/guide/screens/files' },
            { text: 'Artifacts', link: '/guide/screens/artifacts' },
            { text: 'Marketplace', link: '/guide/screens/marketplace' },
            { text: 'Settings', link: '/guide/screens/settings' },
          ],
        },
        {
          text: 'Concepts',
          items: [
            { text: 'Agents and permissions', link: '/guide/agents-and-permissions' },
            { text: 'Worktrees and review', link: '/guide/worktrees-and-review' },
            { text: 'SpannerCG', link: '/guide/spannercg' },
            { text: 'Security model', link: '/guide/security-model' },
            { text: 'Privacy and telemetry', link: '/guide/privacy' },
          ],
        },
      ],
      '/extensions/': [
        {
          text: 'Extension author guide',
          items: [
            { text: 'Overview', link: '/extensions/' },
            { text: 'Your first extension', link: '/extensions/first-extension' },
            { text: 'Manifest reference', link: '/extensions/manifest' },
            { text: 'Host API', link: '/extensions/api' },
            { text: 'MCP tools and risk labels', link: '/extensions/tools-and-risk' },
            { text: 'Commands, panels and settings', link: '/extensions/contributions' },
            { text: 'Capabilities and consent', link: '/extensions/capabilities' },
            { text: 'Developing and testing', link: '/extensions/developing' },
            { text: 'Packaging and publishing', link: '/extensions/publishing' },
          ],
        },
      ],
    },
    socialLinks: [{ icon: 'github', link: repo }],
    search: { provider: 'local' },
    editLink: {
      pattern: `${repo}/edit/main/docs/site/:path`,
      text: 'Edit this page on GitHub',
    },
    footer: {
      message: 'MIT licensed. oIDE is not affiliated with or endorsed by Anthropic.',
      copyright: 'Copyright (c) oIDE contributors',
    },
    outline: { level: [2, 3] },
  },
});
