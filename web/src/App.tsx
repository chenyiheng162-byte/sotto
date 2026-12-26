import { useCallback, useEffect, useState } from 'react';
import type { Address } from 'viem';

import { Flap } from './components/Flap.tsx';
import { Home } from './components/Home.tsx';
import { How } from './components/How.tsx';
import { Launch } from './components/Launch.tsx';
import { Replay } from './components/Replay.tsx';
import { SalePage } from './components/SalePage.tsx';
import { WalletButton } from './components/WalletButton.tsx';
import { onWalletEvent } from './lib/browserwallet.ts';
import { chain, isLocal } from './lib/chain.ts';
import { routeOf } from './lib/page.ts';
import type { Connected } from './lib/wallet.ts';

function useRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return hash.replace(/^#\/?/, '').split('/');
}

export function App() {
  const parts = useRoute();
  const [page, param] = parts;
  const route = routeOf(parts);
  const [wallet, setWallet] = useState<Connected>();
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState('');

  // A different account or chain must never see values decrypted for the previous one.
  useEffect(() => {
    const provider = wallet?.provider;
    if (!provider) return;
    const watch = (event: 'accountsChanged' | 'chainChanged') => (payload: unknown) => {
      const why = onWalletEvent(event, payload, chain.id, wallet?.address);
      if (!why) return; // some wallets repeat the chain they are already on
      setNotice(why);
      setWallet(undefined);
    };
    const accounts = watch('accountsChanged');
    const chains = watch('chainChanged');
    provider.on('accountsChanged', accounts);
    provider.on('chainChanged', chains);
    return () => {
      provider.removeListener('accountsChanged', accounts);
      provider.removeListener('chainChanged', chains);
    };
  }, [wallet]);

  const connect = useCallback(() => { setNotice(''); setAsking(true); }, []);

  return (
    <>
      <header className="top">
        <a className="mark" href="#/">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <path d="M4 8h24M4 16h16M4 24h8" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
            <circle cx="24" cy="22" r="5" fill="var(--seal)" />
          </svg>
          Sotto
        </a>
        <nav aria-label="Main">
          <a href="#/" aria-current={!page ? 'page' : undefined}>Sales</a>
          <a href="#/launch" aria-current={page === 'launch' ? 'page' : undefined}>Launch a token</a>
          <a href="#/flap" aria-current={page === 'flap' ? 'page' : undefined}>Flap launch</a>
          <a href="#/how" aria-current={page === 'how' ? 'page' : undefined}>How it works</a>
        </nav>
        <WalletButton wallet={wallet} open={asking} setOpen={setAsking} onChange={(w) => { setNotice(''); setWallet(w); }} />
      </header>
      {notice && <p className="error notice" role="status">{notice}</p>}
      <main>
        {route === 'sale' ? (
          <SalePage key={param} address={param as Address} wallet={wallet} connect={connect} />
        ) : route === 'launch' ? (
          <Launch wallet={wallet} connect={connect} />
        ) : route === 'flap' || route === 'flap-launch' ? (
          <Flap key={param ?? ''} address={route === 'flap-launch' ? (param as Address) : undefined} wallet={wallet} connect={connect} />
        ) : route === 'replay' ? (
          <Replay />
        ) : route === 'how' ? (
          <How />
        ) : route === 'home' ? (
          <Home />
        ) : (
          <section className="prose">
            <h1>This page does not exist</h1>
            <p>The link may have been copied wrongly. Nothing was loaded from the chain for it.</p>
            <p><a href="#/">All sales</a> · <a href="#/flap">Flap launches</a></p>
          </section>
        )}
      </main>
      <footer>
        <span>{isLocal ? 'Local test chain. Nothing here is really encrypted.' : 'BNB Smart Chain testnet. Test tokens only, no real value.'}</span>
        <span>
          Unaudited hackathon software. Encryption by the Zama Protocol.{' '}
          <a href="https://github.com/chenyiheng162-byte/sotto" target="_blank" rel="noreferrer">Source code</a>
        </span>
      </footer>
    </>
  );
}
