import { useCallback, useMemo, useRef } from 'react';
import { Icon, Kbd, Logo, SegmentedControl, cn } from '@oide/ui';
import type { Scope } from '@oide/protocol';
import { useProjects } from '../../stores/projects';
import { usePrivacyQuestion } from '../../stores/privacyQuestion';
import { useScope } from '../../stores/scope';
import { toast, useUi } from '../../stores/ui';
import { useShortcutLabel } from '../../lib/useKeymap';
import type { ScreenDef } from '../../screens/registry';
import { UpdateButton } from './UpdateButton';
import { OrchestratorButton } from './OrchestratorButton';
import { MicButton } from '../orchestrator/MicButton';
import { usePhone, useTouch } from '../../lib/phone';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { OnceTip } from '../OnceTip';

const SITE_URL = 'https://getoide.com';
/** After the first-launch Settings tip (Rail.tsx), so that one comes first. */
const COMMAND_TIP_DELAY_MS = 3000;

/** 44px title bar: logo (opens getoide.com in the system browser), the Update button when an update is ready, title/breadcrumb slot and/or command-bar trigger, scope switcher, actions slot, then the orchestrator's animated circle (OrchestratorButton.tsx, ADR 0059), with the microphone button left of it on touch devices. No agent counters: the Wall already shows them. On a phone the command bar is an icon and the scope a select, and the title gives way last, so every control stays in view. */
export function Header({ def }: { def: ScreenDef }) {
  const setSlot = useUi((s) => s.setHeaderSlot);
  const touch = useTouch();
  const titleRef = useCallback((el: HTMLDivElement | null) => setSlot('title', el), [setSlot]);
  const actionsRef = useCallback((el: HTMLDivElement | null) => setSlot('actions', el), [setSlot]);

  return (
    <header className="h-header shrink-0 flex items-center gap-4 px-4 phone:gap-1 phone:px-2 border-b border-line bg-chrome">
      <BrandButton />

      <UpdateButton />

      <div ref={titleRef} className="flex items-center gap-2 min-w-0 phone:px-1 phone:overflow-hidden empty:hidden">
        {def.header === 'title' && !def.customTitle && <span className="text-ink text-[12.5px] whitespace-nowrap phone:truncate">{def.title}</span>}
      </div>

      {def.header === 'command' ? (
        <CommandTrigger />
      ) : (
        <>
          {def.commandTrigger ? <CommandTrigger label={def.commandTrigger} /> : <div className="flex-1" />}
          {def.scopeSwitcher && <ScopeSwitcher />}
        </>
      )}

      <div ref={actionsRef} className="flex items-center gap-2 phone:self-start phone:h-11 phone:min-w-0 phone:overflow-x-auto phone:[scrollbar-width:none] empty:hidden" />

      {/* Part of the header itself (not a screen's slot), so the orchestrator is reachable on every screen. */}
      {touch && <MicButton className="self-start" />}
      <OrchestratorButton />
    </header>
  );
}

/** The logo with the name, which opens getoide.com. Shared with setup's own top bar (SetupHeader.tsx). */
export function BrandButton() {
  return (
    <button
      type="button"
      onClick={() => void oide.invoke('shell.openExternal', { url: SITE_URL }).catch((err: unknown) => toast(`Could not open getoide.com: ${ipcErrorMessage(err)}`, 'error'))}
      title="Open getoide.com in your browser"
      aria-label="oIDE, open getoide.com in your browser"
      className="flex items-center gap-2 shrink-0 whitespace-nowrap rounded-md -mx-1 px-1 touch:relative touch:after:absolute touch:after:-inset-2.5 hover:bg-card"
    >
      <Logo size={26} />
      <span className="font-bold tracking-[-0.01em] text-[14px] text-ink leading-none phone:hidden">oIDE</span>
    </button>
  );
}

/** Opens the command bar (quick open, commands, sessions). `label` is the placeholder text shown in the trigger. */
function CommandTrigger({ label = 'Spawn an agent, jump to a session, or run a command' }: { label?: string }) {
  const open = useUi((s) => s.openCommandBar);
  const shortcut = useShortcutLabel('commandBar.open');
  const phone = usePhone();
  // As the first tip does, which comes before this one.
  const questionOver = usePrivacyQuestion((s) => s.over);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => open()}
        aria-haspopup="dialog"
        aria-keyshortcuts={shortcut.replace(' ', '+')}
        aria-label={phone ? label : undefined}
        className={
          phone
            ? 'ml-auto self-start shrink-0 size-11 flex items-center justify-center rounded-md border-0 bg-transparent text-ink-2 hover:bg-raised'
            : 'flex-[1_1_320px] min-w-0 max-w-[560px] mx-auto h-[30px] flex items-center gap-2 px-3 bg-card border border-line-2 rounded-md text-ink-3 text-[13px] text-left hover:border-line-3'
        }
      >
        <Icon name="search" />
        {!phone && (
          <>
            <span className="flex-1 truncate">{label}</span>
            <Kbd className="text-[11px]! px-1.5! py-0.5! touch:hidden">{shortcut}</Kbd>
          </>
        )}
      </button>
      <OnceTip id="commandbar.intro" when={questionOver} byTouch="Spawn an agent, jump to any session or run any oIDE command from here." anchorRef={ref} placement="bottom" delayMs={COMMAND_TIP_DELAY_MS} title="One box for everything">
        Spawn an agent, jump to any session or run any oIDE command from here.{phone ? '' : ` Press ${shortcut} from anywhere.`}
      </OnceTip>
    </>
  );
}

/** Shared project scope (scopes the Wall, Files and Source control together). */
export function ScopeSwitcher() {
  const projects = useProjects((s) => s.list);
  const scope = useScope((s) => s.scope);
  const setScope = useScope((s) => s.setScope);
  const options = useMemo(
    () => [{ value: 'all' as Scope, label: 'All projects' }, ...projects.map((p) => ({ value: p.id as Scope, label: p.name }))],
    [projects],
  );
  const phone = usePhone();
  if (phone) return <ScopeSelect options={options} value={scope} onChange={(s) => void setScope(s)} />;
  return <SegmentedControl label="Project scope" options={options} value={scope} onChange={(s) => void setScope(s)} className="touch:py-0 touch:border-y-0" />;
}

const SCOPE_TEXT = 'text-[13px] touch:text-[16px]';

/** The scope on a phone: as wide as the chosen project's name (a select alone is as wide as its longest option), and the first to give way. */
function ScopeSelect({ options, value, onChange }: { options: ReadonlyArray<{ value: Scope; label: string }>; value: Scope; onChange: (scope: Scope) => void }) {
  return (
    <span className="relative self-start h-11 min-w-[72px] max-w-[45vw] shrink-[1000] flex items-center">
      <span aria-hidden="true" className="absolute inset-x-0 inset-y-1.5 rounded-md border border-line-3 bg-card" />
      <span aria-hidden="true" className={cn('invisible min-w-0 truncate pl-2 pr-6', SCOPE_TEXT)}>
        {options.find((o) => o.value === value)?.label}
      </span>
      <select
        aria-label="Project scope"
        value={value}
        onChange={(e) => onChange(e.target.value as Scope)}
        className={cn('absolute inset-0 w-full h-full appearance-none pl-2 pr-6 rounded-md border-0 bg-transparent text-ink text-ellipsis [&>option]:bg-card', SCOPE_TEXT)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevron-down" size={14} className="absolute right-1.5 text-ink-3 pointer-events-none" />
    </span>
  );
}
