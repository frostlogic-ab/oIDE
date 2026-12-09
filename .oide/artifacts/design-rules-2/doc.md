---
title: "Design rules"
kind: doc
---

# Design rules

The rules new designs follow so they match oIDE. Every value comes from the project's code; the file each one comes from is named after it. The look is a dark UI. Its tokens are a Tailwind v4 `@theme` in `packages/ui/src/tokens.css`, which the desktop renderer imports after Tailwind (`apps/desktop/src/renderer/src/styles/app.css`):

```css
@import 'tailwindcss';
@import '@oide/ui/tokens.css';
```

`tokens.css` removes Tailwind's default colours (`--color-*: initial`), so only the colours below exist as utilities (`bg-ground`, `text-ink-3`, `border-line-2`, `bg-accent`, `text-ok` …) (`packages/ui/src/tokens.css`).

---

## 1. Colours

### Surfaces (ground)

| Token | Hex | Use | Source |
| --- | --- | --- | --- |
| `ground` | `#0E1013` | App background, main content; the `body` background | `packages/ui/src/tokens.css` |
| `chrome` | `#0B0D10` | Header, left rail, status bar; the `chrome` surface of fields | `packages/ui/src/tokens.css` |
| `panel` | `#111418` | Sidebars, inspectors; the fill of subagent chips | `packages/ui/src/tokens.css`, `packages/ui/src/Chip.tsx` |
| `card` | `#15181D` | Cards, dialogs, menus, the `card` surface of fields, the header segmented control | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx`, `packages/ui/src/Dialog.tsx` |
| `raised` | `#1B1F26` | Hover fill for rows and outline/ghost buttons | `packages/ui/src/tokens.css`, `packages/ui/src/Button.tsx` |
| `selected` | `#1E2430` | Selected row, tab, segment, menu item, rail item; the fill of chips | `packages/ui/src/tokens.css`, `packages/ui/src/Menu.tsx`, `packages/ui/src/Chip.tsx` |
| `selected-2` | `#1A2130` | A selected `pill` tab | `packages/ui/src/tokens.css`, `packages/ui/src/Tabs.tsx` |

### Borders (lines)

| Token | Hex | Use | Source |
| --- | --- | --- | --- |
| `line` | `#232830` | Chrome borders; dialog header and footer rules | `packages/ui/src/tokens.css`, `packages/ui/src/Dialog.tsx` |
| `line-2` | `#262B33` | Card borders, segmented control frame, menu separators | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `line-3` | `#343A44` | Control borders: buttons, fields, menus, dialogs; the off Toggle track; the scrollbar thumb | `packages/ui/src/tokens.css`, `packages/ui/src/Button.tsx`, `packages/ui/src/Fields.tsx` |
| `line-4` | `#2B313B` | Dividers in cards; neutral Badge and subagent chip borders; Spinner track | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `line-5` | `#2B3240` | Divider (second shade) | `packages/ui/src/tokens.css` |
| `line-6` | `#1E232A` | Divider (faintest) | `packages/ui/src/tokens.css` |
| `line-hover` | `#4A515C` | Border of an interactive card or chip on hover | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |

### Text (ink)

| Token | Hex | Use | Source |
| --- | --- | --- | --- |
| `ink` | `#E6E8EB` | Primary text; the `body` colour; the Toggle knob | `packages/ui/src/tokens.css` |
| `ink-2` | `#C9CED6` | Secondary text; field labels | `packages/ui/src/tokens.css`, `packages/ui/src/Fields.tsx` |
| `ink-3` | `#9AA3AE` | Labels, meta, icons, hints, placeholders; the lowest-contrast grey allowed for text | `packages/ui/src/tokens.css`, `packages/ui/src/status.ts` |
| `ink-4` | `#6B7584` | Decorative only (dots, rules); never small text (3.8:1 on a card) | `packages/ui/src/tokens.css`, `packages/ui/src/status.ts` |
| `ink-5` | `#5E6774` | Not for text | `packages/ui/src/tokens.css` |
| `ink-code` | `#B8BFC9` | Code / activity lines | `packages/ui/src/tokens.css` |
| `ink-prose` | `#D5D9DF` | Transcript prose | `packages/ui/src/tokens.css` |
| `on-accent` | `#0B0D10` | Text on accent, review and tooltip fills | `packages/ui/src/tokens.css`, `packages/ui/src/Button.tsx` |

