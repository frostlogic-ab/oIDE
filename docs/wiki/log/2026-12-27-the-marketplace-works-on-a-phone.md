## [2026-12-27] build | The Marketplace works on a phone

The categories, the list and the details stood side by side, so on a phone an extension could not be installed or removed. Now the
categories are a select above the list, the details open as a sheet with Install, Update and Uninstall always in view, and
Add custom fits the window above the keyboard. The desktop is unchanged.

- A tap on a risk label says what it means. In Add custom, where a tap changes the label, an info button explains it.
- Tool descriptions, which a tooltip holds on the desktop, are written out on a phone, in the install consent too.
- What was added with Add custom opens in the sheet; removing a custom server or a folder extension closes it.
- `extensions.spec.ts` sets its window's size: on a server without a display the window was too narrow for Focus's inspector.
- No new telemetry event: installs, updates and custom tools are observed in main.
- Tried in Chromium with touch, not on a real iPhone or Android phone.

Pages: [screen-marketplace](../pages/screen-marketplace.md#on-a-phone), [phone](../pages/phone.md), [testing](../pages/testing.md).
