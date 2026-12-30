import { useEffect, useState } from 'react';
import { selectCertHashList, useTransportStore } from '../../state/transportStore';
import { relayReachable } from '../servers/probe';

// Whether the relay answers, asked once each time `ask` turns true. Null
// until it is known.
export function useServerUp(ask: boolean): boolean | null {
  const [up, setUp] = useState<boolean | null>(null);
  useEffect(() => {
    if (!ask) return;
    let active = true;
    const store = useTransportStore.getState();
    void relayReachable(store.serverUrl, selectCertHashList(store)).then((r) => {
      if (active) setUp(r);
    });
    return () => {
      active = false;
      setUp(null);
    };
  }, [ask]);
  return ask ? up : null;
}
