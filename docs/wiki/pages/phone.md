# oIDE on a phone

The rules for every screen in a narrow window or under a finger, and how to test them. They came with card c_lmgnhc5qa4,
which did the shared parts (`@oide/ui`); each screen's own layout is its own card. A phone reaches oIDE through
[web mode](web-mode.md).

## Two questions, two variants

| Question | Class variant | In code | Decides |
| --- | --- | --- | --- |
| Is it a phone: a window narrower than 700px, or [a turned phone](#a-turned-phone)? | `phone:` | `usePhone()` (`renderer/src/lib/phone.ts`), `isPhone()` | size and layout |
| Is the main pointer a finger (`pointer: coarse`)? | `touch:` | `useTouch()` (`renderer/src/lib/phone.ts`), `isTouch()` | hit areas, press handling |

Do not mix them up: a tablet has a finger and a wide window, a narrow desktop window has a mouse. The variants are in
`packages/ui/src/tokens.css`, the same queries for code in `packages/ui/src/touch.ts` (`test/phone-rules.test.ts` keeps
them equal). Prefer a variant; use `usePhone()` only where a phone renders something else. Without either, nothing
may change: with a mouse at 1280px every size stays as it is on the canvas. Where a page of this wiki says "under 700px" or "on a
phone", it means `phone:`, so a turned phone too.

### A turned phone

A phone on its side (844 × 390) is wide but low. It gets the phone layout, so turning it changes no layout, and an open sheet, a draft and a picked
section stay. `phone:` is true for it when the main pointer is a finger, the window is under 500px high **and** a side of the screen
(`device-width`, `device-height`) is under 500px. The screen is asked because a tablet with its keyboard open has a low window too, and
must not change its layout while someone types. Either side counts: an iPhone gives the sides of its screen as if held upright, Android as it is held.
With a mouse a low window changes nothing.

About 250px are left between the bars, so a turned phone also has a variant of its own for height: **`turned:`** (`useTurned()`, `isTurned()`), the same query
from 560px wide. It is defined last in `tokens.css`, so it wins over `phone:` and `touch:`. What it changes:

- **The bottom bar** is 44px high.
- **Message boxes** (Focus, an artifact's agent, the orchestrator) have the field and its buttons in one row.
- **Headers take one row**: Focus's title beside its buttons; an open artifact's switches (Doc or Agent; Preview, Code, …) in its header; a design's canvas
  has its tools in one row.
- **A board** has its columns side by side, 280px wide, without the row of column names. New card is in each column and under `···`.
- **A `half` sheet** is the right half of the area, not the lower.
- **Files**: the terminal always has the full height, with Hide beside its tabs. It and the open file do not fit together: the one opened, touched or
  focused last is in front ([screen-files](screen-files.md#on-a-phone)). The legend scrolls with the tree.
- **With the keyboard open** (`useWritingLow()`) about 140px are left: the header of an artifact's agent and of the orchestrator goes, so the field stays in view.
  In a `Dialog` (and Marketplace's `ModalShell`) title, body and footer scroll together. The variant for this state is **`writing-low:`**; it follows
  `data-keyboard` on `<html>`, which `lib/viewport.ts` sets, since a query on the window's height does not see an iPhone's keyboard.

Something new needs `turned:` only where its fixed rows leave no room to read or to type. A menu that is open while the phone is turned moves into the window.

**Focus and Agents** also have a narrow form by the width of their own box (under 705px): `focus-narrow:` and `wall-narrow:` are that form, or a phone.
Use them, not `@max-[705px]/focus`, or a turned phone gets the wide form. Only `River.tsx` keeps `@max-[705px]/wall`: it draws by its width.

## The frame

On a phone `AppFrame` has no rail and no status bar. From top to bottom: the top bar, the screen, and `PhoneNav`
(`renderer/src/components/frame/PhoneNav.tsx`).

- **The bottom bar**: Agents, Artifacts (with its count of waiting artifact agents), Source control, Autopilot and **More**, 56px high (44px [turned](#a-turned-phone)).
  More opens a sheet with the [Vault](screen-vault.md#on-a-phone), Files, Marketplace, Settings and every full-screen extension panel by name, then Status. The current
  screen has `aria-current="page"`, on the bar or in More; More itself then has `aria-current="true"`. A new item of the rail
  (`RAIL_TOP`, `RAIL_BOTTOM` in `screens/registry.tsx`) is on the bar unless `IN_MORE` (`PhoneNav.tsx`) lists it, in the order it has in More: there is no room for a sixth.
- **Status** (`StatusSheet.tsx`) is the status bar: the same parts from the same hooks (`useStatusData`, `useCliEntries`,
  `useAutopilotLine`, `useLandingLine`, `useGateBatchLine`), with what the bar keeps in tooltips and popovers as text. Something
  new in the status bar goes into both. `useStatusNeeds()` says what there needs the person (a CLI signed out or at its limit, a
  rate limit, Autopilot or Landing that waits for them, agents that wait for the locked [Vault](screen-vault.md)): the dot on More, and the words beside Status. A pause is no need.
- **Unfinished setup** (`SetupTab.tsx`, [setup](setup.md#the-tab-in-the-status-bar)) and **a minimized Spawn draft** (`SpawnDockTab.tsx`) are chips
  above the bar, below each other; side by side on a turned phone.
- **With the on-screen keyboard open, bar and chips are gone** (`useKeyboardOpen()` in `lib/viewport.ts`). No browser says that the
  keyboard is open: it is when a field has the focus and the window is at least 120px lower than it was at this width. It follows the
  height, not the focus, so nothing moves under a finger that leaves a field.
- **Safe area**: without `viewport-fit=cover` the browser keeps the whole page inside it. The bar also pads itself with
  `env(safe-area-inset-bottom)`, for a page that may use it.
- **Lines at the bottom** (toasts, the connection banner, the driving banner, the voice lines, the orchestrator's countdown, which is
  the lowest) stand in one column, `BottomLines.tsx`, full width and 8px from the edges, above `--frame-bottom` (the measured height
  of bar and chips) and `--toast-lift` (what a screen has at its own lower edge), or `--panel-lift` in its place while the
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
  neighbours must not overlap (the orchestrator's button keeps 3px more from the microphone button for this), and a box that
  clips cuts them.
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
- **Never mount a panel twice**, one for the phone and one for the desktop: a draft would be lost when the window
  gets wide or narrow. `ResizableAside` keeps the same elements. So pass `sheet` always, not only on a phone.
- With `sheet` the content sits in one more box. On a phone that box has your `className` and scrolls; elsewhere it is
  `display: contents`. Classes that pick direct children of the `<aside>` (`*:`, `[&>…]`) do not reach them.
- **A panel that is what people come for is no sheet.** [Source control](screen-source-control.md#on-a-phone) puts its panel above
  main in one scrolling column: a flex box around both that is `phone:flex-col phone:overflow-y-auto`, `phone:flex-none!
  phone:w-full! phone:min-w-0!` on the panel (they beat its own width), `handleClassName="phone:hidden"`.
- Something that scrolls and holds `sr-only` text needs `relative`: that text is absolute, and otherwise makes the app itself scrollable.
- Focus goes to the sheet, Tab stays in it, and it returns to what opened it, without scrolling there (`lib/useSheet.ts`).
- **`half: true`** is for a panel about something the person must keep in view (a design's Design and Layers,
  [screen-artifacts](screen-artifacts.md#a-design-on-a-phone)): the lower half of the area (the right half [turned](#a-turned-phone)), the rest of the screen still there and usable
  beside it. Focus stays where it is, Back closes it, and the panel keeps its own header, with a 44px Close. The box around panel and
  main has to be `phone:flex-col turned:flex-row`.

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
The history follows in a timer of its own, which does nothing once the page is gone, so a test needs no wait for it at its end.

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
- **Swipes** (`touchScroll.ts`): xterm 6 has no touch scrolling, so a vertical swipe scrolls the scrollback with the finger, without
  going on after it lifts. A full-screen program (the alternate buffer, which has no scrollback) gets turns of the wheel instead, of
  which xterm makes what the program asked for: an arrow key for each row, or a wheel report for every three rows. `touch-action`
  leaves vertical swipes to the terminal. A finger that moves 10px or less is a tap or a long press.
- Not checked on a real phone: swipes, Safari's paste question, its popup blocker on a tapped link, and Android keyboards other than
  through Chromium's composition events.

## Notifications

A phone gets them from the server ([web mode › Notifications](web-mode.md#notifications)), turned on in Settings › Notifications on the
phone itself. It needs HTTPS. An iPhone or iPad also needs oIDE on its home screen: Safari has no push in a tab. There oIDE runs in a
window of its own (`display: standalone` in the manifest), without the browser's bars and with a sign-in of its own.
What it is told, and when an alert goes away again: [the Vault › On your phone](vault.md#on-your-phone).

## Testing at phone size

`launchWebApp(env, { phone: true })` (`apps/desktop/e2e/web-app.ts`) opens the built web app at 390 × 844 with touch and the
mobile viewport. `apps/desktop/e2e/phone.ts` has:

- `phoneShot(page, area, name)`: saves `test-results/phone/<area>/<name>-<width>x<height>.png`.
- `expectInReach(pageOrBox)`: no visible button, link or field lies outside the window, or is cut off by a box that does
  not scroll to it. It asks again for a while, since the page follows a new window size a moment later.
- `expectFieldText(pageOrBox)`: every visible field has text of 16px or more. Call it on each form your card touches.
- `expectFingerSize(control)`: 44px high, or a hit area of that height.
- `outOfReach(pageOrBox)`, `hardToTap(box)`, `smallFields(box)`: the same three checks as lists of what fails, for a whole screen at
  once. `hardToTap` also finds a control with something else on its middle; links in running text are left out.
- `goToScreen(page, name)`: opens a screen from the bottom bar or from More, whichever has it (from the rail where there is no bottom bar).
- `touch(page, at, { path, holdMs })`: a real finger: tap, scroll or long press. `locator.tap()` is enough for a tap. Give a drag
  `holdMs`: Chromium gives the first tap after a drag that ended at speed no `click`.

A design's frame is laid out at half its width in the emulation (its origin is another, and the screen has two pixels per CSS pixel); a
real phone does not do that. Look at designs with `launchWebApp(env, { phone: true, deviceScaleFactor: 1 })`.

For a turned phone, `page.setViewportSize({ width: 844, height: 390 })`: Playwright changes the screen with it. A tablet with its keyboard open needs
the screen's own size, through `Emulation.setDeviceMetricsOverride` (`phone-turned.spec.ts`).

For the keyboard, tap a field and make the window 390 × 420 (`page.setViewportSize`): that is Chrome's behaviour. Without a field
in focus it is only a low window, and the bottom bar stays. Safari's is covered by
`viewport.test.ts` only: no test here runs in Safari, so check a real iPhone when you change it.

**Playwright empties `apps/desktop/test-results` at the start of every run** (`outputDir` in `playwright.config.ts`). Hand the
screenshots over straight after the run that made them: the next run of any spec deletes them. Two runs at the same time
need their own `--output`.

`phone-walkthrough.spec.ts` opens everything once and saves the pictures of [What is still wrong](#what-is-still-wrong), with the profile
of `walkthrough-data.ts`. A new screen, sheet, dialog or overlay gets a `look('<name>')` there and a row in that table; a fault that stays
gets a line in its `KNOWN` list with its card.
`phone-controls.spec.ts` covers the shared parts, and their desktop sizes with a mouse. From `apps/desktop`, after
`pnpm run build:web`: `pnpm exec playwright test e2e/phone-controls.spec.ts`.
`phone-frame.spec.ts` covers the frame: the bottom bar, More, Status, the top bar with long names, the command bar, the Spawn chip,
toasts and the banner.
`phone-turned.spec.ts` covers [a turned phone](#a-turned-phone): what stays over a turn, the fields and Send in view with the keyboard open, a tablet and a mouse
in a low window.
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
name), the size at 420px, swipes, the tabs, and a whole sign-in with a fake CLI.

## What is still wrong

The walkthrough of 2026-12-28 (card c_z8am1pc2hp) opened every screen of the built web app at 390 × 844 in Chromium, and every sheet,
dialog, menu and overlay of the tables below but six, each with its reason there: the drop overlay, `ErrorBoundary`, `UpdateButton`, the popovers of the status bar,
Export video, and a video take that plays. It used touch only, no key but typed text, and a full profile: four projects with long names and a fifth opened on the way, agents in every
state, a board of 40 cards, artifacts of each kind. The main screens also at 360 × 800, 844 × 390 (turned) and 390 × 420 (keyboard open).
`e2e/phone-walkthrough.spec.ts` does it again and saves the pictures; what its checks find and nobody fixed stands in its `KNOWN` list, by control and kind of fault, with the card.
The pictures are not in git. The profile itself is filled by commands. Where the fake CLI or the test server cannot make a state (work that passed its checks, a conflict,
evidence, a video session, a stopped orchestrator, a missing CLI), the page is told of it, and the tables say "told".

**All eight tasks work by touch from start to end**: open a project (`task-open-1` to `-4`), start an agent (`task-start-1`, `-2`),
answer its permission and its question (`task-answer-1` to `-3`), review and merge its work (`task-merge-1` to `-4`), approve a card
(`task-card-1` to `-3`), write to an artifact's agent (`task-artifact-1`, `-2`), talk to the orchestrator, whose first message turns it on, and stop its answer, its countdown and
its driving (`task-orchestrator-turned-on`, `orchestrator`, `task-orchestrator-stopped`, `orchestrator-countdown`, `task-orchestrator-drive`, `task-orchestrator-drive-stopped`), change a setting (`task-setting`).
Only the orchestrator's own settings (a slow drive, a long countdown, no spoken answers) are set for its task by a command.

How bad: **high** = a task cannot be done, **medium** = it can, but it is hard or easy to get wrong, **low** = ugly or unclear. Nothing is high.
A name without a folder is in `test-results/phone/walkthrough/`, another in `test-results/phone/<folder>/` from the phone spec of that name;
each ends in its size (`-390x844.png`), and `-p2`, `-p3` are the rest of a long screen.

**[A turned phone](#a-turned-phone)** (844 × 390) got the desktop layout in that walkthrough, and much of it did not fit. It has the phone layout since
(c_acw1symb06), and the walkthrough finds nothing out of reach there.

### Screens

| Screen (`registry.tsx`) | Pictures | State upright | Still wrong | How bad |
| --- | --- | --- | --- | --- |
| Agents (`wall`) | `agents-line`, `agents-tiles`, `agents-archived`, `agents-queued`, `agents-projects`, `agents-project-menu`, `agents-row-menu`, `agents-whole-request`, `agents-accept-checks`, `agents-merge-card`, `agents-merge-ready`, `agents/project-delete`, `line/answers`, `line/checks-held` | Good | Nothing | |
| Focus (`focus`) | `focus`, `focus-running`, `focus-queued`, `focus-permission`, `focus-question`, `focus-plan`, `focus-failed`, `focus-stopped`, `focus-limited`, `focus-list`, `focus-inspector-*`, `focus-more`, `focus-mode-menu`, `focus-message-menu`, `focus-rename`, `focus-compact`, `focus-checks`, `focus-find`, `focus-subagents`, `focus-subagent`, `focus-background`, `focus-background-command`, `vault-approve/*` (an agent's Vault request) | Works | Nothing | |
| Spawn an agent (`spawn`) | `spawn`, `spawn-context`, `spawn-advanced-*`, `spawn-draft`, `spawn-discard` | Good | Nothing | |
| Source control (`source-control`) | `source-control`, `-branch`, `-commit`, `-diverged`, `-revert`, `-remove-worktree`, `-row-menu` | Good | Nothing | |
| Vault (`vault`) | `vault`, `vault-create`, `vault-code`, `vault-open`, `vault-add-entry`, `vault-entry`, `vault-locked`, `vault-recovery`, `vault/21-edit` to `vault/32-a-damaged-log`, who has access `vault/40-nobody-has-access` to `vault/47-who-has-access`, a message over the panel `vault/48-toast-on-an-entry` to `vault/51-toast-on-add-an-entry` | Works | Nothing | |
| Autopilot (`autopilot`) | `autopilot`, `-dispatch`, `-checks`, `-changes`, `-runs` | Good | Nothing | |
| Review (`review`) | `review`, `review-diff`, `review-file-menu`, `review-comment`, `review-summary`, `review-merge` | Good | Nothing | |
| Files (`files`) | `files`, `files-editor`, `files-markdown`, `files-menu`, `files-row-menu`, `files-tab-menu`, `files-new-file`, `files-delete`, `files-unsaved`, `files-activity`, `files-search`, `files-terminal`, `files-editor/image`, `files-editor/diff` | Good | Nothing | |
| Artifacts (`artifacts`), the grid | `artifacts`, `-more`, `-filter`, `-new`, `-import`, `-research`, `-select`, `-details`, `-item-menu`, `-folder-menu`, `-new-folder`, `-move-folder`, `-move-repository`, `-delete` | Good | Nothing | |
| Artifacts, a doc, design or whiteboard | `doc`, `doc-outline`, `doc-more`, `doc-comment`, `doc-code`, `doc-history`, `doc-compare`, `doc-agent`, `design`, `design-files`, `design-commenting`, `design-canvas`, `design-more`, `design-frame-menu`, `design-variants`, `whiteboard` | Good | Nothing | |
| Artifacts, a board | `board`, `board-search`, `board-card`, `board-card-edit`, `board-card-menu`, `board-card-delete`, `board-column-menu`, `board-more`, `board-plan`, `board-settings`, `board-settings-columns`, `board-sources`, `board-readiness` | Good | Nothing | |
| Marketplace (`marketplace`) | `marketplace`, `-details`, `-consent`, `-custom-*`, `marketplace/05-details-installed`, `marketplace/07-consent-update` | Good | Nothing | |
| Settings (`settings`) | `settings`, one `settings-<section>` for each of the 17 sections, `settings/schedule-edit`, `settings/leftover-delete`, `settings/recorder`, `settings/section-models-add-a-model`, an open project `settings-project` to `-p6` | Works | Checkbox labels in Agents may be too small for a finger (c_vvbujs1hni) | low |
| Usage (`usage`) | `usage`, `usage-p2` to `-p6` | Good | Nothing | |
| An extension's own screen (`extension`) | `extension`, `more-extension` | Good | Nothing. No built-in extension has one: the browser preview's panel stands in for it | |

### Panels, dialogs and overlays

Everything in `renderer/src/components` that opens, or stands over a screen.

| Part | Picture | Still wrong | How bad |
| --- | --- | --- | --- |
| `ArtifactPicker` | `focus-artifact-picker` | Nothing | |
| `Attachments`: the list, an image in full | `focus-attachments`, `focus-image-preview` | Nothing | |
| `Attachments`: the drop overlay | None: only a mouse drags files onto the page | | |
| `CliNotReady` (no agent CLI found) | `no-cli`, `no-cli-spawn` | Nothing | |
| `ErrorBoundary` | None: shows only after a crash of the page, which nothing here causes | | |
| `LineRow` menu | `agents-row-menu` | Nothing | |
| `NewProjectDialog` | `new-project-open`, `new-project-clone`, `new-project-new`, `dialogs/clone-progress` | Nothing | |
| `OnceTip` | `tip`, `dialogs/tip-*` | Nothing | |
| `ResizableAside`, `Sheet` as a sheet | `focus-inspector-details`, `doc-outline`, `design-files`, `files-activity`, `marketplace-details` | Nothing | |
| `ScheduleDialog` | `schedule`, `settings/schedule-edit` | Nothing | |
| `ShortcutsOverlay` | `shortcuts` | Nothing | |
| `SketchDialog` and its question | `focus-sketch`, `focus-sketch-drawn`, `focus-sketch-discard` | Nothing | |
| `SlashMenu` | `focus-slash` | Nothing | |
| `TelemetryConsent` | `first-question` | Nothing | |
| `WebConnectionBanner` | `connection-banner` | Nothing | |
| `WebDialogs`: the folder picker, the questions | `task-open-2`, `task-open-3`, `agents-accept-checks`, `dialogs/trust`, `dialogs/checks` | Nothing | |
| `WhatsNew` | `dialogs/whats-new` | Nothing | |
| `frame/CommandBar` | `command-bar` | Nothing | |
| `frame/PhoneNav`, More | `more`, `more-extension` | Nothing | |
| `frame/StatusSheet`, in place of `AccountsUsage`, `AutopilotStatus`, `CliStatus`, `CodexUsage`, `GateBatchStatus`, `NotificationsMenu` and `PlanUsage` | `status`, `frame/status-end`. Their popovers have none: they belong to the status bar, which a phone does not have | Nothing | |
| `frame/Toasts`, `BottomLines` | `task-merge-4`, `frame/toast`, `frame/banner-and-toast` | Nothing | |
| `frame/SpawnDockTab` | `spawn-draft` | Nothing | |
| `frame/UpdateButton` | None: only the desktop app updates itself | | |
| `orchestrator/OrchestratorPanel` | `orchestrator`, `orchestrator-off`, `orchestrator-question`, `orchestrator/permission`, `orchestrator/chat-all` | Nothing | |
| `orchestrator/PlanStepper` and its menu | `orchestrator-plan`, `orchestrator-plan-menu` | Nothing | |
| `orchestrator/ApprovalPill` (the countdown) | `orchestrator-countdown`, `orchestrator/countdown-panel-closed` | Nothing | |
| `orchestrator/DriveBanner` | `task-orchestrator-drive`, `orchestrator/banner` | Nothing | |
| `orchestrator/VoicePill`, `VoiceOutPill`, `VoiceSetupLine` | `orchestrator-voice`, `orchestrator-countdown`, `orchestrator/voice-line`, `orchestrator/all-lines-panel-open` | Nothing | |
| `orchestrator/OrchestratorStopNotice` | `orchestrator-stopped` | Nothing | |
| `orchestrator/TurnedOnLine` | `task-orchestrator-turned-on` | Nothing | |
| `terminal/TerminalView`, `KeyBar`, `TerminalTabs` | `files-terminal`, `focus-inspector-terminal`, `terminal/bar`, `terminal/tabs` | Nothing | |
| `terminal/TerminalTabs`: Stop of a script or an install that runs | `files-stop-script`, from `files-run-menu` | Nothing | |
| `terminal/TerminalView`'s menu, after a long press | `files-terminal-menu` | Nothing | |
| `terminal/ClipboardBox` | `terminal/copy-box`, `terminal/paste-box` | Nothing | |
| `terminal/SignInDialog` | `terminal/sign-in`, `terminal/sign-in-link` | Nothing | |

### Dialogs and questions of the screens

Every other dialog, in `renderer/src/screens` and `renderer/src/extensions`.

| Screen | Dialog: picture | Still wrong | How bad |
| --- | --- | --- | --- |
| Agents | Accept checks: `agents-accept-checks`. The whole request: `agents-whole-request`. Merge (told): `agents-merge-ready`. Compact: `agents-compact`. Remove a project: `agents-project-remove`. Remove it and its folder: `agents/project-delete` | Nothing | |
| Agents and Focus, a video session (told) | A take: `agents-video-take`. The session: `focus-video-session`. Archive: `focus-video-archive`. A take that plays has none: web mode has no `oide-video:` address, so the dialog says why it cannot play it | Nothing | |
| Focus | Compact: `focus-compact`. Stop this command (told that it runs): `focus-stop-command`. An image or a captured page: `focus-image-preview`. A comment on a plan: `focus-read/plan-comment`. A Vault request: `vault-approve/2-the-whole-command`, `/3-confirm`, `/6-always` | Nothing | |
| Spawn | Discard: `spawn-discard`. Save as schedule: `schedule` | Nothing | |
| Source control | Commit, Revert, Switch branch, Rebase or merge, Remove worktree: `source-control-commit`, `-revert`, `-branch`, `-diverged`, `-remove-worktree`. Conflicts (told): `source-control-conflicts` | Nothing | |
| Review | Throw this comment away: `review-comment-discard`. Merge: `review-merge`. It will conflict, and it stopped on conflicts (told): `review-merge-conflicts`, `review-merge-stopped`. An image of the evidence, and Compare with design (told): `review-evidence-image`, `review-compare`, `review-compare-overlay` | Nothing | |
| Files | Unsaved changes, Delete, Discard changes, Replace: `files-unsaved`, `files-delete`, `files-discard`, `files/replace-dialog` | Nothing | |
| Artifacts, the grid | New, and Discard this design brief: `artifacts-new`, `artifacts-new-discard`. Research: `artifacts-research`. Rename, Delete one, Delete those selected: `artifacts-rename`, `-delete`, `-delete-selected`. Move to a folder, to the repository, to Personal: `-move-folder`, `-move-repository`, `-move-personal`. Delete folder: `-delete-folder` | Nothing | |
| An open artifact | Discard your changes: `design-discard-edits` (the one for another file of it has the same words). Export without your unsaved changes: `design-export-unsaved`, from `design-export-menu`. Stop it and end the conversation: `artifact-agent-stop`. Comment: `doc-comment` | Nothing | |
| An open artifact: Export video | None: the web server does not offer it, only the desktop app does (`Viewer.tsx`, `webExport`) | | |
| A design | On cards: `design-cards`. Plan the build: `design-plan-build`. Design rules: `design-rules`. Add frame and Frame width: `design-add-frame`, `design-frame-width`. Discard a variant with a comment: `design-discard-variant` | Nothing | |
| A research record (told) | Create design, Write doc, Plan cards: `research-design`, `research-doc`, `research-plan` | Nothing | |
| A board | Delete card, Delete column: `board-card-delete`, `board-column-delete`. Discard what you typed: `board-card-discard`. An image in full: `board-card-image`. Stop the agents (told): `board-stop-agents`. Plan, Columns and properties, Sources: `board-plan`, `board-settings`, `board-sources`. Approve cards: `board-header/approve`. Agents that wait for you: `board-header/waiting-agents` | Nothing | |
| Marketplace | Install, Update: `marketplace-consent`, `marketplace/07-consent-update`. Uninstall, and Remove, which is the same dialog: `marketplace-uninstall`. Add custom: `marketplace-custom-*` | Nothing | |
| Vault | Create, its code, the recovery code: `vault-create`, `vault-code`, `vault-recovery`. Unlock, Replace the code, needs HTTPS: `vault/7-unlock-dialog-wrong-passphrase`, `/9-replace-the-code`, `/10-needs-https`. Discard: `vault/13-discard`. Replace, Show, Copy, Remove an entry: `vault/23-replace`, `/24-show`, `/26-copy`, `/27-remove` | Nothing | |
| Settings | Remove a model or an account: `settings-remove-model`, `settings-remove-account`. Reset the shortcuts: `settings-reset-shortcuts`. Delete a schedule: `settings-delete-schedule`. Delete or reset a technique: `settings-delete-technique`, `settings-reset-technique`. Keep fewer versions: `settings-keep-versions`. Design rules of a project: `settings-design-rules`. Delete what an agent left: `settings/leftover-delete`. Clear an extension's secret (told): `settings-clear-secret` | Nothing | |

### What this cannot show

It ran in Chromium on Linux that says it has a finger and a small window. So it says nothing about:

- **Safari**: the bars that come and go, the page that moves under the keyboard (`visualViewport`), the zoom into a small field, the swipe from the edge, long press, Add to Home Screen.
- **The real keyboard**: here it is only a lower window. Its bar with Done and suggestions, dictation, autocorrect, and how long it takes to open are not there.
- **The real microphone and speaker**: the voice test gives the text itself. Asking for the microphone, Bluetooth, silent mode and sound that needs a tap first are not covered.
- A real finger (size, wet glass, a thumb at the far corner), notch and home bar, sunlight, a weak network, a page the phone put to sleep.

### Try on a real phone

On an iPhone (Safari, then from the home screen) and an Android phone (Chrome), over HTTPS. About 15 minutes for each.

1. Open oIDE. Scroll Agents: the bottom bar stays above the browser's bar and the home bar.
2. Write to an agent. The text field and Send stand right above the keyboard, and the page does not zoom. Close the keyboard: nothing stays shifted.
3. Allow a permission, answer a question, then swipe back: the sheet closes, not oIDE.
4. Long press an agent's row and a word in a transcript: the first opens the menu, the second selects text.
5. Open Review, comment on a line, merge.
6. Open a board, drag through its columns, open a card, approve it.
7. Draw a sketch, attach a photo from the camera, send both.
8. Open a design's canvas: one finger moves it, two zoom it. The page itself does not zoom.
9. Open a terminal: type fast, with autocorrect on, use Ctrl+C on the key bar, copy and paste. Swipe back through long output, and in `less`.
10. Talk to the orchestrator: allow the microphone, speak, hear the answer, stop it. Once with Bluetooth headphones, once with the ringer off.
11. Lock the phone for two minutes, unlock: oIDE connects again by itself and nothing typed is lost.
12. Turn the phone in Agents, an open doc and Review, once with a sheet open and once while you type: nothing is lost, and the field and Send stay in view.
13. iPhone only: Add to Home Screen, turn on Notifications, send the test. Android: the back gesture in More, a sheet and Spawn.
