## [2026-12-27] build | Files works on a phone

Card c_hu4qalv64h. Tree, editor and activity needed 800px, and rename, delete, paste, discard, closing a tab and replacing needed a
mouse or keys. [screen-files](../pages/screen-files.md#on-a-phone) describes what it is now.

- The tree or the search first, then the editor with Back; the activity panel is a sheet. Back keeps the tree's place and folders.
- By touch: 44px rows, "…" on the chosen row, Save and Cancel beside a name (closing the keyboard saves nothing), × on every tab,
  replace buttons that always show. The replace dialog shows the changed part of long lines.
- Found by the new spec: Monaco's minimap stays visible inside a `visibility: hidden` box and took the taps on the tree
  ([phone](../pages/phone.md#parts-one-at-a-time)).
- `phone-files.spec.ts` does all of it by tapping ([testing](../pages/testing.md)). At 1280px eight states (tree, tabs, row menu,
  rename, a refused name, search, the replace dialog, after closing the search) are the same as before, byte for byte.
  Not checked on a real iPhone or Android phone. The editor, images and the terminal panel are another card (c_26qdl4y7q2).
