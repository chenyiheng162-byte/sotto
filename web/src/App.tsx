import { useCallback, useEffect, useState } from 'react';
import { isAddress, type Address } from 'viem';

import { Flap } from './components/Flap.tsx';
import { Home } from './components/Home.tsx';
import { How } from './components/How.tsx';
import { Launch } from './components/Launch.tsx';
import { Replay } from './components/Replay.tsx';
import { SalePage } from './components/SalePage.tsx';
import { WalletButton } from './components/WalletButton.tsx';
import { isLocal } from './lib/chain.ts';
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
  const [page, param] = useRoute();
  const [wallet, setWallet] = useState<Connected>();
  const [asking, setAsking] = useState(false);

  // A different account or chain must never see values decrypted for the previous one.
  useEffect(() => {
    const provider = wallet?.provider;
    if (!provider) return;
    const reset = () => setWallet(undefined);
    provider.on('accountsChanged', reset);
    provider.on('chainChanged', reset);
    return () => {
      provider.removeListener('accountsChanged', reset);
      provider.removeListener('chainChanged', reset);
    };
  }, [wallet]);

  const connect = useCallback(() => setAsking(true), []);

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
        <WalletButton wallet={wallet} open={asking} setOpen={setAsking} onChange={setWallet} />
      </header>
      <main>
        {page === 'sale' && param && isAddress(param) ? (
          <SalePage key={param} address={param as Address} wallet={wallet} connect={connect} />
        ) : page === 'launch' ? (
          <Launch wallet={wallet} connect={connect} />
        ) : page === 'flap' ? (
          <Flap key={param ?? ''} address={param && isAddress(param) ? (param as Address) : undefined} wallet={wallet} connect={connect} />
        ) : page === 'replay' ? (
          <Replay />
        ) : page === 'how' ? (
          <How />
        ) : (
          <Home />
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
