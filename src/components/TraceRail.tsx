import type { TaskRecord, ThoughtRecord } from '../types';

interface TraceRailProps {
  task: TaskRecord | null;
  thoughts: ThoughtRecord[];
  tasks: TaskRecord[];
  onSelectTask: (taskId: string) => void;
}

export function TraceRail({ task, thoughts, tasks, onSelectTask }: TraceRailProps) {
  const codeCount = task ? task.rubric.filter((r) => r.check.type === 'code').length : 0;
  const llmCount = task ? task.rubric.filter((r) => r.check.type === 'llm').length : 0;

  return (
    <aside className="trace-rail" aria-label="Live trace and recent briefs">
      <section>
        <h3 className="trace-section-title">Trace</h3>
        {task ? (
          <dl className="trace-kv-list">
            <dt>Task ID</dt>
            <dd>{task.id}</dd>
            <dt>Status</dt>
            <dd>{task.status}</dd>
            <dt>Rubric</dt>
            <dd>
              {codeCount} code, {llmCount} llm
            </dd>
            <dt>Tokens in</dt>
            <dd>{task.usage.tokensIn.toLocaleString()}</dd>
            <dt>Tokens out</dt>
            <dd>{task.usage.tokensOut.toLocaleString()}</dd>
          </dl>
        ) : (
          <p className="empty-note">
            Submit a request at Intake to open a live Firestore trace for your brief.
          </p>
        )}
      </section>

      <section>
        <h3 className="trace-section-title">Planner thoughts</h3>
        {thoughts.length === 0 ? (
          <p className="empty-note">
            {task
              ? 'No thought summary recorded for this JSON turn.'
              : 'Planner summaries appear here as stages complete.'}
          </p>
        ) : (
          <div className="trace-thoughts">
            {thoughts.map((entry) => (
              <div key={entry.id} className="thought-entry">
                <div className="thought-stage">{entry.stage}</div>
                <p className="thought-body">{entry.summary}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 className="trace-section-title">Recent briefs</h3>
        {tasks.length === 0 ? (
          <p className="empty-note">No saved briefs yet for this session.</p>
        ) : (
          <ul className="task-history">
            {tasks.map((item) => {
              const active = task?.id === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={`task-history-btn${active ? ' task-history-btn-active' : ''}`}
                    onClick={() => onSelectTask(item.id)}
                  >
                    <span className="task-history-title">{item.title}</span>
                    <span className="task-history-meta">{item.status}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </aside>
  );
}
