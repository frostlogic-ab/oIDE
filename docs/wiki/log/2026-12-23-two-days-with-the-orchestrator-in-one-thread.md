## [2026-12-23] build | Two days with the orchestrator in one thread, before and after

One test over all the parts that keep the orchestrator's context small, next to the measured baseline
([orchestrator](../pages/orchestrator.md#before-and-after-two-days-in-one-thread)).

- `orchestrator-long-thread.test.ts` replays two days shaped like the measured session on the real services, and once more with
  the parts switched off: a peak of 100,210 tokens against 256,717, and 36 turns started by events against 240. Every message of
  the person arrives once and in order over three renewals. The real numbers after the change are still to come.
- `e2e/orchestrator-long-thread.spec.ts` shows the same in the built app, with `OIDE_E2E_RENEW_AT`
  ([testing](../pages/testing.md)).
- fake-claude can report a context that grows (`--fake-context`) and follow a script (`--fake-script`).
- The context report counts renewed sessions; it took the first call of one for a cold cache rewrite.
- The thresholds of a renewal stay as they are: the replay gave no reason to change them.
- Found on the way: `topic_set` is now the largest source in the replay, filed as a card.
