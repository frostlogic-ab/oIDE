## [2026-12-02] decision | Release 1.0.0 through release-please

oIDE moves from 0.12.0 to 1.0.0. Nothing is tagged or bumped by hand: the squash-merge commit of the
"prepare the 1.0.0 release" pull request carries a `Release-As: 1.0.0` footer, so release-please opens
(or updates) its release PR as "chore: release 1.0.0"; merging that PR creates the draft v1.0.0 release
and runs the installer build, as described in [release pipeline](../pages/release-pipeline.md#versions).

From 1.0.0 on, `feat!:` and `BREAKING CHANGE:` bump the major version; `bump-minor-pre-major` stays in
`release-please-config.json` but no longer applies. The version table in
[release pipeline](../pages/release-pipeline.md#versions), the README status and the `CHANGELOG.md`
header now say so.

Still open before or around 1.0 (maintainer): the trademark search for "oIDE"
([open questions](../pages/open-questions.md) 15 and 18).
