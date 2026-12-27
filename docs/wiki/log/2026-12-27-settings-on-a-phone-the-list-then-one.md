## [2026-12-27] build | Settings on a phone: the list, then one section

On a phone the list of sections and the section stood side by side, so most of a section could not be reached. Now the list fills the
screen, and a section opens in its place under a bar with Back and its name. The browser's Back returns to the list, and a link
to one setting opens its section with that setting in view. Rows put a control below its text when both do not fit, and the
fields, buttons and pills of Settings are 44px high on touch. The desktop is unchanged.

- A linked section goes Back to the list, not to the screen the link was on: the same as from the list.
- A field that saves when it loses the focus is saved when the section is left with the browser's Back too.
- No new telemetry event: screen views already carry the section.
- Tried in Chromium with touch, not on a real iPhone or Android phone.

Pages: [screen-settings](../pages/screen-settings.md#on-a-phone), [phone](../pages/phone.md).
