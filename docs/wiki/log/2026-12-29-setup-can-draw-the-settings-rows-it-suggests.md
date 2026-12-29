## [2026-12-29] build | Setup can draw the settings rows it suggests

First-run setup's Suggested settings step shows real settings with their real switches, so their rows had to be usable outside Settings.
Max running, Default focus and Allow Bypass moved out of their sections into `setupRows.tsx`, and every row setup suggests takes an
optional reason (`desc`) and `badge`. New for setup only: one switch over the four desktop notifications and one over the two pull
request fixes. Settings looks and saves as before. See
[screen-settings › The rows setup suggests](../pages/screen-settings.md#the-rows-setup-suggests).