### Accent and links

| Token | Hex | Use | Source |
| --- | --- | --- | --- |
| `accent` | `#7AA2F7` (default) | Primary buttons, focus ring (2px, offset 1px), selected tab underline, focused field border, Toggle on, checkbox `accent-color`, text selection (35% mix) | `packages/ui/src/tokens.css`, `packages/ui/src/accent.ts` |
| `link` | `#9DBBFA` | Links (`a`) | `packages/ui/src/tokens.css` |
| `link-hover` | `#C4D6FC` | Links on hover | `packages/ui/src/tokens.css` |

The accent is user-selectable at runtime: `setAccent(hex)` sets `--color-accent` on `<html>`; the choices are `ACCENT_OPTIONS`: Blue `#7AA2F7`, Green `#7FC8A9`, Violet `#C4A7E7`, Amber `#F2C078` (`packages/ui/src/accent.ts`). Design with `accent`, never a fixed blue, wherever the accent is meant.

### Status

| Token | Hex | Use | Source |
| --- | --- | --- | --- |
| `ok` | `#7FC8A9` | Running, done, additions (`+214`) | `packages/ui/src/tokens.css`, `packages/ui/src/status.ts` |
| `ok-bright` | `#A8E0C6` | Bright ok text | `packages/ui/src/tokens.css` |
| `ok-bg` | `#12261D` | Ok background | `packages/ui/src/tokens.css` |
| `ok-bg-2` | `#12201B` | `ok` Badge fill | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `ok-line` | `#22463A` | `ok` Badge border | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `warn` | `#F2C078` | Needs you: needs permission, has a question, rate limited; `warn` button fill | `packages/ui/src/tokens.css`, `packages/ui/src/status.ts` |
| `warn-bg` | `#1A1813` | `needs` card fill; text on the `warn` button | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx`, `packages/ui/src/Button.tsx` |
| `warn-bg-2` | `#221D12` | `warn-outline` hover; needs-permission subagent chip | `packages/ui/src/tokens.css`, `packages/ui/src/Chip.tsx` |
| `warn-line` | `#5A4A2A` | Amber borders (needs card, warn badge, `warn-outline`) | `packages/ui/src/tokens.css` |
| `warn-ink` | `#A9A08E` | Muted amber text | `packages/ui/src/tokens.css` |
| `warn-kbd` | `#8A6A30` | Kbd border on filled buttons | `packages/ui/src/tokens.css`, `packages/ui/src/Kbd.tsx` |
| `bad` | `#F08A8A` | Errors, deletions (`−37`), `danger` button, danger menu items, field errors | `packages/ui/src/tokens.css`, `packages/ui/src/status.ts` |
| `bad-bright` | `#F4B8B8` | Bright error text | `packages/ui/src/tokens.css` |
| `bad-bg` | `#2A1618` | `error` card fill, `bad` Badge, `danger` hover | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `bad-line` | `#4A2A2A` | Red borders, invalid field border | `packages/ui/src/tokens.css`, `packages/ui/src/Fields.tsx` |
| `review` | `#9DBBFA` | Ready for review; `review` button fill | `packages/ui/src/tokens.css`, `packages/ui/src/status.ts` |
| `review-bg` | `#131822` | `review` card fill, review Badge | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `review-line` | `#2C3A55` | Review borders | `packages/ui/src/tokens.css` |
| `violet` | `#C4A7E7` | Subagent / model text, `violet` Badge | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `violet-bg` | `#4A3F66` | `violet` Badge border | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |

Status colours per agent state come from `AGENT_STATUS_META` / `SUBAGENT_STATUS_META`: queued, paused, stopped = `ink-3`; starting = `accent`; running, done = `ok`; needs permission, has a question, rate limited = `warn`; ready for review = `review`; error = `bad`. A running subagent is `accent` (`packages/ui/src/status.ts`).

### Overlays

