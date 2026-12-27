import { gateBatchStatusLine } from '@oide/protocol';
import { Tooltip } from '@oide/ui';
import { useAgents } from '../../stores/agents';

/** "Checks · 3 together · 2 waiting", while the gate checks several submissions together. */
export const useGateBatchLine = () => useAgents((s) => gateBatchStatusLine(Object.values(s.byId).map((a) => a.checksRun)));
export const GATE_BATCH_ABOUT =
  "oIDE merged several submissions on top of each other and runs the project's checks once for all of them. Turn it off or limit it in Settings › Projects.";

/**
 * "Checks · 3 together · 2 waiting" in the status bar, beside Autopilot and Landing, only while the verification gate
 * checks several submissions together (ADR 0050).
 */
export function GateBatchStatus() {
  const line = useGateBatchLine();
  if (!line) return null;
  return (
    <Tooltip
      content={
        <>
          <span className="block">{line}</span>
          <span className="block mt-1 font-normal">{GATE_BATCH_ABOUT}</span>
        </>
      }
      placement="top-end"
      portal
      className="whitespace-normal! w-max max-w-[420px]"
    >
      <span tabIndex={0} className="truncate max-w-[300px] text-ink-2" data-testid="gate-batch-status">
        {line}
      </span>
    </Tooltip>
  );
}
