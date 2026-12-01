## [2026-12-01] build | Open PR button shows a loading state until the browser opens

Opening a pull request takes a while (commit leftovers, push, `gh pr create`, then the system
browser), and the Open PR buttons gave little sign of it. `Button` in `@oide/ui` gained a `loading`
prop: a spinner in the button's text colour replaces the icon, and the button is disabled and
`aria-busy`. The Wall tile / Focus suggestion ("Opening PR…") and the Review screen ("Opening…")
use it, and Review now awaits `shell.openExternal` instead of firing it, so both stay busy until the
browser has the page. See [screen-review](../pages/screen-review.md) and
[design-system](../pages/design-system.md).
