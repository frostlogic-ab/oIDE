import { useState } from 'react';
import { Kbd, cn } from '@oide/ui';
import { comboLabel, keymap } from '../../lib/keymap';
import { useTouch } from '../../lib/phone';
import { useShortcutStatus } from '../../lib/voice/shortcutStatus';
import { ComboRecorder } from './ComboRecorder';
import { saveOrchestrator } from './orchestratorPatch';
import { Row, outlineBtn } from './ui';

/** The push to talk shortcut (`orchestrator.pushToTalk`). `web`: a browser page hears keys only while it has the focus, so nothing is said about other apps. */
export function PushToTalkRow({ value, web }: { value: string; web: boolean }) {
  const mac = keymap.mac;
  const touch = useTouch();
  const [recording, setRecording] = useState<{ combo?: string } | null>(null);
  const status = useShortcutStatus((s) => s.status);
  // A result for the shortcut before this one says nothing about it.
  const state = status?.combo === value ? status.state : undefined;
  const onlyInside = state === 'taken' || state === 'unusable';
  return (
    <Row
      title="Push to talk"
      desc={
        <>
          In oIDE, hold it to talk and let go to send, or tap it to start and again to stop.{!onlyInside && !web && ' From another app, each press starts or stops listening.'}
          {touch && ' Without a keyboard, tap the microphone button at the top right: once to talk, again to send.'}
          <span role="status" className={cn('block text-warn', onlyInside && 'mt-1')}>
            {state === 'taken' &&
              `${comboLabel(value, mac)} is used by another app, so push to talk works only inside oIDE. Choose another shortcut, or free it in that app: oIDE tries again each time you leave oIDE.`}
            {state === 'unusable' &&
              `${comboLabel(value, mac)} can’t be used from other apps, so push to talk works only inside oIDE. To talk from other apps, choose ${mac ? '⌘, Ctrl or ⌥' : 'Ctrl or Alt'} with a letter, a digit, Space or a function key.`}
          </span>
        </>
      }
    >
      {({ titleId }) =>
        recording ? (
          <ComboRecorder
            title="Push to talk"
            titleId={titleId}
            combo={recording.combo}
            mac={mac}
            onCombo={(combo) => setRecording({ combo })}
            onSave={(combo) => {
              setRecording(null);
              void saveOrchestrator({ pushToTalk: combo });
            }}
            onCancel={() => setRecording(null)}
            testId="record-push-to-talk"
          />
        ) : (
          <span className="flex items-center gap-1.5">
            <Kbd className="text-[12px] px-2 py-0.5">{comboLabel(value, mac)}</Kbd>
            <button type="button" className={outlineBtn} aria-label="Change shortcut for Push to talk" onClick={() => setRecording({})}>
              Change
            </button>
          </span>
        )
      }
    </Row>
  );
}
