import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Icon, cn } from '@oide/ui';
import { onResize } from '../../lib/roomAbove';
import { useKeyboardOpen } from '../../lib/viewport';
import { navigate, useRouter } from '../../stores/router';
import { RAIL_BOTTOM, RAIL_TOP, SCREENS, type RailItem, type RailItemId } from '../../screens/registry';
import { PanelTile, useScreenPanels } from '../../extensions/ExtensionRailItems';
import { OnceTip } from '../OnceTip';
import { WaitingBadge, useArtifactsWaiting } from './Rail';
import { PhoneSheet } from './PhoneSheet';
import { SETTINGS_TIP_DELAY_MS, SetupTab, useSettingsTipDue } from './SetupTab';
import { SpawnDockTab } from './SpawnDockTab';
import { StatusSheet, useStatusNeeds } from './StatusSheet';

/** The rest of the rail is in More, these first, in this order. */
const IN_MORE: ReadonlySet<RailItemId> = new Set(['vault', 'files']);
const BAR = RAIL_TOP.filter((i) => !IN_MORE.has(i.id));

/**
 * The rail and the status bar of a phone (wiki phone.md › The frame): a bar at the bottom with the four main screens and
 * More, which lists the others and Status (StatusSheet.tsx); a dot on More says something in Status needs the person. A
 * minimized Spawn draft and unfinished setup are chips above the bar. Bar and chips are gone while the on-screen keyboard is open. The height of
 * both goes to `--frame-bottom`, on which the toasts and the other lines stand (BottomLines.tsx).
 */
export function PhoneNav({ active }: { active: RailItemId }) {
  const route = useRouter((s) => s.route);
  const keyboard = useKeyboardOpen();
  const needs = useStatusNeeds();
  const tipDue = useSettingsTipDue();
  const [sheet, setSheet] = useState<'more' | 'status' | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const close = () => setSheet(null);

  // Whatever led to another screen (a tap here, the orchestrator, Back): the sheet was about the one before.
  useEffect(() => setSheet(null), [route]);

  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const stop = onResize([boxRef.current], () => root.setProperty('--frame-bottom', `${boxRef.current?.offsetHeight ?? 0}px`));
    return () => {
      stop();
      root.removeProperty('--frame-bottom');
    };
  }, []);

  const go = (item: RailItem) => () => {
    close();
    navigate(item.screen, {} as never);
  };
  const inMore = !BAR.some((i) => i.id === active);

  return (
    <div ref={boxRef} className="relative shrink-0 bg-chrome">
      {sheet === 'more' && <MoreSheet active={active} needs={needs} go={go} onClose={close} onStatus={() => setSheet('status')} />}
      {sheet === 'status' && <StatusSheet onClose={close} />}
      {!keyboard && (
        <>
          {/* Below each other, and side by side on a turned phone, which is low. */}
          <div className="px-2 pt-1.5 flex flex-col gap-1.5 turned:flex-row turned:*:flex-1 border-t border-line empty:hidden">
            <SetupTab />
            <SpawnDockTab />
          </div>
          {/* The browser keeps the page inside the safe area; where a page may use it (an inset above 0), the bar pads itself. */}
          <nav aria-label="Primary" className="flex items-stretch px-1 border-t border-line pb-[env(safe-area-inset-bottom,0px)]">
            {BAR.map((item) =>
              item.id === 'artifacts' ? (
                <ArtifactsTab key={item.id} item={item} active={item.id === active} go={go(item)} close={close} />
              ) : (
                <Tab key={item.id} label={item.label} icon={<Icon name={item.icon} />} active={item.id === active} onClick={go(item)} />
              ),
            )}
            <Tab
              ref={moreRef}
              label="More"
              name={needs.length ? 'More: something in Status needs you' : 'More'}
              icon={<Icon name="more" className="stroke-[3]" />}
              // The current screen is one of those in More: it is marked there as the page.
              active={inMore}
              current="true"
              expanded={sheet !== null}
              onClick={() => setSheet(sheet ? null : 'more')}
            >
              {needs.length > 0 && <span aria-hidden="true" data-testid="more-needs" className="absolute top-1.5 left-[calc(50%+9px)] size-2 rounded-full bg-warn" />}
            </Tab>
          </nav>
          <OnceTip id="settings.intro" anchorRef={moreRef} when={active !== 'settings' && tipDue} placement="top" delayMs={SETTINGS_TIP_DELAY_MS} title="Make oIDE yours">
            Tap More, then Settings, to configure your coding CLI and customize oIDE.
          </OnceTip>
        </>
      )}
    </div>
  );
}

