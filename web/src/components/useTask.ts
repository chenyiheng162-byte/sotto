import { useCallback, useRef, useState } from 'react';
import type { Hex } from 'viem';

import { errorText } from '../lib/format.ts';

export type Step = { label: string; state: 'todo' | 'doing' | 'done'; tx?: Hex };
export type Task = { name: string; steps: Step[]; error?: string };

/** Runs a named list of steps, one at a time, and keeps their progress for the UI. */
export function useTask() {
  const [task, setTask] = useState<Task>();
  const busy = useRef(false);

  const run = useCallback(async (name: string, steps: [string, () => Promise<Hex | void>][]) => {
    if (busy.current) return false;
    busy.current = true;
    const state: Step[] = steps.map(([label]) => ({ label, state: 'todo' }));
    const push = (error?: string) => setTask({ name, steps: state.map((s) => ({ ...s })), error });
    try {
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
