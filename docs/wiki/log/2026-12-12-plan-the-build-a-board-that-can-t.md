## [2026-12-12] build | Plan the build…: a board that can't be read keeps the dialog open

TODO: what changed and why. Link the pages it touched as ../pages/<page>.md.

Card c_07b7v8osrg. In a design's Plan with an agent dialog, picking another board that could not be read
closed the whole dialog and dropped the goal, context and images typed, although the previous board was
still read and usable. `PlanBuildDialog` (`PlanBuild.tsx`) now closes only when the first read fails; a
failed read of another board goes back to the board already read (without reading it again) and shows the
reason under the Board select. Updated [screen-artifacts](../pages/screen-artifacts.md#plan-the-build);
test in `Artifacts.test.tsx`.
