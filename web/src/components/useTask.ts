import { useCallback, useRef, useState } from 'react';
import type { Hex } from 'viem';

import { errorText } from '../lib/format.ts';

export type Step = { label: string; state: 'todo' | 'doing' | 'done'; tx?: Hex };
export type Actions = [string, () => Promise<Hex | void>][];
export type Task = { name: string; steps: Step[]; error?: string };

/** Runs a named list of steps, one at a time, and keeps their progress for the UI. */
export function useTask() {
  const [task, setTask] = useState<Task>();
  const busy = useRef(false);

  const run = useCallback(async (name: string, plan: Actions | (() => Promise<Actions>)) => {
    if (busy.current) return false;
    busy.current = true;
    let state: Step[] = [];
    const push = (error?: string) => setTask({ name, steps: state.map((s) => ({ ...s })), error });
    try {
      // Read balances and permissions under the same lock as the wallet steps they determine.
      if (typeof plan === 'function') {
        state = [{ label: 'Checking the wallet on chain', state: 'doing' }];
        push();
      }
      const steps = typeof plan === 'function' ? await plan() : plan;
      state = steps.map(([label]) => ({ label, state: 'todo' }));
      for (const [i, [, action]] of steps.entries()) {
        state[i]!.state = 'doing';
        push();
        const tx = await action();
        state[i] = { ...state[i]!, state: 'done', tx: tx ?? undefined };
        push();
      }
      return true;
    } catch (error) {
      console.error(error);
      push(errorText(error));
      return false;
    } finally {
      busy.current = false;
    }
  }, []);

  const running = task !== undefined && !task.error && task.steps.some((s) => s.state !== 'done');
  return { task, run, running, clear: () => setTask(undefined) };
}
