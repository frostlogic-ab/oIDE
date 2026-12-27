## [2026-12-27] build | The merge question says when work is not Verified

"Merge into main?" looked the same whether the checks passed, failed, still ran or never ran. When the project has checks and
the work is not Verified it now warns with the state in words ("Its checks failed") and the button reads **Merge anyway**; a
project without checks gets a neutral note ([Review › Merge conflicts](../pages/screen-review.md#merge-conflicts)).

- Work that changed since it was Verified warns too, as Review › Verification already says it no longer counts.
- The merge is described in plain words; `git merge --no-ff` is a detail under it.
- The conflict flow is unchanged: a merge that would conflict lands nothing, so it shows no such warning.
- `agent_merged` carries `gate`: how often people merge work that is not Verified ([telemetry](../pages/telemetry.md)).
