## [2026-12-23] ingest | Home page: Developer Cowork section and seven feature blocks removed

Source: the "oIDE Website" design artifact, versions 37 and 42. `Landing.vue` lost the Developer
Cowork section (`#cowork`) and seven blocks: Boards (Plan), Spawn and Files (Direct), the intro and
the diff-comments block (Review), the Governor with its readiness drawing (Autopilot), and Models
with the status bar picture (Extend). The five sections stay with the rest of their content.

- Review now starts with Source control; the design's `.wrap>.feat:first-child{margin-top:0}` keeps
  only the section's own padding above it.
- Removed with their last user: the `board`, `imageTools` and `readiness` arrays, the click-event
  places `cowork` and `plan` and the `section` value `review`, and the `.usage`, `.doors .step` and
  `.feat.split.rev` rules. The pictures in `docs/site/public/shots/` stay.
- Updated: [docs-site](../pages/docs-site.md).
