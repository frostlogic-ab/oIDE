## [2026-12-07] build | Spawn takes the person to the first field with an error

Spawn agent and Save as schedule… used to move focus only for a goal error; errors on Work in, Mode,
account, models or attempts, and the form-level line, could sit scrolled out of the tall dialog, so the
button seemed to do nothing. Now the first field in form order with an error is scrolled into view and
focused, every field error is tied to its control (`aria-describedby`, `aria-invalid`, including the Mode and
Models radiogroups and Parallel attempts), and the form-level line is an alert scrolled into view. Strategy
errors show under Models instead of a second bottom notice. Page: [screen-spawn](../pages/screen-spawn.md#validation).
