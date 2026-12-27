import { useCallback, useMemo, useRef } from 'react';
import { Icon, Kbd, Logo, SegmentedControl } from '@oide/ui';
import type { Scope } from '@oide/protocol';
import { useProjects } from '../../stores/projects';
import { useScope } from '../../stores/scope';
import { toast, useUi } from '../../stores/ui';
import { useShortcutLabel } from '../../lib/useKeymap';
import type { ScreenDef } from '../../screens/registry';
import { UpdateButton } from './UpdateButton';
import { OrchestratorButton } from './OrchestratorButton';
import { MicButton } from '../orchestrator/MicButton';
import { useTouchDevice } from '../../lib/touch';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { OnceTip } from '../OnceTip';

const SITE_URL = 'https://getoide.com';
/** After the first-launch Settings tip (Rail.tsx), so that one comes first. */
const COMMAND_TIP_DELAY_MS = 3000;

/** 44px title bar: logo (opens getoide.com in the system browser), the Update button when an update is ready, title/breadcrumb slot and/or command-bar trigger, scope switcher, actions slot, then the orchestrator's animated circle (OrchestratorButton.tsx, ADR 0059), with the microphone button left of it on touch devices. No agent counters: the Wall already shows them. */
export function Header({ def }: { def: ScreenDef }) {
  const setSlot = useUi((s) => s.setHeaderSlot);
  const touch = useTouchDevice();
  const titleRef = useCallback((el: HTMLDivElement | null) => setSlot('title', el), [setSlot]);
  const actionsRef = useCallback((el: HTMLDivElement | null) => setSlot('actions', el), [setSlot]);

  return (
    <header className="h-header shrink-0 flex items-center gap-4 px-4 max-[700px]:gap-2 max-[700px]:px-2 border-b border-line bg-chrome">
      <button
        type="button"
        onClick={() => void oide.invoke('shell.openExternal', { url: SITE_URL }).catch((err: unknown) => toast(`Could not open getoide.com: ${ipcErrorMessage(err)}`, 'error'))}
        title="Open getoide.com in your browser"
        aria-label="oIDE, open getoide.com in your browser"
        className="flex items-center gap-2 shrink-0 whitespace-nowrap rounded-md -mx-1 px-1 hover:bg-card"
      >
        <Logo size={26} />
        <span className="font-bold tracking-[-0.01em] text-[14px] text-ink leading-none">oIDE</span>
      </button>

      <UpdateButton />

      <div ref={titleRef} className="flex items-center gap-2 min-w-0 max-[700px]:overflow-hidden empty:hidden">
        {def.header === 'title' && !def.customTitle && <span className="text-ink text-[12.5px] whitespace-nowrap">{def.title}</span>}
      </div>

      {def.header === 'command' ? (
        <CommandTrigger />
      ) : (
        <>
          {def.commandTrigger ? <CommandTrigger label={def.commandTrigger} /> : <div className="flex-1" />}
          {def.scopeSwitcher && <ScopeSwitcher />}
        </>
      )}

      <div ref={actionsRef} className="flex items-center gap-2 max-[700px]:min-w-0 max-[700px]:overflow-x-auto max-[700px]:[scrollbar-width:none] empty:hidden" />

      {/* Part of the header itself (not a screen's slot), so the orchestrator is reachable on every screen. */}
      {touch && <MicButton className="self-start" />}
      <OrchestratorButton />
    </header>
  );
}

/** Opens the command bar (quick open, commands, sessions). `label` is the placeholder text shown in the trigger. */
function CommandTrigger({ label = 'Spawn an agent, jump to a session, or run a command' }: { label?: string }) {
  const open = useUi((s) => s.openCommandBar);
  const shortcut = useShortcutLabel('commandBar.open');
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={() => open()}
        aria-haspopup="dialog"
        aria-keyshortcuts={shortcut.replace(' ', '+')}
        className="flex-[1_1000_320px] min-w-0 max-[700px]:min-w-[38px] max-w-[560px] overflow-hidden mx-auto h-[30px] flex items-center gap-2 px-3 bg-card border border-line-2 rounded-md text-ink-3 text-[13px] text-left hover:border-line-3"
      >
        <Icon name="search" />
        <span className="flex-1 truncate">{label}</span>
        <Kbd className="text-[11px]! px-1.5! py-0.5! pointer-coarse:hidden">{shortcut}</Kbd>
      </button>
      <OnceTip id="commandbar.intro" anchorRef={ref} placement="bottom" delayMs={COMMAND_TIP_DELAY_MS} title="One box for everything">
        Spawn an agent, jump to any session or run any oIDE command from here. Press {shortcut} from anywhere.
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
  // Where it does not fit it scrolls in its own box, so the buttons after it in the header stay in view.
  return <SegmentedControl label="Project scope" options={options} value={scope} onChange={(s) => void setScope(s)} className="min-w-0 overflow-x-auto [scrollbar-width:none] [&>button]:shrink-0" />;
}
