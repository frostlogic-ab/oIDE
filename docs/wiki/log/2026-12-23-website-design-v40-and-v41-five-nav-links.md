## [2026-12-23] ingest | Website design v40 and v41: five nav links and a header that fits

The home page's header and footer links now follow the "oIDE Website" design (versions 40 and 41, unchanged
in the version 42 copy in `raw/design/website-2026-12-23/`).

- **Nav**: How it works (`#tour`, before `#how`), Voice, Autopilot, Teams, Docs. Features, Extensions and
  Compare left it.
- **Footer, Product**: Voice and Compare are new, "Features" is now Artifacts. Teams stays, although the
  design leaves it out.
- **Links**: links to GitHub pages open in a new tab, and Security policy goes to GitHub's
  `/security/policy` page. Docs links stay in the same tab.
- **Header fit**: the links hide at 960px (was 1000px), and Download is an icon at 480px and below. Five
  links leave room for labels, so GitHub, Discord and the system name shorten at 1080px (was 1180px).
- **Click events**: `section` gains `tour` and `voice` and loses `how`, which no link sends any more.

See [docs-site](../pages/docs-site.md).
