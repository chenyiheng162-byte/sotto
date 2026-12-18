import { isLocal, txUrl } from '../lib/chain.ts';
import type { Task } from './useTask.ts';

export function TaskView({ task }: { task?: Task }) {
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
      {task.error && <p className="error">{task.error}</p>}
    </div>
  );
}