| Token | Value | Use | Source |
| --- | --- | --- | --- |
| `scrim` | `#050608` at 62% (`rgb(5 6 8 / 0.62)`) | Behind modal dialogs | `packages/ui/src/tokens.css`, `packages/ui/src/Dialog.tsx` |
| `toast` | `#E6E8EB` | The light tooltip bubble only (toasts are dark cards) | `packages/ui/src/tokens.css`, `packages/ui/src/Tooltip.tsx` |

### Brand (logo) colours

These are fixed and never follow the accent.

| Name | Hex | Use | Source |
| --- | --- | --- | --- |
| `LOGO_COLORS.blue` | `#7AA2F7` | Logo ring | `packages/ui/src/logoGeometry.ts` |
| `LOGO_COLORS.blueHi` | `#B4CBFB` | Logo highlight | `packages/ui/src/logoGeometry.ts` |
| `LOGO_COLORS.violet` | `#C4A7E7` | Logo ring | `packages/ui/src/logoGeometry.ts` |
| `LOGO_COLORS.mint` | `#7FC8A9` | Lead agent in the logo | `packages/ui/src/logoGeometry.ts` |
| `LOGO_COLORS.mintHi` | `#C2EBD8` | Mint highlight | `packages/ui/src/logoGeometry.ts` |
| `FROSTLOGIC_BLUE` | `#2491EB` | Roof of the Frostlogic wordmark | `packages/ui/src/FrostlogicLogo.tsx` |

### Board colours

Kanban columns and options use nine hues (`BOARD_HUE`): gray `#9AA3AE`, brown `#C4A484`, orange `#EDA86A`, yellow `#F2C078`, green `#7FC8A9`, blue `#7AA2F7`, purple `#C4A7E7`, pink `#E79AC0`, red `#F08A8A`. A chip or column label is the hue as text on a 15% tint (`26` alpha) with a 25% border (`40` alpha); a lane is a 5% tint (`0D`); a card mixes 7% of the hue into `card` (`apps/desktop/src/renderer/src/screens/Artifacts/Board/boardModel.ts`).

### Whiteboard (Excalidraw) overrides

The whiteboard maps its theme onto the tokens above, plus a few hexes of its own: primary hover / darker `#8EB0F8`, darkest / active `#A3BEFA`, primary light `#1E2A44`, primary light darker and primary container `#24324F`, selection `#3A5A9C` (`apps/desktop/src/renderer/src/screens/Artifacts/excalidraw-theme.css`).

---

## 2. Type

**Families**

