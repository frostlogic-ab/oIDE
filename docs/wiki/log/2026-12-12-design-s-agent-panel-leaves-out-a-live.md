## [2026-12-12] build | Design's Agent panel leaves out a live video export session

A video export session carries its design's `artifactId`, but it is not one of the design's conversations
(`isArtifactConversation` is false, and main leaves it out of the 3-live-conversations cap). The renderer's
`artifactAgentOf` (Artifacts `model.ts`) did not check this. So the design's Agent panel showed a live video
session as a conversation tab, and History › Continue counted it toward the cap: with 2 conversations and
1 video session, Continue was refused even though main would have allowed it. `artifactAgentOf` and the
History list (`artifactConversations`) now filter with `isArtifactConversation`, the same way main does.
Tests are in `screens/Artifacts/model.test.ts`. Page touched: [video-export](../pages/video-export.md).