function ArtifactsTab({ item, active, go, close }: { item: RailItem; active: boolean; go: () => void; close: () => void }) {
  const { waiting, label, open } = useArtifactsWaiting(item);
  const openWaiting =
    open &&
    (() => {
      close();
      open();
    });
  return (
    <Tab label={item.label} name={label} icon={<Icon name={item.icon} />} active={active} onClick={openWaiting ?? go}>
      <WaitingBadge count={waiting} className="top-1 left-[calc(50%+4px)]" />
    </Tab>
  );
}

function Tab({
  label,
  name = label,
  icon,
  active,
  current = 'page',
  expanded,
  onClick,
  children,
  ref,
}: {
  label: string;
  /** The accessible name, where it says more than the label. */
  name?: string;
  icon: ReactNode;
  active: boolean;
  current?: 'page' | 'true';
  /** Opens a sheet. */
  expanded?: boolean;
  onClick: () => void;
  children?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={name}
      aria-current={active ? current : undefined}
      {...(expanded !== undefined ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': expanded } : {})}
      onClick={onClick}
      className={cn(
        'relative flex-auto min-w-11 h-14 turned:h-11 px-1 flex flex-col items-center justify-center gap-1 turned:gap-0 border-0 bg-transparent text-[11px] whitespace-nowrap select-none',
        active ? 'text-accent' : 'text-ink-3 hover:text-ink',
      )}
    >
      {icon}
      <span>{label}</span>
      {children}
    </button>
  );
}

/** Every screen that is not on the bar, by name, then Status. */
function MoreSheet({ active, needs, go, onClose, onStatus }: { active: RailItemId; needs: string[]; go: (item: RailItem) => () => void; onClose: () => void; onStatus: () => void }) {
  const route = useRouter((s) => s.route);
  const panel = route.screen === 'extension' ? route.params : undefined;
  const panels = useScreenPanels();
  const more = [...[...IN_MORE].flatMap((id) => RAIL_TOP.filter((i) => i.id === id)), ...RAIL_BOTTOM];
  return (
    <PhoneSheet title="More" onClose={onClose}>
      <ul className="m-0 p-2 list-none flex flex-col">
        {more.map((item) => (
          <MoreRow key={item.id} icon={<Icon name={item.icon} />} label={SCREENS[item.screen].title} active={item.id === active} onClick={go(item)} />
        ))}
        {panels.map((p) => (
          <MoreRow
            key={`${p.extension}:${p.id}`}
            icon={<PanelTile title={p.title} />}
            label={p.title}
            detail={p.displayName}
            active={panel?.extension === p.extension && panel.panelId === p.id}
            onClick={() => {
              onClose();
              navigate('extension', { extension: p.extension, panelId: p.id });
            }}
          />
        ))}
        <li aria-hidden="true" className="h-px my-1 mx-3 bg-line" />
        <MoreRow
          icon={<Icon name="info" />}
          label="Status"
          detail={needs.length ? needs.join(' · ') : 'Agent CLIs, plan usage, Autopilot, notifications'}
          warn={needs.length > 0}
          active={false}
          onClick={onStatus}
        />
      </ul>
    </PhoneSheet>
  );
}

function MoreRow({ icon, label, detail, warn = false, active, onClick }: { icon: ReactNode; label: string; detail?: string; warn?: boolean; active: boolean; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
        className={cn('w-full min-h-12 px-3 py-1.5 flex items-center gap-3 rounded-md border-0 text-left text-[14px]', active ? 'bg-selected text-accent' : 'bg-transparent text-ink hover:bg-raised')}
      >
        {icon}
        <span className="flex-1 min-w-0 flex flex-col gap-0.5">
          <span className="break-words">{label}</span>
          {detail && <span className={cn('text-[12px] break-words', warn ? 'text-warn' : 'text-ink-3')}>{detail}</span>}
        </span>
        {warn && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warn" />}
      </button>
    </li>
  );
}