| Token | Stack | Use | Source |
| --- | --- | --- | --- |
| `font-sans` | `Inter, system-ui, -apple-system, 'Segoe UI', sans-serif` | All UI | `packages/ui/src/tokens.css` |
| `font-mono` | `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | Code, paths, shortcuts, model letters, percentages | `packages/ui/src/tokens.css` |

Fonts are bundled, never loaded remotely: Inter 400, 500, 600, 700 and JetBrains Mono 400, 500, latin subsets (`apps/desktop/src/renderer/src/main.tsx`).

**Base:** `body` is 13px Inter, `ink` on `ground`, antialiased (`packages/ui/src/tokens.css`).

**Size scale** (px, as used by the shared components)

| Size | Where | Source |
| --- | --- | --- |
| 9.5 | Model letter (mono) | `packages/ui/src/Chip.tsx` |
| 10.5 | Kbd (mono) | `packages/ui/src/Kbd.tsx` |
| 11 | Section label, Badge, StatusLabel, subagent chip, menu hint | `packages/ui/src/misc.tsx`, `packages/ui/src/StatusDot.tsx`, `packages/ui/src/Menu.tsx` |
| 12 | 28px button and field, chips, filter chips, underline tabs, field label, hint and error, tooltip | `packages/ui/src/Button.tsx`, `packages/ui/src/Fields.tsx`, `packages/ui/src/Tooltip.tsx` |
| 12.5 | 32px button, menu items, dialog description, EmptyState text, mono TextArea, pill checkbox | `packages/ui/src/Button.tsx`, `packages/ui/src/Menu.tsx`, `packages/ui/src/Dialog.tsx` |
| 13 | Body; 36px button; 34/36px fields; pill tabs; Toggle label | `packages/ui/src/tokens.css`, `packages/ui/src/Button.tsx`, `packages/ui/src/Fields.tsx` |
| 14 | TextArea, EmptyState title | `packages/ui/src/Fields.tsx`, `packages/ui/src/misc.tsx` |
| 15 | Centred dialog title | `packages/ui/src/Dialog.tsx` |
| 16 | Top dialog title | `packages/ui/src/Dialog.tsx` |

**Weights:** 400 body; 500 tooltip; 600 (`font-semibold`) for filled buttons, field labels, section labels, dialog and empty-state titles, selected underline tab (`packages/ui/src/Button.tsx`, `packages/ui/src/Fields.tsx`, `packages/ui/src/misc.tsx`, `packages/ui/src/Tabs.tsx`); 700 is bundled (`apps/desktop/src/renderer/src/main.tsx`).

**Line heights:** `html { line-height: normal }` (Inter ≈ 1.21), overriding Tailwind's 1.5; multi-line copy sets its own (`packages/ui/src/tokens.css`). In components: 1.4 Kbd (`packages/ui/src/Kbd.tsx`), 1.45 hints and compact empty states (`packages/ui/src/Fields.tsx`, `packages/ui/src/misc.tsx`), 1.5 TextArea and EmptyState description (`packages/ui/src/Fields.tsx`, `packages/ui/src/misc.tsx`).

**Section label:** 11px, 600, uppercase, `letter-spacing: 0.08em`, `ink-3` (`packages/ui/src/misc.tsx`).

---

## 3. Spacing

**Scale:** `tokens.css` does not override Tailwind's spacing step, so the standard Tailwind v4 step applies (`p-2`, `gap-1.5`, `h-7` …); the only custom spacing tokens are the frame sizes below (`packages/ui/src/tokens.css`). Common gaps in components: 4–8px between inline items, 8px between a field's label, input and hint, 14px inside dialogs, 20px dialog padding (`packages/ui/src/Fields.tsx`, `packages/ui/src/Dialog.tsx`).

**Frame**

| Part | Size | Token | Source |
| --- | --- | --- | --- |
| Header | 44px high | `h-header` | `packages/ui/src/tokens.css`, `apps/desktop/src/renderer/src/components/frame/Header.tsx` |
| Left rail | 56px wide | `w-rail` | `packages/ui/src/tokens.css`, `apps/desktop/src/renderer/src/components/frame/Rail.tsx` |
| Rail item | 40 × 40px, radius 10 | `w-10 h-10 rounded-lg` | `apps/desktop/src/renderer/src/components/frame/Rail.tsx` |
| Status bar | 26px high | `h-status` | `packages/ui/src/tokens.css`, `apps/desktop/src/renderer/src/components/frame/StatusBar.tsx` |
| Main area | at least 360px wide | `MAIN_MIN_WIDTH` | `apps/desktop/src/renderer/src/lib/panels.ts` |

**Sidebars** are resizable; default width (min–max) in px (`apps/desktop/src/renderer/src/lib/panels.ts`):

| Sidebar | Default | Range |
| --- | --- | --- |
| Wall projects | 248 | 200–520 |
| Wall artifacts | 280 | 240–560 |
| Focus agents | 216 | 180–440 |
| Focus inspector | 340 | 300–720 |
| Files tree | 270 | 200–640 |
| Files search / activity | 300 | 260–640 / 240–560 |
| Review files / summary | 260 / 340 | 200–600 / 280–600 |
| Source control | 320 | 260–560 |
| Artifact details | 380 | 300–720 |
| Artifact agent panel | 400 | 320–720 |
| Design panel / layers | 280 / 240 | 240–520 / 180–480 |
| Board card / readiness | 420 / 340 | 320–760 / 280–560 |
| Marketplace categories / details | 220 / 380 | 180–420 / 300–720 |
| Settings sections | 230 | 190–420 |

**Control heights:** buttons 28 / 32 / 36; icon buttons 28 / 32 / 40; fields 28 / 34 / 36; segmented control 26 / 28; underline tabs 34, pill tabs 32; filter chip 28; context chip 26; subagent chip 22; Badge 20; menu item 32; Toggle track 34 × 20 (`packages/ui/src/Button.tsx`, `packages/ui/src/Fields.tsx`, `packages/ui/src/SegmentedControl.tsx`, `packages/ui/src/Tabs.tsx`, `packages/ui/src/Chip.tsx`, `packages/ui/src/misc.tsx`, `packages/ui/src/Menu.tsx`, `packages/ui/src/Toggle.tsx`).

**Dialogs:** width 440 (confirm), 560, 720 (Spawn) or a CSS length; `top` dialogs sit 64px from the top; height capped at the window minus 32px (`packages/ui/src/Dialog.tsx`).

**Icons:** 18px default, stroke 1.7, round caps and joins, `fill: none` (the `ico` utility) (`packages/ui/src/tokens.css`, `packages/ui/src/Icon.tsx`).

---

## 4. Radii

| Token | Value | Use | Source |
| --- | --- | --- | --- |
| `rounded-xs` | 3px | Tiny chips | `packages/ui/src/tokens.css` |
| `rounded-sm` | 6px | 28px buttons and fields, segments, tag chips, icon buttons | `packages/ui/src/tokens.css`, `packages/ui/src/Button.tsx` |
| `rounded-md` | 8px | 36px buttons, 34/36px fields, menus, pill tabs, inset segmented control | `packages/ui/src/tokens.css`, `packages/ui/src/Fields.tsx` |
| `rounded-lg` | 10px | Rail items, panels, `radius={10}` cards, TextArea, 40px icon buttons | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `rounded-xl` | 12px | Agent tiles, project cards (Card default) | `packages/ui/src/tokens.css`, `packages/ui/src/misc.tsx` |
| `rounded-2xl` | 14px | Centred dialogs | `packages/ui/src/tokens.css`, `packages/ui/src/Dialog.tsx` |
| `rounded-3xl` | 16px | Top dialogs (Spawn) | `packages/ui/src/tokens.css`, `packages/ui/src/Dialog.tsx` |

Off-scale radii used by components: 4px Kbd (`packages/ui/src/Kbd.tsx`); 7px 32px buttons and tooltips (`packages/ui/src/Button.tsx`, `packages/ui/src/Tooltip.tsx`); 9px header segmented control (`packages/ui/src/SegmentedControl.tsx`); 10px Badge, Toggle track, TeachingTip (`packages/ui/src/misc.tsx`, `packages/ui/src/Toggle.tsx`, `packages/ui/src/TeachingTip.tsx`); pills at half their height: 11px subagent chip, 13px context chip, 14px filter chip (`packages/ui/src/Chip.tsx`); full circles for status dots (`packages/ui/src/StatusDot.tsx`).

---

## 5. Shadows

| Token | Value | Use | Source |
| --- | --- | --- | --- |
| `shadow-dialog` | `0 20px 60px rgb(0 0 0 / 0.5)` | Dialogs, menus, context menus, teaching tips | `packages/ui/src/tokens.css`, `packages/ui/src/Dialog.tsx`, `packages/ui/src/Menu.tsx`, `packages/ui/src/ContextMenu.tsx`, `packages/ui/src/TeachingTip.tsx` |
| `shadow-toast` | `0 10px 30px rgb(0 0 0 / 0.4)` | Toasts | `packages/ui/src/tokens.css`, `apps/desktop/src/renderer/src/components/frame/Toasts.tsx` |
| `shadow-tip` | `0 6px 20px rgb(0 0 0 / 0.4)` | Tooltips; the code editor's large shadow | `packages/ui/src/tokens.css`, `packages/ui/src/Tooltip.tsx`, `apps/desktop/src/renderer/src/screens/Files/monaco/monaco.css` |

Cards and panels have no shadow: they are set apart by a border (`line-2`) and surface colour (`packages/ui/src/misc.tsx`). The whiteboard's islands use a 1px `line-2` ring instead of a shadow (`apps/desktop/src/renderer/src/screens/Artifacts/excalidraw-theme.css`).

**Motion:** toasts enter with `animate-toast-in` (160ms ease-out, 6px rise and fade); use it as `motion-safe:animate-toast-in` (`packages/ui/src/tokens.css`).

---

## 6. Components

All shared components come from `@oide/ui` (`packages/ui/src/index.ts`). They are plain React, take `className`, and use real `<button>`, `<a>`, `<input>` and `<label>` elements. Join classes with `cn` (clsx) (`packages/ui/src/cn.ts`).

### Button, LinkButton

The action button; `LinkButton` is the same look on an `<a href>` (`packages/ui/src/Button.tsx`).

- `variant`: `primary` / `accent` (accent fill, `on-accent` text, 600), `secondary` / `outline` (default; transparent, `line-3` border), `ghost` (no border, `ink-3`; underlined as a `LinkButton`), `warn` (amber fill), `warn-outline`, `danger` (red outline), `review` (review-blue fill), `review-outline`.
- `size`: `28` (default, 12px text), `32` (12.5px), `36` (13px).
- `icon` (leading icon name), `kbd` (shortcut hint after the label), `loading` (`Button` only: spinner, disabled, `aria-busy`).
- A disabled button keeps its `title`, so say why it is disabled.

```tsx
<Button variant="primary" size={36} icon="plus">Spawn agent</Button>
<Button variant="warn" kbd="Y">Allow once</Button>
<Button variant="review-outline" loading={opening}>Opening PR…</Button>
```

### IconButton

Icon-only button; `aria-label` is required (`packages/ui/src/Button.tsx`). `icon`, `size` `28` / `32` / `40`, `iconSize`, `variant` `ghost` (default) / `outline` / `accent`.

```tsx
<IconButton icon="close" aria-label="Close" />
```

### Icon

Inline stroke SVG; never emoji (`packages/ui/src/Icon.tsx`). `name` from `ICON_NAMES` (agents, artifacts, board, file, source-control, marketplace, settings, search, chevrons, terminal, pause, play, stop, info, alert-circle, warning, check, plus, close, folder, subagents, branch, copy, trash, link, bell, comment, layers, alignment and editor icons …), `size` (default 18), `title` (announces it; otherwise `aria-hidden`).

### Kbd

Keyboard hint: mono 10.5px, 1px border, radius 4 (`packages/ui/src/Kbd.tsx`). `tone`: `default`, `on-fill` (on filled buttons), `warn`.

### StatusDot, StatusLabel

`StatusDot`: a circle in a status colour from `status`, `subagentStatus` or `color`; `size` 6 (status bar, subagent chips), 7 (default; tiles, sidebar), 8 (Focus title). `StatusLabel`: dot plus label at 11px in the status colour, with optional `detail` ("Running · 14m") and `label` override (`packages/ui/src/StatusDot.tsx`).

### ContextRing, ContextRingButton, ContextMeter

How full an agent's context is (`packages/ui/src/ContextRing.tsx`). `ContextRing`: `used` 0–1, `size` (default 22), `strokeWidth`, `color`, `warnAt` (default 0.65, amber), `dangerAt` (default 0.85, red); below `warnAt` it is `accent`. `ContextRingButton`: the clickable ring that opens /compact, `variant` `tile` / `header`, `subject`, `tooltip`. `ContextMeter`: small ring plus mono percent for lists. Helpers: `contextLevel`, `contextColor`, `contextPercent`, `contextFraction`, `formatContextTokens`.

### Chip, FilterChip, ModelLetterChip, ModelLetter

(`packages/ui/src/Chip.tsx`)

- `Chip`: `variant` `context` (26px rounded chip on `selected`: an attached artifact, file or URL) or `tag` (radius 6, on `selected`); `icon`, `iconColor`, `onRemove` with `removeLabel` adds a × button.
- `FilterChip`: a 28px toggle pill with `aria-pressed`; `selected`, `tone` `default` / `warn` (amber label, "Needs you · 2").
- `ModelLetterChip`: 22px subagent pill with status dot, `name` and model letter (H/S/O/F); amber when needs-permission; tooltip from `detail` / `detailText`. Takes `name`, `model`, `status`.
- `ModelLetter`: the letter alone (mono 9.5px, `ink-3`).

### SegmentedControl

A radiogroup of pills, arrow keys move the selection (`packages/ui/src/SegmentedControl.tsx`). `options` (`value`, `label`, `disabled`), `value`, `onChange`, `label` (accessible name), `variant` `header` (on `card`, radius 9) / `inset` (on `chrome`, radius 8, selected is 600), `size` `26` / `28`.

```tsx
<SegmentedControl label="Project scope" value={scope} onChange={setScope}
  options={[{ value: 'all', label: 'All' }, { value: 'one', label: 'This project' }]} />
