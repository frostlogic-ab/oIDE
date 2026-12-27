## [2026-12-27] build | Reading and steering an agent from a phone

Card c_1x9wzd1vnq. On a phone Focus's header hid the pull request and cut its buttons, Find needed Ctrl+F, a message's menu
needed a long press nobody knows of, and a plan could not be commented on.

- The header has one action for the state (Stop, Resume, Review, Unarchive, Run again) and More with every other one, the pull
  request, Rename and the Inspector included.
- Find in transcript opens from More; its bar is a row above the transcript and comes to the top when the keyboard opens.
- A `···` under each message by touch opens its right-click menu.
- Plan comments follow `selectionchange` by touch, with Comment at the lower edge of the panel, away from the phone's own menu.
- The agent list and the Inspector fill the session, with 44px rows and no key hints; tables and code scroll inside themselves.
- Focus's markdown has its own class, `oide-md-chat`: the artifact documents' `.oide-md` padding reached it.
- `Menu` has `triggerRef`, and its list is at most 80% of the visible height on a phone.
- No new telemetry: `context_menu_opened` (`focus_message`) and `focus_transcript_find` already count these, and web mode sends none.
- At 1280px with a mouse, ten states before and after were compared pixel by pixel: only times differ.
- Pages: [screen-focus](../pages/screen-focus.md#reading-and-steering-on-a-phone), [phone](../pages/phone.md).
- Tests: `e2e/phone-focus-read.spec.ts` and new cases in seven unit test files.
