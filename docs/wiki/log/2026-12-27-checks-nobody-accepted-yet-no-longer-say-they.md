## [2026-12-27] build | Checks nobody accepted yet no longer say they changed

A project whose checks were never accepted on this computer read "This project's checks changed", as if
something had been tampered with. `checks.forProject` now answers `acceptedBefore`, and the gate's record and a
waiting run carry `firstAccept`, so Review, Settings, the Wall and the notices say "This project has checks. oIDE
runs them on agents' work once you accept them." the first time and keep the "changed" words for a list that
changed after an accept. Accepting and its native confirmation are the same. See
[verification](../pages/verification.md#first-time-or-changed).