```

### Tabs

WAI-ARIA tabs, arrow keys (`packages/ui/src/Tabs.tsx`). `tabs` (`id`, `label`, `disabled`), `value`, `onChange`, `label`, `idPrefix`, `variant` `underline` (34px, 2px accent underline on the selected tab) / `pill` (32px bordered pills, selected = accent border on `selected-2`), `tabClassName`. Put `tabPanelProps(idPrefix, id)` on each panel.

### Toggle, Checkbox

(`packages/ui/src/Toggle.tsx`)

- `Toggle`: a `role="switch"` button, 34 × 20 track, 14px knob, `accent` when on, `line-3` when off. `checked`, `onChange(checked)`, `label` (or `aria-label`).
- `Checkbox`: native checkbox with `accent-color` and a real label. `checked`, `onChange`, `label`, `description` (12px `ink-3` line under it), `variant` `plain` / `pill` (30px chip on `selected`).

### TextField, TextArea, Select, fieldClass

Form fields with a real `<label>` (`packages/ui/src/Fields.tsx`). Shared props: `label`, `hideLabel` (visually hidden label), `hint`, `error` (red text, `bad-line` border, `aria-invalid`), `containerClassName`, `surface` `card` / `chrome`. Focus turns the border `accent`.

- `TextField`: `size` `28` / `34` (default) / `36`, `surface` default `card`, `mono`.
- `TextArea`: 14px, line height 1.5, radius 10, `surface` default `chrome`, `rows` (default 3), `mono`, `resizable` (drag taller, never below `rows`).
- `Select`: native `<select>` with `options` (`value`, `label`, `disabled`), `size`, `surface`.
- `fieldClass(size, surface, invalid, className)`: the field look for a custom input.

```tsx
<TextField label="Branch name" hint="Letters, digits and dashes." mono />
<TextArea label="Goal" hideLabel rows={4} resizable />
```

### SectionLabel

Uppercase section heading: 11px, 600, 0.08em tracking, `ink-3`; `as` `span` / `h2` / `h3` / `div` (`packages/ui/src/misc.tsx`).

### Card

The surface for tiles and panels (`packages/ui/src/misc.tsx`). `tone` `default` / `muted` (`card` on `line-2`), `needs` (amber), `review` (blue), `error` (red); `radius` `12` (default; agent tiles, project cards) / `10` (panels, artifact cards); `as` `div` / `article` / `section` / `li`; `interactive` (border turns `line-hover` on hover).

```tsx
<Card tone="needs" as="article" interactive>…</Card>
```

### Badge

Small 20px pill ("not reviewed", "Bypass", "read only", "edited") (`packages/ui/src/misc.tsx`). `tone` `neutral`, `warn`, `ok`, `bad`, `review`, `accent`, `violet`; optional `icon` (12px).

### DiffStat

"7 files · +214 −37" with additions in `ok` and deletions in `bad`, using the U+2212 minus (`packages/ui/src/misc.tsx`). `additions`, `deletions`, `files`, `mono`.

### EmptyState, Spinner

(`packages/ui/src/misc.tsx`)

- `EmptyState`: `icon`, `title`, `description`, `action`; `size` `default` (centred, for a whole empty area) / `compact` (left-aligned card block for side panels). Say why it is empty in one sentence and offer the one action that fixes it.
- `Spinner`: `role="status"`, `size` (default 16), `label` (default "Loading"); `accent` arc on a `line-4` track.

### Dialog

Accessible modal: focus trap, Esc closes, focus returns to the opener (`packages/ui/src/Dialog.tsx`). `open`, `onClose`, `title`, `description`, `footer` (right-aligned actions), `width` (440 default, 560, 720 or a CSS length), `position` `center` (confirms; radius 14, 20px padding, 15px title) / `top` (large forms; 64px from the top, radius 16, 16px title, ruled header and footer, no body padding: content brings its own `px-5`), `showClose`, `headerActions`, `dismissOnScrim`, `initialFocus`, `icon`. On `card` with a `line-3` border, `shadow-dialog`, over `scrim`. A popover inside a dialog must portal out.

```tsx
<Dialog open={open} onClose={close} title="Compact this session?"
  footer={<><Button onClick={close}>Cancel</Button><Button variant="primary">Compact</Button></>}>
  …
