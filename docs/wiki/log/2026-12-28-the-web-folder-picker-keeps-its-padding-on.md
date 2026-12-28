## [2026-12-28] build | The web folder picker keeps its padding on a wide window

In web mode the folder and file picker had its padding under 700px only, so on a desktop browser the Go button and the list
lay against the dialog's border and the path row against the description. The same padding now holds at every width; the phone
is unchanged. `e2e/phone-dialogs.spec.ts` measures it at 1280 × 800 with a mouse. Page: [web-mode](../pages/web-mode.md#dialogs-on-a-phone).
