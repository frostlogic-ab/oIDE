import { useEffect, useState } from 'react';
import { invokeOr, oide } from '../../lib/bridge';
import { onWebResumed } from '../../lib/web/bridge';

export interface ModelKeyPlaces {
  /** Where the next key goes. */
  place: 'keychain' | 'vault';
  /** The models whose key is in the Vault, also while it is locked. */
  inVault: ReadonlySet<string>;
}

const NOWHERE: ModelKeyPlaces = { place: 'keychain', inVault: new Set() };

/** Where the keys of custom models are (wiki vault.md › System entries), asked for again when that may have changed. */
export function useModelKeys(): ModelKeyPlaces {
  const [places, setPlaces] = useState(NOWHERE);
  useEffect(() => {
    let asked = 0;
    const load = () => {
      const mine = ++asked;
      void invokeOr('settings.modelKeys', undefined, null).then((r) => {
        if (r && mine === asked) setPlaces({ place: r.place, inVault: new Set(r.inVault) });
      }, () => undefined);
    };
    load();
    const offs = [oide.on('vault.systemChanged', load), oide.on('vault.changed', load), oide.on('settings.changed', load), onWebResumed(load)];
    return () => {
      asked = -1;
      offs.forEach((off) => off());
    };
  }, []);
  return places;
}
