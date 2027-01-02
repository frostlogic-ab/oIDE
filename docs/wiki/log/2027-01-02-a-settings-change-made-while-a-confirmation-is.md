## [2027-01-02] build | A settings change made while a confirmation is open is not saved unasked

`settings.update` planned its native questions once and saved after the yes without looking again. With "Merge Verified
work into main in p1?" open (no push), "And push main" saved from another window, the phone or the orchestrator asked
nothing, as the project was still on Manual; the yes then turned on Merge into main with push, which no dialog had named.

- `confirmExecSettings` plans the patch again after the last answer. A question that was not asked in exactly those words
  refuses the change with the existing conflict "The settings changed meanwhile, so nothing was saved. Try again."; a plan
  that asks the same or less saves as before ([verification](../pages/verification.md#how-work-lands-one-choice-per-project),
  [security](../pages/security.md#local-landing-the-merge-queue)).
- Planning reads the project's checks, so a save during that read makes it plan once more. This also covers a change that
  opened no dialog at all.
- A CLI path picked in the file dialog counts as picked in both plans, so it still asks nothing, once.
- `settings.saveCustomModel` follows the same rule. No new telemetry: `landing_mode_changed` still counts saved choices only.
