## [2026-12-07] build | Spawn: a removed account no longer blocks a custom lead model

TODO: what changed and why. Link the pages it touched as ../pages/<page>.md.
`buildSpec` (Spawn) no longer refuses a removed Claude Code account when the lead model is a custom model
("Your models"): a custom model has no Claude plan, Spawn hides the Account select for it, so the error showed
nowhere and Spawn / Save as schedule… seemed to do nothing. The account is ignored for a custom lead, as it
already was in the spec. Updated [screen-spawn](../pages/screen-spawn.md). The same invisible error when every
extra account was removed (the select hides on an empty list) is filed as its own card.
