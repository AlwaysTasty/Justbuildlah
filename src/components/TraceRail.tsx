import type { ChecklistItem, RunRecord, TaskRecord, ThoughtRecord, ToolCallLog } from '../types';
import { ContextPackMeter } from './ContextPackMeter';

function formatRailToolLabel(call: ToolCallLog): string {
  if (call.args && typeof call.args === 'object' && !Array.isArray(call.args)) {
    const rec = call.args as Record<string, unknown>;
    if (call.name === 'google_search' && typeof rec.query === 'string') {
      return `${call.name}("${rec.query}")`;
    }
    if (call.name === 'code_execution') {
      return 'code_execution (python)';
    }
    if (call.name.startsWith('ntumods.')) {
      const code = typeof rec.code === 'string' ? rec.code : typeof rec.query === 'string' ? rec.query : '';
      return code ? `${call.name}("${code}")` : call.name;
    }
  }
  return call.name;
}

interface TraceRailProps {
  task: TaskRecord | null;
  checklist: ChecklistItem[];
  runs: RunRecord[];
  thoughts: ThoughtRecord[];
  tasks: TaskRecord[];
  onSelectTask: (taskId: string) => void;
}

export function TraceRail({
  task,
  checklist,
  runs,
  thoughts,
  tasks,
  onSelectTask,
}: TraceRailProps) {
  const codeCount = task ? task.rubric.filter((r) => r.check.type === 'code').length : 0;
  const llmCount = task ? task.rubric.filter((r) => r.check.type === 'llm').length : 0;
  const latestRun = runs.length > 0 ? runs[runs.length - 1] : null;
  const doneChecklist = checklist.filter((c) => c.status === 'done').length;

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
            {task.plan && (
              <>
                <dt>Worker</dt>
                <dd>
                  {task.plan.worker.runtime} · {task.plan.worker.model} ({task.plan.worker.thinking})
                </dd>
              </>
            )}
            {latestRun && latestRun.contextPackTokens > 0 && (
              <>
                <dt>Context pack</dt>
                <dd>
                  {latestRun.contextPackTokens.toLocaleString()} tok
                </dd>
                <dt>Stored history</dt>
                <dd>
                  {latestRun.rawHistoryTokens.toLocaleString()} tok
                </dd>
              </>
            )}
            {checklist.length > 0 && (
              <>
                <dt>Checklist</dt>
                <dd>
                  {doneChecklist}/{checklist.length} done
                </dd>
              </>
            )}
            <dt>Tokens</dt>
            <dd>
              {task.usage.tokensIn.toLocaleString()} in / {task.usage.tokensOut.toLocaleString()}{' '}
              out
            </dd>
            <dt>Cost so far</dt>
            <dd>${task.usage.costUsd.toFixed(4)}</dd>
          </dl>
        ) : (
          <p className="empty-note">
            Submit a request at Intake to open a live Firestore trace for your brief.
          </p>
        )}
      </section>

      {latestRun && latestRun.contextPackTokens > 0 && (
        <section>
          <h3 className="trace-section-title">Context budget</h3>
          <ContextPackMeter
            attempt={latestRun.attempt}
            contextPackTokens={latestRun.contextPackTokens}
            rawHistoryTokens={latestRun.rawHistoryTokens}
            compact
          />
        </section>
      )}

      {latestRun && latestRun.toolCalls.length > 0 && (
        <section>
          <h3 className="trace-section-title">
            Tool calls ({latestRun.toolCalls.length})
          </h3>
          <ul className="rail-tool-list">
            {latestRun.toolCalls.map((call, idx) => (
              <li key={`${latestRun.id}-rail-tool-${idx}`} className="rail-tool-item">
                <span className="rail-tool-arrow" aria-hidden="true">
                  ▸
                </span>
                <span className="rail-tool-name">{formatRailToolLabel(call)}</span>
                {call.latencyMs > 0 && (
                  <span className="rail-tool-ms">{call.latencyMs}ms</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {checklist.length > 0 && (
        <section>
          <h3 className="trace-section-title">Live checklist</h3>
          <ul className="rail-checklist">
            {checklist.map((item) => (
              <li key={item.id} className="rail-checklist-item">
                <span className={`rail-dot rail-dot-${item.status}`} aria-hidden="true" />
                <span className="rail-checklist-label">{item.label}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="trace-section-title">Thought summaries</h3>
        {thoughts.length === 0 ? (
          <p className="empty-note">
            {task
              ? 'No thought summary recorded yet.'
              : 'Planner, worker, and verifier summaries appear here as stages complete.'}
          </p>
        ) : (
          <div className="trace-thoughts">
            {thoughts.map((entry) => (
              <div key={entry.id} className="thought-entry">
                <div className="thought-stage">
                  {entry.stage}
                  {entry.attempt > 0 ? ` · a${entry.attempt}` : ''}
                </div>
                <p className="thought-body">
                  {entry.summary.trim() ? entry.summary : '(Empty thought summary)'}
                </p>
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
