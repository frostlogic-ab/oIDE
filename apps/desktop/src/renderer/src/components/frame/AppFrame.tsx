import { Suspense, useEffect } from 'react';
import { Spinner } from '@oide/ui';
import { SCREENS } from '../../screens/registry';
import { ScreenErrorBoundary } from '../ErrorBoundary';
import { useRouter } from '../../stores/router';
import { setDockedSpawn, useSpawnDock } from '../../stores/spawnDock';
import { toast } from '../../stores/ui';
import { CommandBar } from './CommandBar';
import { Header } from './Header';
import { Rail } from './Rail';
import { StatusBar } from './StatusBar';
import { Toasts } from './Toasts';
import { SignInDialog } from '../terminal/SignInDialog';

/**
 * The app frame from the canvas: 44px header, 56px rail, screen, 26px status bar. Screens fill
 * the area between rail and the right edge (they own their sidebars and inspectors).
 */
export function AppFrame() {
  const route = useRouter((s) => s.route);
  const def = SCREENS[route.screen];
  // Overlay screens (Spawn) draw over the Wall; SpawnHost renders the dialog itself.
  const Base = def.overlay ? SCREENS.wall.component : def.component;

  useEffect(() => {
    document.title = route.screen === 'wall' ? 'oIDE' : `${def.title} · oIDE`;
  }, [route.screen, def.title]);

  return (
    // `relative` so the frame clips any absolutely positioned descendant that escapes its screen
    // (e.g. a `sr-only` element with no positioned ancestor): the window itself never scrolls.
    <div className="relative h-full flex flex-col bg-ground text-ink overflow-hidden">
      <Header def={def} />
      <div className="flex-1 min-h-0 flex">
        <Rail active={def.rail} />
        <div className="flex-1 min-w-0 min-h-0 flex" data-screen={route.screen}>
          <ScreenErrorBoundary screen={route.screen}>
            <Suspense fallback={<ScreenLoading />}>
              <Base />
            </Suspense>
          </ScreenErrorBoundary>
        </div>
      </div>
      <SpawnHost />
      <StatusBar />
      <CommandBar />
      <SignInDialog />
      <Toasts />
    </div>
  );
}

/**
 * The Spawn dialog, outside the screen subtree so it stays mounted (hidden) while minimized to the
 * status bar dock (stores/spawnDock.ts) and the user is on another screen: the draft survives.
 */
function SpawnHost() {
  const onSpawn = useRouter((s) => s.route.screen === 'spawn');
  const docked = useSpawnDock((s) => s.docked !== null);
  if (!onSpawn && !docked) return null;
  const Spawn = SCREENS.spawn.component;
  return (
    <ScreenErrorBoundary
      screen="spawn"
      // Over the screen area (between header, rail and status bar), as a screen's own error panel is.
      fallbackClassName="fixed top-11 left-14 right-0 bottom-[26px] z-40 flex items-center justify-center p-6 bg-ground"
      onError={() => {
        // A crashed draft cannot be restored or discarded: drop the dock tab so it does not linger.
        if (!useSpawnDock.getState().docked) return;
        setDockedSpawn(null);
        if (useRouter.getState().route.screen !== 'spawn') toast('The minimized Spawn draft ran into a problem and was closed.', 'error');
      }}
    >
      <Suspense fallback={null}>
        <Spawn />
      </Suspense>
    </ScreenErrorBoundary>
  );
}

function ScreenLoading() {
  return (
    <div className="flex-1 flex items-center justify-center">
      <Spinner />
    </div>
  );
}
