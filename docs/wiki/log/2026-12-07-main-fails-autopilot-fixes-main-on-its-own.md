## [2026-12-07] build | Main fails: Autopilot fixes main on its own

When main failed a declared check, Autopilot held every start of the project and waited for a person while
approved cards piled up. Now oIDE fixes main itself ([autopilot › Fix main on its own](../pages/autopilot.md#fix-main-on-its-own);
ADR 0037 and ADR 0039 amendments of this date):

- Settings › Agents › Autopilot › **Fix main on its own**, per project (`agents.autopilot.fixMain`, on unless
  turned off), also under Limits in the readiness panel.
- `MainFixService` (`services/main-fix.ts`): on `onMainChanged` it adds one card, author `oide`, at the top of
  the Autopilot board's queue, "Fix main: Build fails on 9f5b307": checks and commands, the commit, the merges since
  the check last passed, the first 4 KB of the failing output (handed over once by `BaseChecksService`, memory only),
  acceptance criteria. Approved by the setting through oIDE's own record, only while the card reads as written
  ([kanban-boards](../pages/kanban-boards.md#approval-by-a-person)).
- Autopilot starts it first and despite `main_failing`; Pause, the usage ceiling and the account lines still
  apply, the daily cap and the review limit do not.
- The gate never sends it back as `base-failing` ([verification](../pages/verification.md#not-caused-by-this-branch-the-base-comparison));
  local landing merges it first; the forge's auto-merge is asked for it while main's CI is red.
- Any merge into main looks at main at once (`lookNow`): the hold ends and the next card starts, no restart.
- A failing fixer notifies the person and no second fixer starts for the same failure.
- Status bar: "Autopilot holding: main fails Build · fixing (agent)" (opens it) or "· fix waiting for you".
- Telemetry `main_fix { outcome }` ([telemetry](../pages/telemetry.md)).
- Tests: unit cases in `autopilot.test.ts`, `base-checks.test.ts`, `verification.test.ts`, `local-landing.test.ts`,
  `StatusBar.test.tsx`, `boardModel.test.ts`; end to end in `test/integration/autopilot-fix-main.test.ts` (local
  landing, and forge auto-merge while main's CI is red).
