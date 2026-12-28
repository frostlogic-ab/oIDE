## [2026-12-28] build | A dialog with an autoFocus field gives the focus back

The shared `Dialog` read its opener in an effect, after React had applied a field's `autoFocus`: the "opener" was the dialog's own field,
gone at close, and the focus was lost to the page. It now remembers what had the focus in an insertion effect, which runs before `autoFocus`.
A dialog that replaces another keeps its own `autoFocus` field and gives the focus back to the first opener. Tests in `Dialog.test.ts`; New
project checked by keyboard in the built web app. Updated [design-system](../pages/design-system.md) and [screen-vault](../pages/screen-vault.md).
