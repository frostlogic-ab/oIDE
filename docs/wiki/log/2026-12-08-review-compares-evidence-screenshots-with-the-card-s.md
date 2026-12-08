## [2026-12-08] build | Review compares evidence screenshots with the card's linked design

Review › Evidence gains **Compare with design** when the agent's board card links a design: the design
rendered by main at the screenshot's width, side by side or as an overlay with a slider, labelled with its
version ("Design v7"); a deleted or hidden design says so. Main: `review.designs` and
`review.designShot` (`DesignCompareService`, `services/design-compare.ts`), refused for any design not
linked on the agent's card, rendered through `captureArtifactPage`, cached per version, width and page.
The builder contract asks for screenshots at the design's widths, captioned with the design page they
match (`designCaptureContract`, shown only when the card links designs). Telemetry
`review_design_compare_opened { mode }`. Pages: [screen-review](../pages/screen-review.md#compare-with-design),
[verification](../pages/verification.md#evidence-screenshots-of-the-running-app),
[telemetry](../pages/telemetry.md); ADR 0041 amendment.

After review: Compare with design renders the design page the screenshot's caption names (with a Page
picker), at the CSS width the screenshot was captured at (captures now keep `pageWidth`); before an agent
is linked to its card, its prompt names only the designs of the card its own goal names. Covered end to
end in Electron by `e2e/design-compare.spec.ts`.
