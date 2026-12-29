import { Toggle } from '@oide/ui';
import { saveOrchestrator } from './orchestratorPatch';
import { Row } from './ui';

/** "Hey oIDE" (`orchestrator.wakeWord`). `web`: the microphone's audio goes to the oIDE server while it is on. */
export function WakeWordRow({ on, web }: { on: boolean; web: boolean }) {
  return (
    <Row
      title="Wake word"
      desc={
        web
          ? 'Say “Hey oIDE” to start listening, without pressing a key. While this is on, your microphone stays open and its audio is streamed to your oIDE server all the time. Only the tab you used last listens.'
          : 'Say “Hey oIDE” to start listening, without pressing a key. With voice on this computer only; it is heard there and nowhere else.'
      }
    >
      {({ titleId, descId }) => <Toggle aria-labelledby={titleId} aria-describedby={descId} checked={on} onChange={(v) => void saveOrchestrator({ wakeWord: v })} />}
    </Row>
  );
}
