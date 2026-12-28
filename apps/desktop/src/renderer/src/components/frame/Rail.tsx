import { useRef, type ReactNode, type Ref } from 'react';
import { Icon, cn } from '@oide/ui';
import { artifactAgentWaits, useAgents, useArtifactAgentsWaiting } from '../../stores/agents';
import { navigate, useRouter } from '../../stores/router';
import { useVaultShown } from '../../stores/vault';
import { openArtifactAgent } from '../../screens/Artifacts/openArtifactAgent';
import { RAIL_BOTTOM, RAIL_TOP, type RailItem, type RailItemId } from '../../screens/registry';
import { ExtensionRailItems } from '../../extensions/ExtensionRailItems';
import { OnceTip } from '../OnceTip';

/** The first-launch tip waits this long, so the window settles (and a first-run dialog can open first). */
export const SETTINGS_TIP_DELAY_MS = 1500;

/** The rail's top group as it shows now: without the Vault while that is off. */
export function useRailTop(): RailItem[] {
  const vault = useVaultShown();
  return vault ? RAIL_TOP : RAIL_TOP.filter((i) => i.id !== 'vault');
}

/** 56px activity rail (a phone has PhoneNav.tsx). 40px items, radius 10; selected = `selected` bg, accent icon, aria-current. */
export function Rail({ active }: { active: RailItemId }) {
  const route = useRouter((s) => s.route);
  const current = route.screen === 'extension' ? route.params : undefined;
  const settingsRef = useRef<HTMLButtonElement>(null);
  const top = useRailTop();
  return (
    <nav
      aria-label="Primary"
      className="w-rail shrink-0 flex flex-col items-center gap-1.5 py-3 bg-chrome border-r border-line"
    >
      {top.map((item) =>
        item.id === 'artifacts' ? <ArtifactsRailButton key={item.id} item={item} active={item.id === active} /> : <RailButton key={item.id} item={item} active={item.id === active} />,
      )}
      {/* Full-screen extension panels (contributes.panels, location "screen"). */}
      <ExtensionRailItems current={current} />
      <div className="flex-1" />
      {RAIL_BOTTOM.map((item) => (
        <RailButton
          key={item.id}
          item={item}
          active={item.id === active}
          ref={item.id === 'settings' ? settingsRef : undefined}
        />
      ))}
      {/* First launch: point at Settings once (not while the user is already there). */}
      <OnceTip
        id="settings.intro"
        anchorRef={settingsRef}
        when={active !== 'settings'}
        placement="right"
        delayMs={SETTINGS_TIP_DELAY_MS}
        title="Make oIDE yours"
      >
        Go to Settings to configure your coding CLI and customize oIDE.
      </OnceTip>
    </nav>
  );
}

/** How many artifact agents wait, the item's name with that in it, and what a press does then; `open` is undefined while none waits. */
export function useArtifactsWaiting(item: RailItem): { waiting: number; label: string; open: (() => void) | undefined } {
  const waiting = useArtifactAgentsWaiting();
  const first = useAgents((s) => {
    for (const id of s.order) {
      const a = s.byId[id];
      if (a && artifactAgentWaits(a)) return a;
    }
    return undefined;
  });
  return {
    waiting,
    label: waiting ? `${item.label}: ${waiting === 1 ? 'an artifact agent needs you' : `${waiting} artifact agents need you`}` : item.label,
    open: first?.artifactId ? () => openArtifactAgent(first.artifactId!, first.id) : undefined,
  };
}

export function WaitingBadge({ count, className }: { count: number; className: string }) {
  if (!count) return null;
  return (
    <span aria-hidden="true" data-testid="rail-artifacts-needs" className={cn('absolute min-w-4 h-4 px-1 box-border rounded-full bg-warn text-ground text-[10px] leading-4 font-semibold text-center', className)}>
      {count}
    </span>
  );
}

/**
 * Artifacts, marked while an artifact agent waits for a permission or an answer: artifact agents are
 * not on the Wall (ADR 0017, amendment 2026-12-07), so this is where the person sees one blocks. Then a
 * click opens the (oldest) waiting agent's artifact with that conversation and its prompt in the Agent panel.
 */
function ArtifactsRailButton({ item, active }: { item: RailItem; active: boolean }) {
  const { waiting, label, open } = useArtifactsWaiting(item);
  return (
    <RailButton item={item} active={active} label={label} onClick={open}>
      <WaitingBadge count={waiting} className="top-0.5 right-0.5" />
    </RailButton>
  );
}

function RailButton({
  item,
  active,
  ref,
  label = item.label,
  onClick,
  children,
}: {
  item: RailItem;
  active: boolean;
  ref?: Ref<HTMLButtonElement>;
  label?: string;
  onClick?: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      aria-current={active ? 'page' : undefined}
      onClick={onClick ?? (() => navigate(item.screen, {} as never))}
      className={cn(
        'relative w-10 h-10 rounded-lg border-0 flex items-center justify-center',
        active ? 'bg-selected text-accent' : 'bg-transparent text-ink-3 hover:text-ink hover:bg-raised',
      )}
    >
      <Icon name={item.icon} />
      {children}
    </button>
  );
}
