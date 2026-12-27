/** A row's place while a group of agents is lit up on the line (`rowLight` in screens/Wall/wallState.ts). */
export type RowLight = 'lit' | 'dimmed';

/**
 * Classes for a row with a `data-light` (a `RowLight`). A dimmed row still takes clicks and focus, and the one the
 * keyboard is on shows at full strength, so its focus ring stays visible.
 */
export const ROW_LIGHT = 'motion-safe:transition-opacity motion-safe:duration-[140ms] data-[light=dimmed]:opacity-28 data-[light=dimmed]:focus-visible:opacity-100';
