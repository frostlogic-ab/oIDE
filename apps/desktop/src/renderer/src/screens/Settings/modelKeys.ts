import { useEffect, useState } from 'react';
import { invokeOr, oide } from '../../lib/bridge';
import { onWebResumed } from '../../lib/web/bridge';

export interface KeyPlaces {
  /** Where the next key goes. */
  place: 'keychain' | 'vault';
  /** The models or servers whose key or token is in the Vault, also while it is locked. */
  inVault: ReadonlySet<string>;
}

const NOWHERE: KeyPlaces = { place: 'keychain', inVault: new Set() };

/** Where the keys of custom models are (wiki vault.md › System entries). */
export const useModelKeys = (): KeyPlaces => useKeyPlaces('settings.modelKeys');
/** Where the tokens and secret variables of MCP servers are. */
export const useMcpTokens = (): KeyPlaces => useKeyPlaces('custom.tokens');

/** Asked for again when it may have changed. */
function useKeyPlaces(command: 'settings.modelKeys' | 'custom.tokens'): KeyPlaces {
  const [places, setPlaces] = useState(NOWHERE);
  useEffect(() => {
    let asked = 0;
    const load = () => {
      const mine = ++asked;
      void invokeOr(command, undefined, null).then((r) => {
        if (r && mine === asked) setPlaces({ place: r.place, inVault: new Set(r.inVault) });
      }, () => undefined);
    };
    load();
    const offs = [oide.on('vault.systemChanged', load), oide.on('vault.changed', load), oide.on('settings.changed', load), onWebResumed(load)];
    return () => {
      asked = -1;
      offs.forEach((off) => off());
    };
  }, [command]);
  return places;
}
