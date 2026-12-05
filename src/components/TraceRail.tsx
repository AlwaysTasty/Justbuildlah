import type {
  ChecklistItem,
  PipelineStage,
  RunRecord,
  TaskRecord,
  ThoughtRecord,
} from '../types';
import { ContextPackMeter } from './ContextPackMeter';

interface TraceRailProps {
  task: TaskRecord | null;
  activeStage: PipelineStage;
  checklist: ChecklistItem[];
  runs: RunRecord[];
  thoughts: ThoughtRecord[];
  uid: string | null;
  authError: string | null;
}

function formatStatusLabel(status: TaskRecord['status']): string {
  switch (status) {
    case 'intake':
      return 'Intake';
    case 'clarify':
      return 'Clarifying';
    case 'confirmed':
      return 'Confirmed';
    case 'planned':
      return 'Plan ready';
    case 'running':
      return 'Running';
    case 'verifying':
      return 'Verifying';
    case 'done':
      return 'Completed';
    case 'failed':
      return 'Stopped';
  }
}

export function TraceRail({
  task,
  activeStage,
  checklist,
  runs,
  thoughts,
  uid,
  authError,
}: TraceRailProps) {
  const codeCount = task ? task.rubric.filter((r) => r.check.type === 'code').length : 0;
  const llmCount = task ? task.rubric.filter((r) => r.check.type === 'llm').length : 0;
  const latestRun = runs.length > 0 ? runs[runs.length - 1] : null;
  const doneChecklist = checklist.filter((c) => c.status === 'done').length;
  const isRunView = activeStage === 'run' || activeStage === 'verify';

  return (
    <aside className="trace-rail" aria-label="Brief notes and live status">
      <section className="margin-section">
        <h2 className="margin-title">Notes</h2>
        {task ? (
          <dl className="trace-kv-list">
            <dt>Status</dt>
            <dd>{formatStatusLabel(task.status)}</dd>
            {task.coachModeDecision && (
              <>
                <dt>Coach mode</dt>
                <dd>
                  {task.assessmentDetected ? 'Active' : 'Off'}
                  {task.coachModeDecision.source === 'decisions' &&
                  typeof task.coachModeDecision.confidence === 'number'
                    ? ` (${Math.round(task.coachModeDecision.confidence * 100)}% conf)`
                    : ''}
                </dd>
              </>
            )}
            <dt>Rubric</dt>
            <dd>
              {codeCount} code, {llmCount} verifier
            </dd>
            {task.plan && (
              <>
                <dt>Worker</dt>
                <dd>
                  {task.plan.worker.model} ({task.plan.worker.thinking})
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
              {task.usage.tokensIn.toLocaleString()} in, {task.usage.tokensOut.toLocaleString()} out
            </dd>
            <dt>Cost so far</dt>
            <dd>${task.usage.costUsd.toFixed(4)}</dd>
          </dl>
        ) : (
          <div className="margin-welcome">
            <p className="empty-note">
              Every brief runs through an explicit specification and verification contract before
              delivery.
            </p>
            <ul className="margin-guarantees">
              <li>
                <span className="margin-guarantee-dot" aria-hidden="true" />
                <span>Deterministic code checks for dates, counts, and budgets</span>
              </li>
              <li>
                <span className="margin-guarantee-dot" aria-hidden="true" />
                <span>Fresh verifier session with verbatim quote checks</span>
              </li>
              <li>
                <span className="margin-guarantee-dot" aria-hidden="true" />
                <span>Compact context packs with zero raw chat bloat</span>
              </li>
              <li>
                <span className="margin-guarantee-dot" aria-hidden="true" />
                <span>Blind A/B benchmark against your original prompt</span>
              </li>
            </ul>
          </div>
        )}
      </section>

      {!isRunView && latestRun && latestRun.contextPackTokens > 0 && (
        <section className="margin-section">
          <h2 className="margin-title">Context budget</h2>
          <ContextPackMeter
            attempt={latestRun.attempt}
            contextPackTokens={latestRun.contextPackTokens}
            rawHistoryTokens={latestRun.rawHistoryTokens}
            compact
          />
        </section>
      )}

      {!isRunView && (
        <section className="margin-section">
          <h2 className="margin-title">Reasoning notes</h2>
          {thoughts.length === 0 ? (
            <p className="empty-note">
              {task
                ? 'Reasoning notes appear here as stages complete.'
                : 'Planner, worker, and verifier notes appear here once a brief starts.'}
            </p>
          ) : (
            <div className="trace-thoughts">
              {thoughts.slice(-4).map((entry) => (
                <div key={entry.id} className="thought-entry">
                  <div className="thought-stage">
                    {entry.stage}
                    {entry.attempt > 0 ? ` (attempt ${entry.attempt})` : ''}
                  </div>
                  <p className="thought-body">
                    {entry.summary.trim() ? entry.summary : 'No summary returned for this step.'}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <footer className="margin-session-foot">
        <span>Anonymous session</span>
        <span className="margin-session-id" title={uid ?? undefined}>
          {uid ?? (authError ? 'Sign-in error' : 'Connecting...')}
        </span>
      </footer>
    </aside>
  );
}
