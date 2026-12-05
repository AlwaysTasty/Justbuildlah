import { useEffect, useState } from 'react';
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

function checklistSymbol(status: ChecklistItem['status']): string {
  switch (status) {
    case 'done':
      return '✓';
    case 'doing':
      return '…';
    case 'failed':
      return '!';
    default:
      return '·';
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatToolTitle(call: ToolCallLog): string {
  const rec = asRecord(call.args);
  if (call.name === 'google_search' && rec && typeof rec.query === 'string') {
    return `${call.name}: "${rec.query}"`;
  }
  if (call.name === 'code_execution') {
    const lang = rec && typeof rec.language === 'string' ? rec.language.toLowerCase() : 'python';
    return `code_execution (${lang})`;
  }
  if (call.name.startsWith('ntumods.') && rec) {
    const code =
      typeof rec.code === 'string' ? rec.code : typeof rec.query === 'string' ? rec.query : '';
    return code ? `${call.name} (${code})` : call.name;
  }
  return call.name;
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
    return <pre className="tool-code-block">{rec.code}</pre>;
  }

  if (call.name.startsWith('ntumods.') && rec) {
    const entries = Object.entries(rec).filter(
      ([, v]) => v !== undefined && v !== null && v !== '',
    );
    if (entries.length === 0) return null;
    return (
      <div className="tool-call-args">
        {entries
          .map(([k, v]) => `${k}=${typeof v === 'string' ? `"${v}"` : JSON.stringify(v)}`)
          .join(', ')}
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
  const [selectedAttempt, setSelectedAttempt] = useState<number>(latestRun?.attempt ?? 1);

  useEffect(() => {
    if (latestRun) {
      setSelectedAttempt(latestRun.attempt);
    }
  }, [task.id, latestRun?.attempt]);

  const activeRun = runs.find((r) => r.attempt === selectedAttempt) ?? latestRun;
  const runThoughts = thoughts.filter((t) => t.stage !== 'intake' && t.stage !== 'clarify');

  const statusHeadline =
    task.status === 'running'
      ? `Running worker (attempt ${task.currentAttempt || 1} of 3)...`
      : task.status === 'verifying'
        ? `Verifying output in a fresh session (attempt ${task.currentAttempt || 1} of 3)...`
        : task.status === 'done'
          ? task.verificationPassed
            ? `Verified and passed on attempt ${task.attemptCount || runs.length}.`
            : `Completed after ${task.attemptCount || runs.length} attempts (maximum 2 revisions reached).`
          : task.status === 'failed'
            ? 'Run stopped with an error.'
            : 'Ready to run.';

  const detChecks = activeRun ? activeRun.codeChecks.filter((c) => c.fn !== 'quotes_exist') : [];
  const quoteChecks = activeRun ? activeRun.codeChecks.filter((c) => c.fn === 'quotes_exist') : [];
  const detPassCount = detChecks.filter((c) => c.pass).length;
  const quotePassCount = quoteChecks.filter((c) => c.pass).length;
  const passCount = activeRun ? activeRun.scores.filter((s) => s.pass).length : 0;

  return (
    <section
      className={`stage-sheet${task.status === 'done' && task.verificationPassed ? ' stage-sheet-confirmed' : ''}`}
      aria-labelledby="trace-heading"
    >
      <div className="stage-header">
        <div>
          <h1 id="trace-heading" className="stage-title">
            Run and verification trace
          </h1>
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
          {task.status === 'done'
            ? 'Completed'
            : task.status === 'running'
              ? 'Running'
              : task.status === 'verifying'
                ? 'Verifying'
                : task.status === 'failed'
                  ? 'Stopped'
                  : 'Ready'}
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

      {latestRun && latestRun.contextPackTokens > 0 && (
        <ContextPackMeter
          attempt={latestRun.attempt}
          contextPackTokens={latestRun.contextPackTokens}
          rawHistoryTokens={latestRun.rawHistoryTokens}
        />
      )}

      {/* Live Checklist Ledger */}
      <div className="stage-section">
        <div className="section-heading-row">
          <h2 className="section-heading">Live checklist</h2>
          <span className="footer-note">
            {checklist.filter((c) => c.status === 'done').length} of {checklist.length} completed
          </span>
        </div>

        {checklist.length === 0 ? (
          <p className="empty-note">Waiting for background steps to begin...</p>
        ) : (
          <ol className="checklist-ledger">
            {checklist.map((item) => (
              <li key={item.id} className={`checklist-row checklist-row-${item.status}`}>
                <span
                  className={`checklist-mark checklist-mark-${item.status}`}
                  aria-label={item.status}
                >
                  {checklistSymbol(item.status)}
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

      {/* Attempts & Telemetry (Tabbed single-attempt view) */}
      <div className="stage-section">
        <div className="section-heading-row">
          <h2 className="section-heading">Attempts ({runs.length})</h2>
          <span className="footer-note">Up to 2 automatic revisions (3 total attempts)</span>
        </div>

        {!activeRun ? (
          <p className="empty-note">No worker attempts recorded yet.</p>
        ) : (
          <>
            <div className="attempt-header-bar">
              {runs.length > 1 ? (
                <div className="segmented-control" role="tablist" aria-label="Select attempt">
                  {runs.map((run) => (
                    <button
                      key={run.id}
                      type="button"
                      role="tab"
                      aria-selected={run.attempt === activeRun.attempt}
                      aria-controls="trace-attempt-panel"
                      className="segmented-btn"
                      onClick={() => setSelectedAttempt(run.attempt)}
                    >
                      Attempt {run.attempt}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="attempt-meta-inline">Attempt {activeRun.attempt}</span>
              )}

              <div className="footer-actions">
                <span className="attempt-meta-inline">
                  {activeRun.model} ({activeRun.thinking})
                </span>
                <span
                  className={`verdict-tag ${
                    activeRun.overall === 'pass'
                      ? 'verdict-tag-pass'
                      : activeRun.overall === 'revise'
                        ? 'verdict-tag-fail'
                        : 'verdict-tag-pending'
                  }`}
                >
                  {activeRun.overall === 'pass'
                    ? 'Passed'
                    : activeRun.overall === 'revise'
                      ? 'Revised'
                      : activeRun.status}
                </span>
              </div>
            </div>

            <div id="trace-attempt-panel" role="tabpanel">
              <dl className="attempt-metrics-strip">
                <div className="attempt-metric-cell">
                  <dt>Tokens (in / out)</dt>
                  <dd>
                    {activeRun.tokens.in.toLocaleString()} / {activeRun.tokens.out.toLocaleString()}
                  </dd>
                </div>
                <div className="attempt-metric-cell">
                  <dt>Cost and time</dt>
                  <dd>
                    {formatUsd(activeRun.costUsd)} ({formatLatency(activeRun.latencyMs)})
                  </dd>
                </div>
                {detChecks.length > 0 ? (
                  <div className="attempt-metric-cell">
                    <dt>Code checks</dt>
                    <dd>
                      {detPassCount}/{detChecks.length} passed
                    </dd>
                  </div>
                ) : (
                  <div className="attempt-metric-cell">
                    <dt>Context pack</dt>
                    <dd>{activeRun.contextPackTokens.toLocaleString()} tok</dd>
                  </div>
                )}
                <div className="attempt-metric-cell">
                  <dt>Evidence quotes</dt>
                  <dd>
                    {quoteChecks.length > 0
                      ? `${quotePassCount}/${quoteChecks.length} verbatim`
                      : detChecks.length > 0 && activeRun.status === 'done'
                        ? 'Code verified'
                        : 'Pending'}
                  </dd>
                </div>
              </dl>

              {activeRun.attempt > 1 && activeRun.earlierRunsSummary && (
                <div style={{ marginBottom: '1rem' }}>
                  <div className="attempt-subhead">Revision summary (&le;300 tokens)</div>
                  <p className="plan-reason-note">{activeRun.earlierRunsSummary}</p>
                </div>
              )}

              {activeRun.toolCalls.length > 0 && (
                <div>
                  <div className="attempt-subhead">
                    Tool activity ({activeRun.toolCalls.length})
                  </div>
                  <div className="disclosure-list">
                    {activeRun.toolCalls.map((call, idx) => (
                      <details key={`${activeRun.id}-tool-${idx}`} className="disclosure-item">
                        <summary className="disclosure-summary">
                          <span className="disclosure-summary-left">
                            <span className="disclosure-chevron" aria-hidden="true">
                              ▸
                            </span>
                            <span className="disclosure-title-mono">{formatToolTitle(call)}</span>
                          </span>
                          {call.latencyMs > 0 && (
                            <span className="disclosure-meta">{formatLatency(call.latencyMs)}</span>
                          )}
                        </summary>
                        <div className="disclosure-body">
                          {renderToolCallArgs(call)}
                          {call.resultSummary && (
                            <div className="tool-call-result">{call.resultSummary}</div>
                          )}
                        </div>
                      </details>
                    ))}
                  </div>
                </div>
              )}

              {activeRun.scores.length > 0 && (
                <div>
                  <div className="attempt-subhead">
                    Verification results ({passCount}/{activeRun.scores.length} passed)
                  </div>
                  <div className="scorecard-list">
                    {activeRun.scores.map((score) => {
                      const isCodeCheck = score.checkType === 'code' || Boolean(score.checkFn);
                      return (
                        <div
                          key={score.id}
                          className={`scorecard-row${score.pass ? '' : ' scorecard-row-fail'}`}
                        >
                          <div className="scorecard-row-top">
                            <div className="scorecard-criterion-wrap">
                              <span className="rubric-id">{score.id}</span>
                              <span className="scorecard-criterion">
                                {score.fix ? `Fix: ${score.fix}` : score.evidence}
                              </span>
                            </div>
                            <div className="scorecard-badges">
                              {isCodeCheck ? (
                                <span
                                  className={`check-pill ${score.pass ? 'check-pill-code' : 'verdict-tag-fail'}`}
                                >
                                  {score.checkFn ?? 'code check'}
                                </span>
                              ) : (
                                <span
                                  className={`verdict-tag ${
                                    score.quoteValid === false
                                      ? 'verdict-tag-fail'
                                      : 'verdict-tag-pass'
                                  }`}
                                >
                                  {score.quoteValid === false ? 'Quote missing' : 'Quote verified'}
                                </span>
                              )}
                              <span
                                className={`verdict-tag ${
                                  score.pass ? 'verdict-tag-pass' : 'verdict-tag-fail'
                                }`}
                              >
                                {score.pass ? 'Pass' : 'Fail'}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Reasoning Notes */}
      <div className="stage-section">
        <div className="section-heading-row">
          <h2 className="section-heading">Reasoning notes ({runThoughts.length})</h2>
          <span className="footer-note">Model thought summaries from planner, worker, and verifier</span>
        </div>

        {runThoughts.length === 0 ? (
          <p className="empty-note">Reasoning summaries appear here as each stage completes.</p>
        ) : (
          <div className="disclosure-list">
            {runThoughts.map((entry, idx) => (
              <details
                key={entry.id}
                className="disclosure-item"
                open={idx === runThoughts.length - 1}
              >
                <summary className="disclosure-summary">
                  <span className="disclosure-summary-left">
                    <span className="disclosure-chevron" aria-hidden="true">
                      ▸
                    </span>
                    <span className="thought-stage" style={{ marginBottom: 0 }}>
                      {entry.stage}
                      {entry.attempt > 0 ? ` (attempt ${entry.attempt})` : ''}
                    </span>
                  </span>
                </summary>
                <div className="disclosure-body">
                  <p className="thought-body">
                    {entry.summary.trim()
                      ? entry.summary
                      : 'No thought summary returned for this step.'}
                  </p>
                </div>
              </details>
            ))}
          </div>
        )}
      </div>

      <div className="stage-footer">
        <span className="footer-note">Progress updates automatically as each step finishes.</span>
        <div className="footer-actions">
          {task.status === 'failed' && (
            <button type="button" className="btn" onClick={onBackToPlan}>
              Back to plan
            </button>
          )}
          {(task.status === 'done' || runs.some((r) => r.outputText.length > 0)) && (
            <button type="button" className="btn btn-primary" onClick={onViewDeliver}>
              View deliverable
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
