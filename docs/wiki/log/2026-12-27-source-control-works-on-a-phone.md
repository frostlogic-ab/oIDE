## [2026-12-27] build | Source control works on a phone

On a phone a worktree row lost Review and ···, and the names shrank to nothing.
[screen-source-control](../pages/screen-source-control.md#on-a-phone) describes what it is now.

- One scrolling column with "Ready to review" on top. The right column was the first [sheet](../pages/phone.md#side-panels-are-sheets);
  it is inline now, because it holds what a person comes for.
- Worktree rows, card headers and "Your changes" wrap; names and branches are shown whole. The dialogs' lists scroll with the
  dialog. Switch branch does not open the keyboard by touch.
- `phone-sheets.spec.ts` needed another screen: the Marketplace's details are a sheet now (opened by tapping an extension). The rest
  of the Marketplace on a phone is its own card.
- `gitStore.ts`: a commit during a running refresh left the committed files on the card (older than this change; the new spec hit it).
- `phone-source-control.spec.ts`. At 1280px the page and its four dialogs were compared with the build before, pixel by pixel: the
  same. Not checked on a real iPhone or Android phone. No telemetry event: the actions are the ones already counted.
