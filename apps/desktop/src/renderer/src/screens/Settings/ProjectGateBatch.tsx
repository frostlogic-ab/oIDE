import { useState } from 'react';
import { GATE_BATCH_AUTO_CAP, GATE_BATCH_MAX, gateBatchOf, type GateBatch, type Project, type Settings } from '@oide/protocol';
import { cn } from '@oide/ui';
import { Row, inp, savePatch } from './ui';

/**
 * Settings › Projects › Checks › "Check submitted work together" (ADR 0050): how many submissions the verification
 * gate may check in one run. Auto for every project until a person chooses; on this computer only.
 */
export function ProjectGateBatch({ project, settings, onSaved }: { project: Project; settings: Settings; /** A change was saved (the Autopilot screen counts it). */ onSaved?: () => void }) {
  const [busy, setBusy] = useState(false);
  const value = gateBatchOf(settings, project.id);
  const save = async (v: GateBatch) => {
    setBusy(true);
    const saved = await savePatch({ agents: { verification: { gateBatch: { [project.id]: v } } } });
    setBusy(false);
    if (saved) onSaved?.();
  };
  return (
    <Row
      setting={`agents.verification.gateBatch.${project.id}`}
      title="Check submitted work together"
      desc={`Auto checks up to ${GATE_BATCH_AUTO_CAP} submissions in one run, fewer when runs often fail, and waits at most 3 min for more. When a run fails, only the agent whose change broke it gets the failure.`}
    >
      {({ titleId, descId }) => (
        <select
          aria-labelledby={titleId}
          aria-describedby={descId}
          className={cn(inp, 'w-[110px]')}
          disabled={busy}
          value={String(value)}
          onChange={(e) => void save(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
        >
          <option value="auto">Auto</option>
          <option value="1">Off</option>
          {Array.from({ length: GATE_BATCH_MAX - 1 }, (_, i) => i + 2).map((n) => (
            <option key={n} value={n}>
              Up to {n}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
}
