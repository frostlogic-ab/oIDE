## [2026-12-08] review | Variations: no overwrite on Use this one, comments follow, real-CLI and Electron checks

Review round on Explore variations ([artifacts](../pages/artifacts.md#variations)). Use this one moved a
variant's other files beside the entry without looking: a variant's own `style.css` replaced the design's shared
one, which the other pages and variants still used. `promotePlan` now takes the design's files and gives a
clashing file a free name (`bold-style.css`), with the links following it, and the toast says so. Comments pinned
on a variant's page move to the entry when it is used and go when it is discarded
([screen-artifacts](../pages/screen-artifacts.md#variations)).

The in-app check ran with the real `claude` CLI (`test/conformance/real-variations.test.ts`, opt-in): the
Explore variations… message gave three directions (editorial, poster, terminal) with READMEs in one write, the
entry untouched; Use this one on poster made it the page Preview opens on. The new Electron e2e
(`e2e/artifacts.spec.ts` › Variations) shows the same in the built app, from its own files or the real run's
(`OIDE_E2E_VARIATIONS_FROM`). Screenshots of frames need a headed window (`OIDE_E2E_HEADED=1`): the hidden e2e
window does not paint the cross-origin preview frames, though they load.
