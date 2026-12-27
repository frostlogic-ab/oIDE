## [2026-12-27] build | Review works on a phone

On a phone Review's three columns did not fit, and much of it needed a mouse or keys.
[screen-review](../pages/screen-review.md#on-a-phone) describes what it is now.

- Files, Diff and Summary one at a time with a switch, all kept mounted (`ResizableAside`'s new `part`,
  [phone](../pages/phone.md#parts-one-at-a-time)). The comment box stands under the diff, above the keyboard.
- By touch: step buttons for files and changes, ··· on a file, Edit on an unsent comment (new `review.updateComment`), and Cancel
  asks before it throws text away.
- Changed at every width: `[` before the first change goes to the previous file (`]` already went to the next), files without hunks
  are passed over, and another file opens at its top.
- Found by the new spec: a long breadcrumb slid the whole app 16px sideways on a phone. The spec now checks that nothing does.
- `phone-review.spec.ts` comments, sends feedback, opens a pull request and merges by tapping. At 1280px six states (unified, a
  comment being written and added, split, the merge dialog, a design compare) were compared with main, pixel by pixel: the same.
  Not checked on a real iPhone or Android phone.
