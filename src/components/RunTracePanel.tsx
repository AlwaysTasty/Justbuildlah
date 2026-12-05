import type { ChecklistItem, RunRecord, TaskRecord, ThoughtRecord, ToolCallLog } from '../types';
import { ContextPackMeter } from './ContextPackMeter';

interface RunTracePanelProps {
  task: TaskRecord;
  checklist: ChecklistItem[];
  runs: RunRecord[];
  thoughts: ThoughtRecord[];
  onViewDeliver: () => void;
  onBackToPlan: () => void;
}

function formatLatency(ms: number): string {
  if (!ms || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function formatUsd(usd: number): string {
  if (!usd || usd <= 0) return '$0.0000';
  return `$${usd.toFixed(4)}`;
}

function checklistBadgeLabel(status: ChecklistItem['status']): string {
  switch (status) {
    case 'done':
      return 'done';
    case 'doing':
      return 'doing';
    case 'failed':
      return 'failed';
    default:
      return 'todo';
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function renderToolCallArgs(call: ToolCallLog) {
  const rec = asRecord(call.args);

  if (call.name === 'google_search' && rec && typeof rec.query === 'string') {
    return <div className="tool-call-args">Query: &ldquo;{rec.query}&rdquo;</div>;
  }

  if (call.name === 'url_context' && rec && typeof rec.url === 'string') {
    return <div className="tool-call-args">URL: {rec.url}</div>;
  }

  if (call.name === 'code_execution' && rec && typeof rec.code === 'string') {
    const language = typeof rec.language === 'string' ? rec.language : 'PYTHON';
    return (
      <div className="tool-call-code-wrap">
        <span className="tool-call-lang">{language}</span>
        <pre className="tool-code-block">{rec.code}</pre>
      </div>
    );
  }

  if (call.name.startsWith('ntumods.') && rec) {
    const entries = Object.entries(rec).filter(([, v]) => v !== undefined && v !== null && v !== '');
    if (entries.length === 0) return null;
    return (
      <div className="tool-call-args">
        {entries.map(([k, v]) => `${k}=${typeof v === 'string' ? `"${v}"` : JSON.stringify(v)}`).join(', ')}
      </div>
    );
  }

  if (call.args === null || call.args === undefined) return null;

  let serialized = '';
  try {
    serialized = typeof call.args === 'string' ? call.args : JSON.stringify(call.args);
  } catch {
    serialized = String(call.args);
  }
  return serialized ? <div className="tool-call-args">{serialized}</div> : null;
}

export function RunTracePanel({
  task,
  checklist,
  runs,
  thoughts,
  onViewDeliver,
  onBackToPlan,
}: RunTracePanelProps) {
  const isActive = task.status === 'running' || task.status === 'verifying';
  const latestRun = runs.length > 0 ? runs[runs.length - 1] : null;
  const runThoughts = thoughts.filter((t) => t.stage !== 'intake' && t.stage !== 'clarify');

  const statusHeadline =
    task.status === 'running'
      ? `Running worker (attempt ${task.currentAttempt || 1} of 3)...`
      : task.status === 'verifying'
        ? `Verifying output in a fresh session (attempt ${task.currentAttempt || 1} of 3)...`
        : task.status === 'done'
          ? task.verificationPassed
            ? `Verified and passed on attempt ${task.attemptCount || runs.length}.`
            : `Completed after ${task.attemptCount || runs.length} attempts (max 2 revisions reached).`
          : task.status === 'failed'
            ? 'Pipeline stopped with an error.'
            : 'Ready to run.';

  return (
    <section
      className={`stage-sheet${task.status === 'done' && task.verificationPassed ? ' stage-sheet-confirmed' : ''}`}
      aria-labelledby="trace-heading"
    >
      <div className="stage-header">
        <div>
          <h2 id="trace-heading" className="stage-title">
            Run &amp; verification trace
          </h2>
          <p className="stage-subtitle">{statusHeadline}</p>
        </div>
        <span
          className={`status-badge${
            task.status === 'done' && task.verificationPassed
              ? ' status-badge-confirmed'
              : task.status === 'failed'
                ? ' status-badge-failed'
                : ''
          }`}
        >
          {task.status}
        </span>
      </div>

      {isActive && (
        <div className="progress-bar" role="status" aria-label={statusHeadline}>
          <div className="progress-bar-fill" />
        </div>
      )}

      {task.status === 'failed' && task.errorMessage && (
        <div className="banner banner-error" role="alert">
          {task.errorMessage}
        </div>
      )}

      {/* §10 Context Pack vs. Stored History Meter (M3) */}
      {latestRun && latestRun.contextPackTokens > 0 && (
        <ContextPackMeter
          attempt={latestRun.attempt}
          contextPackTokens={latestRun.contextPackTokens}
          rawHistoryTokens={latestRun.rawHistoryTokens}
        />
      )}

      {/* Live Checklist */}
      <div className="plan-section">
        <div className="section-heading-row">
          <h3 className="section-heading">Live checklist</h3>
          <span className="footer-note">
            {checklist.filter((c) => c.status === 'done').length}/{checklist.length} completed
          </span>
        </div>

        {checklist.length === 0 ? (
          <p className="empty-note">Waiting for background worker steps from Firestore...</p>
        ) : (
          <ol className="checklist-list">
            {checklist.map((item) => (
              <li key={item.id} className={`checklist-row checklist-row-${item.status}`}>
                <span className={`checklist-pill checklist-pill-${item.status}`}>
                  {checklistBadgeLabel(item.status)}
                </span>
                <div className="checklist-body">
                  <div className="checklist-label">{item.label}</div>
                  {item.evidence && <div className="checklist-evidence">{item.evidence}</div>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      {/* Runs / Attempts */}
      <div className="plan-section">
        <div className="section-heading-row">
          <h3 className="section-heading">Attempts &amp; telemetry ({runs.length})</h3>
          <span className="footer-note">Max 2 revisions (up to 3 total attempts)</span>
        </div>

        {runs.length === 0 ? (
          <p className="empty-note">No worker attempts recorded yet.</p>
        ) : (
          <div className="attempt-list">
            {runs.map((run) => {
              const passCount = run.scores.filter((s) => s.pass).length;
              const detChecks = run.codeChecks.filter((c) => c.fn !== 'quotes_exist');
              const quoteChecks = run.codeChecks.filter((c) => c.fn === 'quotes_exist');
              const detPassCount = detChecks.filter((c) => c.pass).length;
              const quotePassCount = quoteChecks.filter((c) => c.pass).length;

              return (
                <article key={run.id} className="attempt-card">
                  <div className="attempt-card-head">
                    <div className="attempt-title-group">
                      <span className="rubric-id">Attempt {run.attempt}</span>
                      <span className="attempt-model">
                        {run.runtime} · {run.model} @ {run.thinking}
                      </span>
                    </div>
                    <span
                      className={`verdict-pill ${
                        run.overall === 'pass'
                          ? 'verdict-pill-pass'
                          : run.overall === 'revise'
                            ? 'verdict-pill-revise'
                            : 'verdict-pill-pending'
                      }`}
                    >
                      {run.overall ?? run.status}
                    </span>
                  </div>

                  <dl className="attempt-metrics">
                    <div>
                      <dt>Pack vs. history</dt>
                      <dd>
                        {run.contextPackTokens.toLocaleString()} vs{' '}
                        {run.rawHistoryTokens.toLocaleString()} tok
                      </dd>
                    </div>
                    <div>
                      <dt>Tokens (in / out)</dt>
                      <dd>
                        {run.tokens.in.toLocaleString()} / {run.tokens.out.toLocaleString()}
                      </dd>
                    </div>
                    <div>
                      <dt>Cost</dt>
                      <dd>{formatUsd(run.costUsd)}</dd>
                    </div>
                    <div>
                      <dt>Latency</dt>
                      <dd>{formatLatency(run.latencyMs)}</dd>
                    </div>
                    {detChecks.length > 0 && (
                      <div>
                        <dt>Code checks</dt>
                        <dd>
                          {detPassCount}/{detChecks.length} passed
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>quotes_exist</dt>
                      <dd>
                        {quoteChecks.length > 0
                          ? `${quotePassCount}/${quoteChecks.length} valid`
                          : detChecks.length > 0 && run.status === 'done'
                            ? 'n/a'
                            : 'pending'}
                      </dd>
                    </div>
                  </dl>

                  {run.attempt > 1 && run.earlierRunsSummary && (
                    <div className="attempt-summary-box">
                      <div className="attempt-subhead">Revision context summary (&le;300 tokens)</div>
                      <p className="attempt-summary-text">{run.earlierRunsSummary}</p>
                    </div>
                  )}

                  {run.toolCalls.length > 0 && (
                    <div className="attempt-tools-box">
                      <div className="attempt-subhead">
                        Tool activity ({run.toolCalls.length})
                      </div>
                      <ul className="tool-call-list">
                        {run.toolCalls.map((call, idx) => (
                          <li key={`${run.id}-tool-${idx}`} className="tool-call-row">
                            <div className="tool-call-head">
                              <span className="check-pill check-pill-code">{call.name}</span>
                              {call.latencyMs > 0 && (
                                <span className="tool-call-latency">
                                  {formatLatency(call.latencyMs)}
                                </span>
                              )}
                            </div>
                            {renderToolCallArgs(call)}
                            {call.resultSummary && (
                              <div className="tool-call-result">{call.resultSummary}</div>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {run.scores.length > 0 && (
                    <div className="attempt-scores-box">
                      <div className="attempt-subhead">
                        Verification scorecard ({passCount}/{run.scores.length} passed)
                      </div>
                      <ul className="mini-score-list">
                        {run.scores.map((score) => {
                          const isCodeCheck = score.checkType === 'code' || Boolean(score.checkFn);
                          return (
                            <li key={score.id} className="mini-score-row">
                              <span className="rubric-id">{score.id}</span>
                              <span
                                className={`verdict-pill ${
                                  score.pass ? 'verdict-pill-pass' : 'verdict-pill-revise'
                                }`}
                              >
                                {score.pass ? 'pass' : 'fail'}
                              </span>
                              {isCodeCheck ? (
                                <span
                                  className={`quote-pill ${
                                    score.pass ? 'quote-pill-ok' : 'quote-pill-bad'
                                  }`}
                                >
                                  code: {score.checkFn ?? 'check'}
                                </span>
                              ) : (
                                <span
                                  className={`quote-pill ${
                                    score.quoteValid === false ? 'quote-pill-bad' : 'quote-pill-ok'
                                  }`}
                                >
                                  {score.quoteValid === false ? 'quote missing' : 'quote verified'}
                                </span>
                              )}
                              <span className="mini-score-detail">
                                {score.fix ? `Fix: ${score.fix}` : score.evidence}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Thought Summaries */}
      <div className="plan-section">
        <div className="section-heading-row">
          <h3 className="section-heading">Thought summaries ({runThoughts.length})</h3>
          <span className="footer-note">includeThoughts enabled on planner, worker, and verifier</span>
        </div>

        {runThoughts.length === 0 ? (
          <p className="empty-note">Thought summaries appear here as each model call completes.</p>
        ) : (
          <div className="trace-thoughts">
            {runThoughts.map((entry) => (
              <div key={entry.id} className="thought-entry">
                <div className="thought-stage">
                  {entry.stage}
                  {entry.attempt > 0 ? ` · attempt ${entry.attempt}` : ''}
                </div>
                <p className="thought-body">
                  {entry.summary.trim()
                    ? entry.summary
                    : '(Empty thought summary returned for this turn — handled cleanly.)'}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="stage-footer">
        <span className="footer-note">
          Live updates arrive directly from Firestore (`checklist`, `runs`, `thoughts`).
        </span>
        <div className="footer-actions">
          {task.status === 'failed' && (
            <button type="button" className="btn" onClick={onBackToPlan}>
              Back to plan
            </button>
          )}
          {(task.status === 'done' || runs.some((r) => r.outputText.length > 0)) && (
            <button type="button" className="btn btn-primary" onClick={onViewDeliver}>
              View deliverable &amp; scorecard →
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
