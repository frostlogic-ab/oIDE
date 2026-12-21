## [2026-12-21] build | E2E for research with fake-claude, and the guide's Research section

fake-claude plays the research agent: `research` (read the record, one write of `doc.md` and `sources.md`, a follow-up
adds a line under Next steps) and `research-question` (AskUserQuestion first, in every mode). `e2e/research.spec.ts`
drives Artifacts › Research… through the record, a follow-up and Plan cards…, and checks that no board changes until the
person hands the record over. The guide's Artifacts page has "Research with an agent", and the security model a
paragraph on research agents. Pages: [research](../pages/research.md), [testing](../pages/testing.md).
