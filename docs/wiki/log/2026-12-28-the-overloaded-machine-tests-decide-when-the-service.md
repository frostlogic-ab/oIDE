## [2026-12-28] build | The overloaded machine tests decide when the service looks

Three tests in `checks.test.ts` failed now and then on a busy computer: the service looked at the machine every 10 to 20 ms
of real time while the tests slept 20 to 40 ms. In "overloaded machine (capacity before a run)" and "a changed list reaches
the runs that wait" the test now holds the clock and says when the service looks again; what is left waits for a condition,
at most 15 s. `checks.ts` is unchanged.

- The older run past its machine wait started at a look between two steps of the test, before the run that goes first was
  queued. The landing batch test released a command that had not started yet, then waited for it until the timeout.
- The "save" test had found a real, rare race in `ChecksService.save`: a look between writing the list and accepting it asks
  the person to accept it. Not fixed here: proposed as a card on the oIDE board.

Pages: [testing](../pages/testing.md).
