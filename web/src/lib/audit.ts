// The five checks of a settled sale, without any network code, so that tests can run them.
import { errorText, usd } from './format.js';

export type Check = { ok: boolean; text: string };
/** Numbers a page has already printed. The contract has to agree with them for the first check to pass. */
export type Shown = { rung: number; demandAt: bigint; demandAbove: bigint };
// Only what the checks use of a Sale: importing lib/sale.ts would pull the browser setup into the tests.
type Priced = { ladder: readonly bigint[]; lots: bigint; certificate: Shown & { price: bigint; raised: bigint } };

export function auditChecks(
  sale: Priced,
  /** A fresh public decryption of the three certificate handles: rung, demand at it, demand above it. */
  values: readonly bigint[],
  /** For every stored point of the demand curve: is it open to the public, and to the issuer. */
  exposed: readonly boolean[],
  shown?: Shown,
): Check[] {
  if (values.length !== 3 || exposed.length === 0) throw new Error('The chain data is incomplete.');
  const [rung, demandAt, demandAbove] = [Number(values[0]), values[1]!, values[2]!];
  const c = sale.certificate;
  const needed = (r: number) => sale.lots * sale.ladder[r]!;
  const need = needed(rung);
  const matches = (s: Shown) => rung === s.rung && demandAt === s.demandAt && demandAbove === s.demandAbove;
  const out: Check[] = [
    {
      ok: matches(c) && (!shown || matches(shown)),
      text: `A fresh decryption of the three certificate values matches what the contract settled on${shown ? ' and the figures on this page' : ''}.`,
    },
  ];
  if (demandAt >= need) {
    out.push({ ok: true, text: `Demand at ${usd(sale.ladder[rung]!)} is ${usd(demandAt)}, enough to cover the ${usd(need)} needed to sell everything.` });
    const next = sale.ladder[rung + 1];
    out.push(
      next === undefined
        ? { ok: true, text: 'This is the top of the ladder, so no higher price was possible.' }
        : {
            ok: demandAbove < needed(rung + 1),
            text: `One rung higher, at ${usd(next)}, demand is ${usd(demandAbove)}. That is short of the ${usd(needed(rung + 1))} needed, so the price could not be higher.`,
          },
    );
  } else {
    out.push({ ok: rung === 0, text: `Total demand is ${usd(demandAt)}, short of the ${usd(need)} needed. Everyone is filled at the lowest price.` });
  }
  out.push({
    ok: c.price === sale.ladder[rung] && c.raised === (demandAt >= need ? need : demandAt),
    text: `The price paid is ${usd(c.price)} USDC per lot and the amount raised is ${usd(c.raised)} USDC, as the rules require.`,
  });
  out.push({
    ok: exposed.every((x) => !x),
    text: `None of the ${exposed.length / 2} stored points of the demand curve is open to the public or to the issuer. Only the certificate’s copies above are.`,
  });
  return out;
}

/** Runs one part of the work. If it fails or takes too long, the error first says in plain words which part that was. */
export async function part<T>(what: string, work: () => Promise<T>, ms = 45_000): Promise<T> {
  try {
    return await withTimeout(work(), ms);
  } catch (e) {
    throw new Error(`${what} (${errorText(e).replace(/\.$/, '')}).`, { cause: e });
  }
}

/** A node or relayer that never answers must end in “not checked”, not in a button that spins for ever. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${Math.round(ms / 1000)} seconds.`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
