import { useState } from 'react';
import type { Project, Settings } from '@oide/protocol';
import { Toggle } from '@oide/ui';
import { Row, savePatch } from './ui';

/**
 * Settings › Projects › Resolve conflicts where both sides only added lines (ADR 0038 amendment 2026-12-02).
 * Per project, on this computer, on by default.
 */
export function ProjectKeepBoth({ project, settings, onSaved }: { project: Project; settings: Settings; /** A change was saved (the Autopilot screen counts it). */ onSaved?: () => void }) {
  const on = settings.agents.landing.keepBoth?.[project.id] !== false;
  const [busy, setBusy] = useState(false);
  const save = async (v: boolean) => {
    setBusy(true);
    const saved = await savePatch({ agents: { landing: { keepBoth: { [project.id]: v } } } });
    setBusy(false);
    if (saved) onSaved?.();
  };
  return (
    <Row
      setting={`agents.landing.keepBoth.${project.id}`}
      title="Resolve conflicts where both sides only added lines"
      desc="When both sides only added lines at the same spot, oIDE keeps both and runs the checks again."
      info="When oIDE merges main into a waiting agent's branch (Keep branches current, or merging Verified work on this machine) and every conflict is two sets of added lines at the same spot, like a row at the end of a table, an import or a changelog line, oIDE keeps both: main's lines first, then the branch's. It commits the merge and runs the checks again; Review shows what it kept. Any other conflict goes to Ask to resolve as before. On this computer only."
    >
      {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} disabled={busy} checked={on} onChange={(v) => void save(v)} />}
    </Row>
  );
}
