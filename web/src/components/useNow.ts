import { useEffect, useState } from 'react';

import { isLocal, publicClient } from '../lib/chain.ts';

/** Chain time in seconds, ticking locally between polls. */
export function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    let offset = 0;
    const sync = async () => {
      const { timestamp } = await publicClient.getBlock().catch(() => ({ timestamp: undefined }));
      // The local chain only advances when it mines, so never let it drag the clock backwards.
      if (timestamp !== undefined) {
        const lead = Number(timestamp) - Math.floor(Date.now() / 1000);
        offset = isLocal ? Math.max(0, lead) : lead;
      }
    };
    void sync();
    const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000) + offset), 1000);
    const poll = setInterval(sync, 15_000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, []);
  return now;
}
