import type { Settings } from '@oide/protocol';
import { Toggle } from '@oide/ui';
import { H1, Row, savePatch } from './ui';

/**
 * Settings › Orchestrator (ADR 0059, wiki orchestrator.md). For now only what the orchestrator hears; the
 * Settings › Orchestrator tab card adds the rest (CLI, model, voice, approvals, drive or background).
 */
export function OrchestratorSection({ settings }: { settings: Settings }) {
  return (
    <>
      <H1>Orchestrator</H1>
      <OrchestratorAnnounceSwitch settings={settings} />
    </>
  );
}

/** "Tell me when agents finish or need me" (`orchestrator.announceEvents`, on by default). */
export function OrchestratorAnnounceSwitch({ settings }: { settings: Settings }) {
  return (
    <Row
      title="Tell me when agents finish or need me"
      desc="oIDE tells the orchestrator when an agent finishes or fails, needs you (a permission, a question, Auto mode stopped it), when work is Verified, sent back or merged, and when CI fails on main. It says what is worth hearing in one sentence. Needs you goes at once; the rest is grouped."
    >
      {({ titleId, descId }) => (
        <Toggle
          aria-labelledby={titleId}
          aria-describedby={descId}
          checked={settings.orchestrator.announceEvents}
          onChange={(v) => void savePatch({ orchestrator: { announceEvents: v } })}
        />
      )}
    </Row>
  );
}