</Dialog>
```

### Menu, ContextMenu

(`packages/ui/src/Menu.tsx`, `packages/ui/src/ContextMenu.tsx`)

- `Menu`: a menu button and dropdown (min 180px, `card`, `line-3` border, radius 8, `shadow-dialog`, 32px items). `trigger`, `label`, `triggerTitle`, `items`, `align` `start` / `end`, `side` `bottom` / `top`, `portal` (render in `document.body` inside clipping boxes).
- `MenuItem`: `id`, `label`, `onSelect`, `icon`, `disabled`, `danger` (red text), `hint` (11px `ink-3`), `checked` (pick-one item with an accent tick), `title`.
- `ContextMenu`: a right-click menu at a viewport point, min 200px; entries are `MenuItem`s or `{ id, separator: true }` (a `line-2` rule).

### Tooltip

Light bubble (`toast` fill, `on-accent` text, 12px / 500, radius 7, `shadow-tip`) on hover and keyboard focus; sets `aria-describedby` (`packages/ui/src/Tooltip.tsx`). `content`, `placement` `top` (default) / `top-start` / `top-end` / `bottom` / `bottom-start` / `bottom-end`, `portal` (for triggers in scroll boxes), `disabled`, `anchorClassName`.

```tsx
<Tooltip content="Choose a location first." portal>
  <Button aria-disabled>Create</Button>
