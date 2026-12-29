## [2026-12-29] build | Setup step 5 explains the Vault and makes it

The Vault step of first-run setup shows the request an agent makes for a credential, as a picture with the real card's styles, and
offers what comes next: Create vault, Unlock or Add entry, or says that the page needs HTTPS. The Vault itself is unchanged.

The `vault` route has a new option `add`, which opens the form for a new entry and is used up on arrival. `useStateFocus` moved out of
the Vault screen so that the step can use it. `pnpm dev:web` has a Vault now (`?vault=locked|unlocked|insecure`).

No new telemetry: `setup_step_done`, `vault_created` and `vault_entry_added` already say whether the step works.

Pages: [setup](../pages/setup.md), [screen-vault](../pages/screen-vault.md).
