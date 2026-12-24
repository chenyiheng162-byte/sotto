import { useState } from 'react';
import { parseAbi } from 'viem';

import { saleAbi } from '../lib/abi.ts';
import { acl, addressUrl, isLocal, publicClient } from '../lib/chain.ts';
import { fheFor } from '../lib/fhe.ts';
import { errorText, usd } from '../lib/format.ts';
import { target, type Sale } from '../lib/sale.ts';

type Check = { ok: boolean; text: string };
const aclAbi = parseAbi([
  'function isAllowedForDecryption(bytes32) view returns (bool)',
  'function persistAllowed(bytes32, address) view returns (bool)',
]);

/** Re-derives the result from chain data and a fresh decryption, without trusting this site's other numbers. */
export function Audit({ sale }: { sale: Sale }) {
  const [checks, setChecks] = useState<Check[]>();
  const [state, setState] = useState<'idle' | 'running' | string>('idle');

  const run = async () => {
    setState('running');
    setChecks(undefined);
    try {
      const at = { address: sale.address, abi: saleAbi } as const;
      const [handles, curve] = await Promise.all([
        publicClient.readContract({ ...at, functionName: 'certificateHandles' }),
        publicClient.readContract({ ...at, functionName: 'demandHandles' }),
      ]);
      const fhe = await fheFor();
      const { values } = await fhe.decryptPublic([...handles]);
      const [rung, demandAt, demandAbove] = [Number(values[0]), values[1]!, values[2]!];
      const c = sale.certificate;
      const need = target(sale, rung);
      const out: Check[] = [
        {
          ok: rung === c.rung && demandAt === c.demandAt && demandAbove === c.demandAbove,
          text: 'A fresh decryption of the three certificate values matches what the contract settled on.',
        },
      ];
      if (demandAt >= need) {
        out.push({ ok: true, text: `Demand at ${usd(sale.ladder[rung]!)} is ${usd(demandAt)}, enough to cover the ${usd(need)} needed to sell everything.` });
        const next = sale.ladder[rung + 1];
        out.push(
          next === undefined
            ? { ok: true, text: 'This is the top of the ladder, so no higher price was possible.' }
            : {
                ok: demandAbove < target(sale, rung + 1),
                text: `One rung higher, at ${usd(next)}, demand is ${usd(demandAbove)}. That is short of the ${usd(target(sale, rung + 1))} needed, so the price could not be higher.`,
              },
        );
      } else {
        out.push({ ok: rung === 0, text: `Total demand is ${usd(demandAt)}, short of the ${usd(need)} needed. Everyone is filled at the lowest price.` });
      }
      out.push({
        ok: c.price === sale.ladder[rung] && c.raised === (demandAt >= need ? need : demandAt),
        text: `The price paid is ${usd(c.price)} USDC per lot and the amount raised is ${usd(c.raised)} USDC, as the rules require.`,
      });
      const exposed = await Promise.all(
        curve.flatMap((h) => [
          publicClient.readContract({ address: acl, abi: aclAbi, functionName: 'isAllowedForDecryption', args: [h] }),
          publicClient.readContract({ address: acl, abi: aclAbi, functionName: 'persistAllowed', args: [h, sale.issuer] }),
        ]),
      );
      out.push({
        ok: exposed.every((x) => !x),
        text: `None of the ${curve.length} stored points of the demand curve is open to the public or to the issuer. Only the certificate’s copies above are.`,
      });
      setChecks(out);
      setState('idle');
    } catch (e) {
      setState(errorText(e));
    }
  };

  return (
    <section className="panel" aria-labelledby="audit-title">
      <h2 id="audit-title">Check the result yourself</h2>
      <p>
        Three numbers are public. They let you check that the contract priced this sale by its rules, without
        decrypting any bid.{sale.bidCount === 1 && ' With only one bid, though, they give that bid away.'}
      </p>
      <button onClick={run} disabled={state === 'running'}>{state === 'running' ? 'Checking…' : 'Run the checks'}</button>
      {checks && (
        <ul className="checks">
          {checks.map((c) => <li key={c.text} className={c.ok ? 'ok' : 'bad'}><b>{c.ok ? 'Pass' : 'Fail'}</b>{c.text}</li>)}
        </ul>
      )}
      {state !== 'idle' && state !== 'running' && <p className="error">{state}</p>}
      {!isLocal && (
        <p className="fine">
          <a href={addressUrl(sale.address)} target="_blank" rel="noreferrer">Sale contract on BscScan</a>
        </p>
      )}
    </section>
  );
}
