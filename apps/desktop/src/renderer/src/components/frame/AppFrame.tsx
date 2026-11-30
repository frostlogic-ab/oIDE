import { Suspense, useEffect } from 'react';
import { Spinner } from '@oide/ui';
import { SCREENS } from '../../screens/registry';
import { ScreenErrorBoundary } from '../ErrorBoundary';
import { useRouter } from '../../stores/router';
import { useSpawnDock } from '../../stores/spawnDock';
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
    <ScreenErrorBoundary screen="spawn">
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
