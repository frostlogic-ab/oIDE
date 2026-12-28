# oIDE on a phone

The rules for every screen in a narrow window or under a finger, and how to test them. They came with card c_lmgnhc5qa4,
which did the shared parts (`@oide/ui`); each screen's own layout is its own card. A phone reaches oIDE through
[web mode](web-mode.md).

## Two questions, two variants

| Question | Class variant | In code | Decides |
| --- | --- | --- | --- |
| Is the window narrower than 700px? | `phone:` | `usePhone()` (`renderer/src/lib/phone.ts`), `isPhone()` | size and layout |
| Is the main pointer a finger (`pointer: coarse`)? | `touch:` | `useTouch()` (`renderer/src/lib/phone.ts`), `isTouch()` | hit areas, press handling |

Do not mix them up: a tablet has a finger and a wide window, a narrow desktop window has a mouse. The variants are in
`packages/ui/src/tokens.css`, the same queries for code in `packages/ui/src/touch.ts` (`test/phone-rules.test.ts` keeps
them equal). Prefer a variant; use `usePhone()` only where a phone renders something else. Without either, nothing
may change: with a mouse at 1280px every size stays as it is on the canvas.

## The frame

On a phone `AppFrame` has no rail and no status bar. From top to bottom: the top bar, the screen, and `PhoneNav`
(`renderer/src/components/frame/PhoneNav.tsx`).

