import { useEffect, useRef, useState } from 'react';

import { errorText, short } from '../lib/format.ts';
import {
  connectInjected, connectTestWallet, discoverWallets, hasTestWallet, type Connected, type Found,
} from '../lib/wallet.ts';

type Props = {
  wallet?: Connected;
  open: boolean;
  setOpen: (v: boolean) => void;
  onChange: (w?: Connected) => void;
};

export function WalletButton({ wallet, open, setOpen, onChange }: Props) {
  const [found, setFound] = useState<Found[]>([]);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(
    () => discoverWallets((w) => setFound((all) => (all.some((x) => x.id === w.id) ? all : [...all, w]))),
    [],
  );
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);

  const connect = async (action: () => Promise<Connected>) => {
    setError('');
    try {
      onChange(await action());
      setOpen(false);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="wallet">
      {wallet ? (
        <>
          <button
            className="quiet mono"
            title={wallet.address}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(wallet.address);
              } catch {
                return window.prompt('Copy your address', wallet.address);
              }
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? 'Address copied' : short(wallet.address)}
          </button>
          <button className="quiet" onClick={() => onChange(undefined)}>Disconnect</button>
        </>
      ) : (
        <button onClick={() => setOpen(true)}>Connect wallet</button>
      )}
      <dialog ref={dialog} onClose={() => setOpen(false)} aria-labelledby="connect-title">
        <h2 id="connect-title">Connect a wallet</h2>
        <div className="choices">
          {found.map((w) => (
            <button key={w.id} className="choice" onClick={() => connect(() => connectInjected(w))}>
              {w.icon && <img src={w.icon} alt="" />}
              <span><b>{w.name}</b><small>Browser wallet</small></span>
            </button>
          ))}
          <button className="choice" onClick={() => connect(connectTestWallet)}>
            <span>
              <b>{hasTestWallet() ? 'Use your test wallet' : 'Create a test wallet'}</b>
              <small>A key kept in this browser. For test tokens only.</small>
            </span>
          </button>
        </div>
        {error && <p className="error">{error}</p>}
        <button className="quiet" onClick={() => setOpen(false)}>Cancel</button>
      </dialog>
    </div>
  );
}
