## [2026-12-08] decision | The reviewer checks the built screens against the linked design

When the reviewed card links designs, the independent reviewer gets the design renders (the page each
screenshot's caption names, at its width: `DesignCompareService.forReview`) after the builder's screenshots as
images, and answers `design: { result: matches | minor | mismatch, findings }` in `submit_verdict` (required when
renders were attached). The verdict records `ReviewVerdict.design`, or "Not checked: no evidence" when the builder
handed over no screenshots (never a failure). A mismatch fails the verdict like an unmet criterion, and its
differences go back to the builder in the fix message once (`designSent`). Review shows the design verdict under
the reviewer verdict. `pageFromCaption` moved to `@oide/protocol`. Telemetry `reviewer_design_verdict { result }`.
Pages: [verification](../pages/verification.md#the-design-check),
[screen-review](../pages/screen-review.md#design-check), [telemetry](../pages/telemetry.md); ADR 0034 amendment
(2026-12-08).