- **The bottom bar**: Agents, Artifacts (with its count of waiting artifact agents), Source control, Autopilot and **More**, 56px high.
  More opens a sheet with the [Vault](screen-vault.md#on-a-phone) (unless it is off), Files, Marketplace, Settings and every full-screen extension panel by name, then Status. The current
  screen has `aria-current="page"`, on the bar or in More; More itself then has `aria-current="true"`. A new item of the rail
  (`RAIL_TOP`, `RAIL_BOTTOM` in `screens/registry.tsx`) is on the bar unless `IN_MORE` (`PhoneNav.tsx`) lists it, in the order it has in More: there is no room for a sixth.
- **Status** (`StatusSheet.tsx`) is the status bar: the same parts from the same hooks (`useStatusData`, `useCliEntries`,
  `useAutopilotLine`, `useLandingLine`, `useGateBatchLine`), with what the bar keeps in tooltips and popovers as text. Something
  new in the status bar goes into both. `useStatusNeeds()` says what there needs the person (a CLI signed out or at its limit, a
  rate limit, Autopilot or Landing that waits for them, agents that wait for the locked [Vault](screen-vault.md)): the dot on More, and the words beside Status. A pause is no need.
- **A minimized Spawn draft** is a chip above the bar (`SpawnDockTab.tsx`).
- **With the on-screen keyboard open, bar and chip are gone** (`useKeyboardOpen()` in `lib/viewport.ts`). No browser says that the
  keyboard is open: it is when a field has the focus and the window is at least 120px lower than it was at this width. It follows the
  height, not the focus, so nothing moves under a finger that leaves a field.
- **Safe area**: without `viewport-fit=cover` the browser keeps the whole page inside it. The bar also pads itself with
  `env(safe-area-inset-bottom)`, for a page that may use it.
- **Lines at the bottom** (toasts, the connection banner, the driving banner, the voice lines, the orchestrator's countdown, which is
  the lowest) stand in one column, `BottomLines.tsx`, full width and 8px from the edges, above `--frame-bottom` (the measured height
  of bar and chip) and `--toast-lift` (what a screen has at its own lower edge), or `--panel-lift` in its place while the
  orchestrator's panel is open. In a window too low for everything the toasts shrink first, then that distance: the lines stay in view. A new line goes into `BottomLines`, never `fixed` at a place of its own: on a phone it would lie over the bar.
- **The top bar**: the command bar is an icon, the project scope a native select as wide as the chosen name. The select gives way
  first, then the title; the actions slot scrolls. Every button there is 44px, and a screen's action with a text needs an icon
  form at 360px (Files' Terminal).
- **The command bar** has the full width, Close in place of `Esc`, no key hints, and ends above the keyboard. Back closes it.

`PhoneSheet.tsx` is the sheet of More and Status: as high as its content, on the bottom bar. A screen's own panel uses the sheet
below, which has the whole screen area.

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

## Side panels are sheets

A panel (`ResizableAside`) has a minimum width that a phone does not have. With its `sheet` prop it is, on a phone only, a sheet
over the screen area (between the top bar and the bottom bar): full width, a title, a 44px Close, its own scrolling, no
resize handle. Closed, it is hidden and stays mounted. Without the prop the panel is what it always was. The Marketplace's
details are the example:

```tsx
const [detailsOpen, setDetailsOpen] = useState(false);

// Only on a phone: elsewhere the panel is beside main, and a window made narrow later must not open a sheet.
const select = (item) => { …; if (isPhone()) setDetailsOpen(true); };

<ResizableAside panel={PANELS.marketplaceDetails} aria-label="Extension details" className="flex flex-col gap-4 px-4"
  sheet={{ open: detailsOpen, onClose: () => setDetailsOpen(false), title: 'Extension details' }}>
```

- **The screen owns `open`.** Close, Esc and Back only call `onClose`. A panel that exists only while something is picked (a
  board's card) passes `open: true` and is unmounted by `onClose`.
- **The panel's own header** (its title, its Close) is `phone:hidden`: the sheet has one. Its other icon buttons go in `sheet.actions`,
  before Close (a board's card: Delete).
- **`MAIN_MIN_CLASS`** (`lib/panels.ts`) replaces `min-w-[360px]` on the screen's `<main>` and lifts it on a phone. Use it once
  every panel of the screen is a sheet: beside a panel that stays, main would shrink to nothing.
- **Never mount a panel twice**, one for the phone and one for the desktop: a draft would be lost when the phone is turned
  (844px wide is not `phone:`). `ResizableAside` keeps the same elements. So pass `sheet` always, not only on a phone.
- With `sheet` the content sits in one more box. On a phone that box has your `className` and scrolls; elsewhere it is
  `display: contents`. Classes that pick direct children of the `<aside>` (`*:`, `[&>…]`) do not reach them.
- **A panel that is what people come for is no sheet.** [Source control](screen-source-control.md#on-a-phone) puts its panel above
  main in one scrolling column: a flex box around both that is `phone:flex-col phone:overflow-y-auto`, `phone:flex-none!
  phone:w-full! phone:min-w-0!` on the panel (they beat its own width), `handleClassName="phone:hidden"`.
- Something that scrolls and holds `sr-only` text needs `relative`: that text is absolute, and otherwise makes the app itself scrollable.
- Focus goes to the sheet, Tab stays in it, and it returns to what opened it, without scrolling there (`lib/useSheet.ts`).
- **`half: true`** is for a panel about something the person must keep in view (a design's Design and Layers,
  [screen-artifacts](screen-artifacts.md#a-design-on-a-phone)): the lower half of the area, the rest of the screen still there and usable
  above it. Focus stays where it is, Back closes it, and the panel keeps its own header, with a 44px Close. The box around panel and
  main has to be `phone:flex-col`.

Something that is no panel elsewhere (a doc's outline, an artifact's files) goes in `Sheet` (`components/Sheet.tsx`: `title`, `onClose`).
Mount it only while it is open, outside positioned boxes: it fills the nearest one.

### Parts, one at a time

When every panel is what people come for, and all of them do not fit in one column, a phone shows one at a time with a switch
([Review](screen-review.md#on-a-phone): Files, Diff, Summary; [an open artifact](screen-artifacts.md#an-open-artifact-on-a-phone)
and its agent). `ResizableAside` takes `part={{ shown }}` for that: on a phone it
fills the nearest positioned box while shown and is `hidden` otherwise, always mounted, without a handle; elsewhere it is the panel
it always was. Hide `<main>` with `visibility: hidden`, not `hidden`: it keeps its scroll place.
With Monaco in it, also `opacity: 0` and `inert`: parts of it set their own visibility ([Files](screen-files.md#on-a-phone)).

**Back closes what is open.** The router keeps its routes in memory, so the browser's Back leaves oIDE. `useBackStep(open, close)`
(`lib/backStep.ts`) gives whatever is open an entry of its own in the browser's history: Back, or Android's back gesture, calls
`close`, and closing it another way takes the entry away. A sheet has it already. Use it for other things that cover a phone's
screen ([a section of Settings](screen-settings.md#on-a-phone), an open card), and never call `history.pushState` yourself. A `Dialog` is no back step: Back
closes the sheet under it. [Spawn](screen-spawn.md#on-a-phone) is one, because it covers the whole phone and holds typed text.

Focus is the exception: its agent list and Inspector have their own overlays ([screen-focus](screen-focus.md)).

## Long press and menus

A long press (about half a second without moving) opens the right-click menu. `useContextMenu` turns it on
(`packages/ui/src/longPress.ts`): iPhones send no `contextmenu` event, so the page sends one itself to the element under the
finger, and every `onContextMenu` handler works by touch with no change. Android sends its own; the first of the two counts
and the other is dropped.

- It does not click the row, select text or start a drag. Moving more than 10px (a scroll), a second finger or a short tap
  opens nothing.
- Fields, Monaco (`.monaco-editor`) and Excalidraw (`.excalidraw`) keep their own long press.
- A long press is invisible: whatever only a right-click menu offers also needs a visible way in (`···`):
  `useContextMenu().openFrom(button, target)` opens the same menu under a button (the Artifacts grid, a message in Focus).
- A long press moves no focus. By touch the menu, and a `Dialog`, give the focus back without scrolling: what had it may be far
  from the finger.
- By touch a menu stays open when the page scrolls or resizes (opening it closes the keyboard, which does both); a finger
  that goes down outside closes it. `Menu` and `ContextMenu` stay inside the window and scroll when they are taller.
- Telemetry: `context_menu_opened` has `via: touch`.

**Tooltips** never show for a tap: nothing would close them. So a tooltip must not hold something a person needs on a phone.
A button that has nothing else to do passes `showOnTap` (with `portal`), as Settings' info buttons do. Hover styles do not
apply on touch either (Tailwind's `hover:` needs a pointer that hovers): what `group-hover:` reveals needs a `touch:` way too.

## Terminals

Every terminal (Focus's Inspector, Files, the sign-in dialog) is `TerminalView` (`renderer/src/components/terminal/`), so all of
this holds for each of them. All of it is by touch only: with a mouse there is no bar and nothing differs.

- **The key bar** (`KeyBar.tsx`) stands under the terminal, so right above the keyboard: Esc, Tab, Ctrl, the arrows, Enter, Ctrl+C,
  Copy, Paste and, while a link is in view, Copy link. It scrolls sideways. A press moves no focus (`mousedown` is prevented): the
  keyboard stays open or closed. The bytes are those of a real key (`touchKeys.ts`): arrows follow the program's application cursor
  mode, Ctrl with an arrow is `ESC [1;5A`.
- **Ctrl** stays on for one key, of the keyboard or of the bar. Android's keyboards compose words and xterm sends a word only when
  it ends, so `TerminalView` follows the composition itself: the letter after Ctrl goes out at once, and a bar key lets the word
  so far go first.
- **Copy** takes the selection, else the visible text. The browser gives a page the clipboard only over HTTPS or on localhost;
  without it, or when it is refused, `ClipboardBox.tsx` opens: a box to paste into, or the text selected with a Copy button.
- **Links** (`terminalLinks.ts`): a tap opens the whole link, also where it goes on over several rows, through `shell.openLink`
  ([security](security.md#window-hardening)); a long press has Open link and Copy link. A row that xterm wrapped says so. `claude`
  breaks its sign-in link at the terminal's width itself: there, full rows of unbroken link text are joined.
- **Size**: the terminal refits when its box changes (the keyboard, turning the phone) and goes to the cursor's line, unless the
  person reads further up. `.oide-term` clips (`overflow: clip`): xterm's own field stays at the cursor's old row, and bringing
  it into view would scroll the whole app.
- **Tabs**: Close shows on every tab, 44px. **The sign-in dialog** is as high as the visible window, and its terminal takes the
  room that is left.
- **One write at a time**: in web mode each `terminal.write` is a request of its own, and requests overtake each other. What is typed
  meanwhile goes out together in the next.
- The rules for sign-in hold: the CLI's own flow in the terminal; the bar and the boxes keep and log nothing. Telemetry:
  `terminal_bar_used`, the button only.
- A swipe does not scroll a terminal back: xterm 6 has no touch scrolling. Not checked on a real phone: Safari's paste question, its
  popup blocker on a tapped link, and Android keyboards other than through Chromium's composition events.

## Notifications

A phone gets them from the server ([web mode › Notifications](web-mode.md#notifications)), turned on in Settings › Notifications on the
phone itself. It needs HTTPS. An iPhone or iPad also needs oIDE on its home screen: Safari has no push in a tab. There oIDE runs in a
window of its own (`display: standalone` in the manifest), without the browser's bars and with a sign-in of its own.

## Testing at phone size

`launchWebApp(env, { phone: true })` (`apps/desktop/e2e/web-app.ts`) opens the built web app at 390 × 844 with touch and the
mobile viewport. `apps/desktop/e2e/phone.ts` has:

- `phoneShot(page, area, name)`: saves `test-results/phone/<area>/<name>-<width>x<height>.png`.
- `expectInReach(pageOrBox)`: no visible button, link or field lies outside the window, or is cut off by a box that does
  not scroll to it.
- `expectFieldText(pageOrBox)`: every visible field has text of 16px or more. Call it on each form your card touches.
- `expectFingerSize(control)`: 44px high, or a hit area of that height.
- `goToScreen(page, name)`: opens a screen from the bottom bar or from More, whichever has it (from the rail in a wide window).
- `touch(page, at, { path, holdMs })`: a real finger: tap, scroll or long press. `locator.tap()` is enough for a tap. Give a drag
  `holdMs`: Chromium gives the first tap after a drag that ended at speed no `click`.

A design's frame is laid out at half its width in the emulation (its origin is another, and the screen has two pixels per CSS pixel); a
real phone does not do that. Look at designs in a context with `deviceScaleFactor: 1`.

For the keyboard, tap a field and make the window 390 × 420 (`page.setViewportSize`): that is Chrome's behaviour. Without a field
in focus it is only a low window, and the bottom bar stays. Safari's is covered by
`viewport.test.ts` only: no test here runs in Safari, so check a real iPhone when you change it.

**Playwright empties `apps/desktop/test-results` at the start of every run** (`outputDir` in `playwright.config.ts`). Hand the
screenshots over straight after the run that made them: the next run of any spec deletes them. Two runs at the same time
need their own `--output`.

`phone-controls.spec.ts` covers the shared parts, and their desktop sizes with a mouse. From `apps/desktop`, after
`pnpm run build:web`: `pnpm exec playwright test e2e/phone-controls.spec.ts`.
`phone-frame.spec.ts` covers the frame: the bottom bar, More, Status, the top bar with long names, the command bar, the Spawn chip,
toasts and the banner.
`phone-sheets.spec.ts` covers sheets and Back on the Marketplace's details, and that panel at 1280px.
`phone-agents.spec.ts` covers [Agents](screen-wall.md#on-a-phone): the Projects sheet, Tiles and Archived; `phone-line.spec.ts`
[the Line](screen-wall.md#the-line-on-a-phone): rows, their menu, the river's chips and the answer cards.
`phone-source-control.spec.ts` covers [Source control](screen-source-control.md#on-a-phone), `phone-review.spec.ts`
[Review](screen-review.md#on-a-phone).
`phone-spawn.spec.ts` covers [Spawn and Save as schedule](screen-spawn.md#on-a-phone).
`phone-marketplace.spec.ts` covers the [Marketplace](screen-marketplace.md#on-a-phone) and Add custom.
`phone-artifacts.spec.ts` covers the Artifacts grid ([screen-artifacts](screen-artifacts.md#on-a-phone)), `phone-artifact-viewer.spec.ts`
[an open artifact and its agent](screen-artifacts.md#an-open-artifact-on-a-phone), `phone-design.spec.ts`
[a design](screen-artifacts.md#a-design-on-a-phone): comments, the Design and Layers sheets, the canvas with one and two fingers.
`vault-waiting.spec.ts` unlocks a locked Vault from the Agents screen by tapping only. `phone-vault.spec.ts` covers the [Vault](screen-vault.md#on-a-phone) and [an agent's request](screen-focus.md#the-vault-request).
`phone-board.spec.ts` covers [a kanban board](kanban-boards.md#on-a-phone), `phone-board-header.spec.ts` its header, status rows and settings.
`phone-orchestrator.spec.ts` covers [the orchestrator](orchestrator.md#on-a-phone): its panel, countdown, driving banner and voice lines.
`phone-settings.spec.ts` covers [Settings](screen-settings.md#on-a-phone).
`phone-push.spec.ts` covers [Settings › Notifications](web-mode.md#notifications).
`phone-files.spec.ts` covers the tree, search, tabs and activity of [Files](screen-files.md#on-a-phone), `phone-files-editor.spec.ts`
[an open file](screen-files.md#an-open-file-on-a-phone).
`phone-autopilot.spec.ts` covers [Autopilot](screen-autopilot.md#on-a-phone).
`phone-usage.spec.ts` covers [Usage](screen-usage.md#on-a-phone).
`phone-dialogs.spec.ts` covers [New project](new-project.md#on-a-phone), [web mode's picker and questions](web-mode.md#dialogs-on-a-phone),
Research, What's new, the shortcuts and the [teaching tips](design-system.md#teaching-tips).
`phone-focus.spec.ts` and `phone-focus-read.spec.ts` cover Focus: [writing and answering](screen-focus.md#writing-and-answering-on-a-phone),
[reading and steering](screen-focus.md#reading-and-steering-on-a-phone).
`phone-terminal.spec.ts` covers [terminals](#terminals): the bytes a real program gets, the clipboard and its box (on a plain HTTP host
name), the size at 420px, the tabs, and a whole sign-in with a fake CLI.
