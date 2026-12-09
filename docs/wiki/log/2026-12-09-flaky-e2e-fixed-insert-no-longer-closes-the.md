## [2026-12-09] build | Flaky E2E fixed: Insert no longer closes the Layers panel the Layers test left open

`artifacts.spec.ts` "Insert" failed on its first attempt and passed on the retry. The cause: "Layers" runs just
before it in the same app and leaves the Layers panel open, which the app keeps across viewers
(`useArtifactFeedback` `layersOpen`). Insert's click on the toggle then closed the panel, so its Assets tab
never appeared. A retry starts a fresh app with the panel closed, so the retry passed. The order reproduced
it every time with retries off.

Both tests now open the panel with a helper that clicks only while the button is not
`aria-pressed` and then expects it pressed. With the fix, 11 of 12 runs of the two tests in order passed.
The one failure, on the first run after a build, was a different step: the Card block not showing in
Assets. A full run of the spec with retries off passed both tests. The rule is now in
[testing](../pages/testing.md#e2e-playwright-for-electron-appsdesktope2e). The same full run showed two
other first-attempt failures (Styles, Design panel), filed as their own cards.

Merged with main: the same fix landed there first (`openLayers(viewer)`, b217df26a), so the spec keeps main's
helper. This entry and the testing page note are what this branch adds.
