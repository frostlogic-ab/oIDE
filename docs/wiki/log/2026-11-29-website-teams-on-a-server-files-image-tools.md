## [2026-11-29] build | Website: teams on a server, Files image tools, Discord

Brought the "oIDE Website" design artifact (versions 14 to 16) and the home page in line with what
merged since the last site update (#84 to #98). Corrected the design's Docker copy to the real setup
(Docker Compose from a clone, nginx basic auth, no published image, each teammate on their own Claude
Code account), then ported it to `Landing.vue` and `site.css`: Teams section, Docker download card,
Discord in the nav, Open source and footer, a Files article (image tools, files from outside projects,
default editor), rebase or merge on a diverged main, Max running per account. New guide page
`guide/run-on-a-server.md`; Files, Source control and FAQ guide pages updated.
Pages: [docs-site](../pages/docs-site.md), [web-mode](../pages/web-mode.md).
