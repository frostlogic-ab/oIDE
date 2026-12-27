/**
 * Classes for a row that is lit or dimmed (`rowLight` in ../wallState.ts, in the row's `data-light`). A dimmed row still
 * takes clicks and focus, and the one the keyboard is on shows at full strength, so its focus ring stays visible.
 */
export const ROW_LIGHT = 'motion-safe:transition-opacity motion-safe:duration-[140ms] data-[light=dimmed]:opacity-28 data-[light=dimmed]:focus-visible:opacity-100';
