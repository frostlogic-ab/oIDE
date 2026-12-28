/**
 * "The orchestrator is on. Turn it off in Settings." (wiki orchestrator.md › The top bar button): above the panel's text
 * box, once after a typed message turned its switch on (main's `turned-on` event). The next message, closing the line or
 * the panel, and turning the switch off take it away.
 */
import { Icon, IconButton } from '@oide/ui';
import { useOrchestrator } from '../../stores/orchestrator';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';

export function TurnedOnLine({ popover }: { popover: boolean }) {
  const turnedOn = useOrchestrator((s) => s.turnedOn);
  const enabled = useSettings((s) => s.settings?.orchestrator.enabled ?? false);
  if (!turnedOn || !enabled) return null;
  const dismiss = () => useOrchestrator.getState().dismissTurnedOn();
  return (
    <div role="status" aria-label="Orchestrator turned on" className="flex items-center gap-2.5 rounded-lg border border-line-2 bg-card px-3 py-2 text-[12.5px] leading-[1.45]">
      <Icon name="check" size={14} className="shrink-0 text-ok" />
      <span className="min-w-0 flex-1">
        The orchestrator is on. Turn it off in{' '}
        <span className="whitespace-nowrap">
          <button
            type="button"
            onClick={() => {
              dismiss();
              // The popover would cover the settings it opens; a pinned panel stays.
              if (popover) useOrchestrator.getState().closePanel();
              navigate('settings', { section: 'orchestrator' });
            }}
            className="text-link hover:underline touch:relative touch:after:absolute touch:after:-inset-3.5"
          >
            Settings
          </button>
          .
        </span>
      </span>
      <IconButton icon="close" size={28} aria-label="Close" title="Close" onClick={dismiss} />
    </div>
  );
}
