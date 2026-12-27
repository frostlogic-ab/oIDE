# oIDE on a phone

The rules for every screen in a narrow window or under a finger, and how to test them. They came with card c_lmgnhc5qa4,
which did the shared parts (`@oide/ui`); each screen's own layout is its own card. A phone reaches oIDE through
[web mode](web-mode.md).

## Two questions, two variants

| Question | Class variant | In code | Decides |
| --- | --- | --- | --- |
| Is the window narrower than 700px? | `phone:` | `usePhone()` (`renderer/src/lib/phone.ts`), `isPhone()` | size and layout |
| Is the main pointer a finger (`pointer: coarse`)? | `touch:` | `isTouch()` | hit areas, press handling |

Do not mix them up: a tablet has a finger and a wide window, a narrow desktop window has a mouse. The variants are in
`packages/ui/src/tokens.css`, the same queries for code in `packages/ui/src/touch.ts` (`test/phone-rules.test.ts` keeps
them equal). Prefer a variant; use `usePhone()` only where a phone renders something else. Without either, nothing
may change: with a mouse at 1280px every size stays as it is on the canvas.

## Fields and buttons

- **44px for a finger.** Every kit control is at least 44px high on `touch:` (`touch:min-h-11`). A minimum beats the
  heights callers set (`!h-6`), so no caller has to do anything. Your own `<button>` needs the class too.
- **Where 44px does not fit**, keep the look and enlarge the hit area:
  `touch:relative touch:after:absolute touch:after:-inset-3` on a 20px button (`InfoTip`, a `Chip`'s ×). Hit areas of
  neighbours must not overlap, and a box that clips cuts them.
- **`touch:min-w-11` in a flex row needs `touch:shrink-0`.** It replaces the automatic minimum, so a label is squeezed
  instead of the row scrolling.
- **16px text in every field**, or an iPhone zooms the page when the field gets the focus. One rule in `tokens.css` does
  this for every `input`, `select` and `textarea`, shared or not. It is `!important` in the base layer, so it also beats a
  caller's `text-[13px]!` (between important rules the earlier layer wins): a field needs no class for it. Only Monaco's and
  Excalidraw's own fields keep their size.
- `SegmentedControl` scrolls sideways inside itself when it does not fit, with the picked option in view.

## The visible window

`100vh` on a phone includes the space under the browser's bars and the keyboard. Use the two variables of `tokens.css`:

- `--app-height`: the height a person sees (`100dvh` by default). `h-(--app-height)`, `max-h-[calc(var(--app-height)*0.7)]`.
- `--app-top`: where that part starts. A full-window layer is `fixed inset-x-0 top-(--app-top) h-(--app-height)`, not
  `fixed inset-0`.

**The keyboard.** Chrome shrinks the page for it (`interactive-widget=resizes-content` in the viewport tag of
`index.html`). Safari lays it over the page and moves the visible part, which only `window.visualViewport` tells:
`followVisualViewport()` (`renderer/src/lib/viewport.ts`, started in `main.tsx`) is the one place that follows it. On touch
it sets both variables, which size the app's root, and brings the focused field into view when the room shrinks. It ignores
two-finger zoom, and does nothing without touch. Do not listen to `visualViewport` anywhere else.

**Popups that stand on a field** (the `/` menu, the artifact picker) take `useRoomAbove` (`renderer/src/lib/roomAbove.ts`):
the height left above them, so their list scrolls instead of leaving the window.

**Dialogs.** `Dialog` fits the visible window: title and footer always show, the body scrolls. On `phone:` it takes the full
width, 8px from the edges, whatever its `width` or its minimum size. Sketch covers the whole visible window. Put the actions in `footer`, not at the end of the body.

## Long press and menus

A long press (about half a second without moving) opens the right-click menu. `useContextMenu` turns it on
(`packages/ui/src/longPress.ts`): iPhones send no `contextmenu` event, so the page sends one itself to the element under the
finger, and every `onContextMenu` handler works by touch with no change. Android sends its own; the first of the two counts
and the other is dropped.

- It does not click the row, select text or start a drag. Moving more than 10px (a scroll), a second finger or a short tap
  opens nothing.
- Fields, Monaco (`.monaco-editor`) and Excalidraw (`.excalidraw`) keep their own long press.
- A long press is invisible: whatever only a right-click menu offers also needs a visible way in (`···`).
- By touch a menu stays open when the page scrolls or resizes (opening it closes the keyboard, which does both); a finger
  that goes down outside closes it. `Menu` and `ContextMenu` stay inside the window and scroll when they are taller.
- Telemetry: `context_menu_opened` has `via: touch`.

**Tooltips** never show for a tap: nothing would close them. So a tooltip must not hold something a person needs on a phone.
A button that has nothing else to do passes `showOnTap` (with `portal`), as Settings' info buttons do. Hover styles do not
apply on touch either (Tailwind's `hover:` needs a pointer that hovers): what `group-hover:` reveals needs a `touch:` way too.

## Testing at phone size

`launchWebApp(env, { phone: true })` (`apps/desktop/e2e/web-app.ts`) opens the built web app at 390 × 844 with touch and the
mobile viewport. `apps/desktop/e2e/phone.ts` has:

- `phoneShot(page, area, name)`: saves `test-results/phone/<area>/<name>-<width>x<height>.png`.
- `expectInReach(pageOrBox)`: no visible button, link or field lies outside the window, or is cut off by a box that does
  not scroll to it.
- `expectFieldText(pageOrBox)`: every visible field has text of 16px or more. Call it on each form your card touches.
- `expectFingerSize(control)`: 44px high, or a hit area of that height.
- `touch(page, at, { path, holdMs })`: a real finger: tap, scroll or long press. `locator.tap()` is enough for a tap.

For the keyboard, make the window 390 × 420 (`page.setViewportSize`): that is Chrome's behaviour. Safari's is covered by
`viewport.test.ts` only: no test here runs in Safari, so check a real iPhone when you change it.

**Playwright empties `apps/desktop/test-results` at the start of every run** (`outputDir` in `playwright.config.ts`). Hand the
screenshots over straight after the run that made them: the next run of any spec deletes them. Two runs at the same time
need their own `--output`.

`phone-controls.spec.ts` covers the shared parts, and their desktop sizes with a mouse. From `apps/desktop`, after
`pnpm run build:web`: `pnpm exec playwright test e2e/phone-controls.spec.ts`.
