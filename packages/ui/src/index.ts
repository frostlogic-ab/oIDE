/**
 * @oide/ui: shared React components, icons and design tokens for oIDE.
 * Tokens: import "@oide/ui/tokens.css" after `@import "tailwindcss";`.
 * Inventory and usage: docs/wiki/pages/design-system.md.
 */
export { cn } from './cn.js';
export { ACCENT_OPTIONS, DEFAULT_ACCENT, setAccent } from './accent.js';
export {
  AGENT_STATUS_META,
  SUBAGENT_STATUS_META,
  agentStatusMeta,
  subagentStatusMeta,
  modelLetter,
  modelFamily,
  C as statusColors,
  type StatusMeta,
  type StatusTone,
} from './status.js';
export { Icon, ICON_NAMES, type IconName, type IconProps } from './Icon.js';
export {
  Button,
  LinkButton,
  IconButton,
  buttonClass,
  type ButtonProps,
  type LinkButtonProps,
  type IconButtonProps,
  type ButtonVariant,
  type ButtonSize,
} from './Button.js';
export { Kbd, type KbdProps } from './Kbd.js';
export { StatusDot, StatusLabel, type StatusDotProps, type StatusLabelProps } from './StatusDot.js';
export {
  ContextRing,
  ContextRingButton,
  ContextMeter,
  contextLevel,
  contextColor,
  contextPercent,
  contextFraction,
  clampFraction,
  contextTooltip,
  formatContextTokens,
  CONTEXT_BASELINE_HINT,
  DEFAULT_CONTEXT_THRESHOLDS,
  type ContextLevel,
  type ContextThresholds,
  type ContextRingProps,
  type ContextRingButtonProps,
} from './ContextRing.js';
export { Chip, FilterChip, ModelLetter, ModelLetterChip, type ChipProps, type FilterChipProps, type ModelLetterChipProps } from './Chip.js';
export { SegmentedControl, type SegmentedControlProps, type SegmentOption } from './SegmentedControl.js';
export { Tabs, tabId, tabPanelProps, type TabsProps, type TabItem } from './Tabs.js';
export { Toggle, Checkbox, type ToggleProps, type CheckboxProps } from './Toggle.js';
export {
  TextField,
  TextArea,
  Select,
  fieldClass,
  type TextFieldProps,
  type TextAreaProps,
  type SelectProps,
  type SelectOption,
} from './Fields.js';
export { ChipsField, type ChipsFieldProps } from './ChipsField.js';
export {
  SectionLabel,
  Card,
  Badge,
  DiffStat,
  EmptyState,
  Spinner,
  type CardProps,
  type BadgeProps,
  type BadgeTone,
  type DiffStatProps,
  type EmptyStateProps,
  type SpinnerProps,
} from './misc.js';
export { Dialog, type DialogProps } from './Dialog.js';
export { Menu, type MenuProps, type MenuItem } from './Menu.js';
export { ContextMenu, type ContextMenuProps, type ContextMenuEntry } from './ContextMenu.js';
export {
  useContextMenu,
  isContextMenuKey,
  type UseContextMenu,
  type UseContextMenuOptions,
  type ContextMenuBinding,
  type ContextMenuVia,
} from './useContextMenu.js';
export { watchLongPress } from './longPress.js';
export { PHONE_QUERY, TOUCH_QUERY, TURNED_QUERY, isPhone, isTouch, isTurned } from './touch.js';
export { Tooltip, type TooltipProps, type TooltipPlacement } from './Tooltip.js';
export {
  TeachingTip,
  isInView,
  teachingTipPosition,
  TEACHING_TIP_GAP,
  type TeachingTipProps,
  type TeachingTipPlacement,
  type TeachingTipPosition,
} from './TeachingTip.js';
export { Logo, type LogoProps } from './Logo.js';
export { FrostlogicLogo, FROSTLOGIC_BLUE, type FrostlogicLogoProps } from './FrostlogicLogo.js';
export { LOGO_COLORS, LOGO_SHAPES, type LogoShapes } from './logoGeometry.js';
