import { useState } from 'react';
import { parseAbi } from 'viem';

import { saleAbi } from '../lib/abi.ts';
import { acl, addressUrl, isLocal, publicClient } from '../lib/chain.ts';
import { fheFor } from '../lib/fhe.ts';
import { auditChecks, part, type Check, type Shown } from '../lib/audit.ts';
import { errorText } from '../lib/format.ts';
import type { Sale } from '../lib/sale.ts';

const aclAbi = parseAbi([
  'function isAllowedForDecryption(bytes32) view returns (bool)',
  'function persistAllowed(bytes32, address) view returns (bool)',
]);
const NODE = 'The public BSC testnet node did not give the data';

async function readAndCheck(load: () => Promise<Sale>, shown?: Shown): Promise<Check[]> {
  const [sale, handles, curve] = await part(NODE, async () => {
    const s = await load();
    const at = { address: s.address, abi: saleAbi } as const;
    return Promise.all([
      s,
      publicClient.readContract({ ...at, functionName: 'certificateHandles' }),
      publicClient.readContract({ ...at, functionName: 'demandHandles' }),
    ]);
  });
  const fhe = await part('The decryption code did not load', () => fheFor());
  const { values } = await part('Zama’s relayer did not give a decryption', () => fhe.decryptPublic([...handles]));
  const exposed = await part(NODE, () => Promise.all(
    curve.flatMap((h) => [
      publicClient.readContract({ address: acl, abi: aclAbi, functionName: 'isAllowedForDecryption', args: [h] }),
      publicClient.readContract({ address: acl, abi: aclAbi, functionName: 'persistAllowed', args: [h, sale.issuer] }),
    ]),
  ));
  return auditChecks(sale, values, exposed, shown);
}

type Props =
  | { sale: Sale; load?: never; shown?: never }
  /** For a page that has not read the chain yet: nothing is loaded until the button is pressed. */
  | { sale?: never; load: () => Promise<Sale>; shown?: Shown };

/** Re-derives the result from chain data and a fresh decryption, without trusting this site's other numbers. */
export function Audit({ sale, load, shown }: Props) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ checks: Check[]; at: string } | { failed: string }>();

  const run = async () => {
    setRunning(true);
    setResult(undefined);
    try {
      if (!navigator.onLine) throw new Error('This browser is offline.');
      const checks = await readAndCheck(load ?? (async () => sale), shown);
      setResult({ checks, at: new Date().toISOString().slice(11, 19) });
    } catch (e) {
      setResult({ failed: errorText(e) });
    }
    setRunning(false);
  };

  const body = (
    <>
      <p>
        Three numbers are public. They let you check that the contract priced this sale by its rules, without
        decrypting any bid.{sale?.bidCount === 1 && ' With only one bid, though, they give that bid away.'}
        {load && ' Pressing the button reads BSC testnet and asks Zama’s relayer for a fresh decryption. No wallet is needed.'}
      </p>
      <button onClick={run} disabled={running}>{running ? 'Checking…' : 'Run the checks'}</button>
      <div className="outcome" role="status">
        {result && 'checks' in result && (
          <>
            <ul className="checks">
              {result.checks.map((c) => <li key={c.text} className={c.ok ? 'ok' : 'bad'}><b>{c.ok ? 'Pass' : 'Fail'}</b>{c.text}</li>)}
            </ul>
            <p className="fine">Checked at {result.at} UTC.</p>
          </>
        )}
        {result && 'failed' in result && (
          <p className="error">
            <b>Not checked.</b> {result.failed} Nothing has been verified. Check the connection and try again, or reload
            the page.
          </p>
        )}
      </div>
    </>
  );

  if (load) return <div className="audit">{body}</div>;
  return (
    <section className="panel" aria-labelledby="audit-title">
      <h2 id="audit-title">Check the result yourself</h2>
      {body}
      {!isLocal && (
        <p className="fine">
          <a href={addressUrl(sale.address)} target="_blank" rel="noreferrer">Sale contract on BscScan</a>
        </p>
      )}
    </section>
  );
}
