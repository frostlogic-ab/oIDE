## [2026-12-27] build | Opening and managing artifacts from a phone

Card c_rnt80kbt9a. On a phone nothing in the Artifacts grid opened with one tap, its actions sat behind a right click, and only
files on the server could be imported.

- By touch a tap opens a card or folder. "…" on each has the right-click menu and Details, which is a sheet on a phone.
- Select picks several by tapping, with a bar to move or delete them. Toasts sit above the bar.
- The toolbar, tabs, search and the New artifact dialog fit 360px and are finger-sized.
- Web mode: Import takes files of the device the browser runs on. No new command: `artifacts.importFiles` has `uploads`, which
  main writes to a private temporary folder and imports through the same checks as picked files.
- With a mouse in a wide window, click and double click are as before.
- How an open artifact fits a phone is another card (c_5d7e7f73fv).
- Pages: [screen-artifacts](../pages/screen-artifacts.md#on-a-phone), [artifacts](../pages/artifacts.md),
  [phone](../pages/phone.md), [telemetry](../pages/telemetry.md).
- Tests: `e2e/phone-artifacts.spec.ts` and new cases in the unit tests of the screen, its dialogs and the handler.
