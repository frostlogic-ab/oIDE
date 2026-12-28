## [2026-12-28] build | Designs by touch: comments, editing and the canvas

Card c_a8lhll0xnf. On a phone the Design panel hid the element it was about, the comment form lay outside the preview, two fingers
did nothing on the canvas, and a tap on a frame's edge could remove it with a button nobody saw.
[A design on a phone](../pages/screen-artifacts.md#a-design-on-a-phone) describes what it is now.

- New in shared parts: `half` sheets of `ResizableAside` ([phone](../pages/phone.md#side-panels-are-sheets)). New messages to the
  preview's picker: `oide-tap`, `oide-show`, and `scale` in `oide-pins`. The messages it sends are the same.
- Decided here: by finger a drag always moves the canvas. Moving frames, the drag handles and measuring with Alt stay with the mouse.
- Fixed on the way: on the web server the picker gave a page's address (`_frame/<key>/artifact/<id>/index.html`) where its file belongs,
  so a comment sent to the agent named no file of the design.
- No telemetry event: a phone reaches oIDE in web mode only, which sends none ([telemetry](../pages/telemetry.md)).
- Not checked on a real iPhone or Android phone.
- Tests: `e2e/phone-design.spec.ts` and new cases beside the components.
