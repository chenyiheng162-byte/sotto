import { useEffect, useState } from 'react';

import { isLocal, txUrl } from '../lib/chain.ts';
import type { Task } from './useTask.ts';

export function TaskView({ task }: { task?: Task }) {
  const doing = task?.error ? undefined : task?.steps.find((s) => s.state === 'doing')?.label;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!doing) return;
    const timer = setTimeout(() => setSlow(true), 30_000);
    return () => clearTimeout(timer);
  }, [doing]);

  if (!task) return null;
  return (
    <div className="task" role="status">
      <ol>
        {task.steps.map((s) => (
          <li key={s.label} className={s.state}>
            <span>{s.label}</span>
            {s.tx && !isLocal && <a href={txUrl(s.tx)} target="_blank" rel="noreferrer">transaction</a>}
          </li>
        ))}
      </ol>
      {slow && !isLocal && (
        <p className="fine" style={{ marginTop: '0.6rem' }}>
          Still waiting. Check your wallet for a request. If there is none, Zama’s testnet may be behind: decryptions there
          usually take seconds but can take over half an hour.
        </p>
      )}
      {task.error && <p className="error">{task.error}</p>}
    </div>
  );
}