</Tooltip>
```

### TeachingTip (and the app's OnceTip)

A one-time coach mark: dark `card` with an `accent` border, radius 10, `shadow-dialog`, an arrow pointing at `anchorRef`; non-modal and never takes focus (`packages/ui/src/TeachingTip.tsx`). `anchorRef`, `placement` top / bottom / left / right, `title`, body as `children`, `closeText`, `width`, `layer` `page` / `dialog`. Show it once through the desktop renderer's `OnceTip`, whose `id` must be in `TIP_IDS` (`apps/desktop/src/renderer/src/components/OnceTip.tsx`, `packages/protocol/src/settings.ts`).

```tsx
<OnceTip id="spawn.minimized" anchorRef={tabRef} when={docked} placement="top" title="Your draft is parked here">
  The Spawn dialog is minimized to this tab. Click it to pick up your draft; × discards the draft.
</OnceTip>
```

### Logo, FrostlogicLogo

`Logo`: the oIDE mark in fixed brand colours; `variant` `mark` / `wordmark`, `size` (default 20), `tone` `brand` / `mono` (`currentColor`), `title` (`packages/ui/src/Logo.tsx`). `FrostlogicLogo`: the company wordmark, roof in `#2491EB`, word in `currentColor` (`packages/ui/src/FrostlogicLogo.tsx`).

### ResizableAside (desktop renderer)

Every screen's left and right sidebars render through it, with the widths in §3; its edge is a focusable separator with a 2px `accent` line on hover, focus and drag (`apps/desktop/src/renderer/src/components/ResizableAside.tsx`, `apps/desktop/src/renderer/src/lib/panels.ts`).

### Status and accent helpers

`agentStatusMeta(status)` / `subagentStatusMeta(status)` return `label`, `color` and the card `tone` for a state; `statusColors` (`C`) holds the status colours as CSS variables for SVG and inline styles; `modelLetter(model)` / `modelFamily(model)` name the model (`packages/ui/src/status.ts`). `setAccent(hex)` and `ACCENT_OPTIONS` switch the accent (`packages/ui/src/accent.ts`).
