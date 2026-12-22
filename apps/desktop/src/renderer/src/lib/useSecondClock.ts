import { useEffect, useState } from 'react';

/** The time in whole seconds, ticking once a second while `enabled` (a running command's elapsed time). */
export function useSecondClock(enabled: boolean): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000) * 1000);
  useEffect(() => {
    if (!enabled) return;
    setNow(Math.floor(Date.now() / 1000) * 1000);
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000) * 1000), 1000);
    return () => clearInterval(t);
  }, [enabled]);
  return now;
}
