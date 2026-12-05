import { useEffect, useState } from 'react';
import type { RunRecord, TaskRecord } from '../types';
import { ExamPlanView } from './ExamPlanView';
import { PromptDiffPanel } from './PromptDiffPanel';

interface DeliverPanelProps {
  task: TaskRecord;
  runs: RunRecord[];
  onViewTrace: () => void;
  onCompare: () => void;
  onStartNew: () => void;
}

function formatLatency(ms: number): string {
  if (!ms || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export function DeliverPanel({
  task,
  runs,
  onViewTrace,
  onCompare,
  onStartNew,
}: DeliverPanelProps) {
  const [selectedAttempt, setSelectedAttempt] = useState<number>(0);
  const [copied, setCopied] = useState(false);

  const latestRun = runs.length > 0 ? runs[runs.length - 1] : null;
  useEffect(() => {
    if (latestRun) {
      setSelectedAttempt(latestRun.attempt);
    }
  }, [task.id, latestRun?.attempt]);

  const activeRun: RunRecord | null =
    runs.find((r) => r.attempt === selectedAttempt) ?? latestRun;

  if (!activeRun) {
    return (
      <section className="stage-sheet" aria-labelledby="deliver-heading">
        <div className="stage-header">
          <div>
            <h1 id="deliver-heading" className="stage-title">
              Deliverable
            </h1>
            <p className="stage-subtitle">Run the plan first to generate a verified deliverable.</p>
          </div>
        </div>
      </section>
    );
  }

  const rubricById = new Map(task.rubric.map((r) => [r.id, r]));
  const totalCriteria = activeRun.scores.length;
  const passedCriteria = activeRun.scores.filter((s) => s.pass).length;
  const totalWeight = activeRun.scores.reduce(
    (sum, s) => sum + (rubricById.get(s.id)?.weight ?? 1),
    0,
  );
  const passedWeight = activeRun.scores.reduce(
    (sum, s) => sum + (s.pass ? (rubricById.get(s.id)?.weight ?? 1) : 0),
    0,
  );
  const weightedPct = totalWeight > 0 ? Math.round((passedWeight / totalWeight) * 100) : 0;
  const detCodeChecks = activeRun.codeChecks.filter((c) => c.fn !== 'quotes_exist');
  const quoteChecks = activeRun.codeChecks.filter((c) => c.fn === 'quotes_exist');
  const detCodePassed = detCodeChecks.filter((c) => c.pass).length;
  const validQuotes = quoteChecks.filter((c) => c.pass).length;
  const allPassed = activeRun.overall === 'pass';

  const totalRunLatency = runs.reduce((sum, r) => sum + r.latencyMs, 0);

  async function handleCopy() {
    if (!activeRun?.outputText) return;
    try {
      await navigator.clipboard.writeText(activeRun.outputText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  function handleDownload() {
    if (!activeRun?.outputText) return;
    const isJson = task.plan?.output_format.toLowerCase().startsWith('json');
    const ext = isJson ? 'json' : 'md';
    const mime = isJson ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8';
    const blob = new Blob([activeRun.outputText], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `brief-${task.id}-attempt-${activeRun.attempt}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section
      className={`stage-sheet${allPassed ? ' stage-sheet-confirmed' : ''}`}
      aria-labelledby="deliver-heading"
    >
      <div className="stage-header">
        <div>
          <h1 id="deliver-heading" className="stage-title">
            {task.title || 'Deliverable'}
          </h1>
          <p className="stage-subtitle">
            {allPassed
              ? `Verified in an independent session on attempt ${activeRun.attempt}. Every evidence quote matched verbatim.`
              : task.revisionLimitReached
                ? `Showing final attempt (${activeRun.attempt} of ${runs.length}) after reaching the 2-revision limit.`
                : `Inspecting attempt ${activeRun.attempt} of ${runs.length}.`}
          </p>
        </div>
        <span
          className={`status-badge${allPassed ? ' status-badge-confirmed' : ' status-badge-warn'}`}
        >
          {passedCriteria}/{totalCriteria} passed ({weightedPct}%)
        </span>
      </div>

      {/* Compact Verification Summary Strip */}
      <div className="deliver-summary-strip">
        <div className="deliver-kpi">
          <span className="plan-kv-label">Verdict</span>
          <span className={`deliver-kpi-value ${allPassed ? 'text-pass' : 'text-warn'}`}>
            {allPassed ? 'Passed' : 'Needs revision'}
          </span>
        </div>
        {detCodeChecks.length > 0 ? (
          <div className="deliver-kpi">
            <span className="plan-kv-label">Code checks</span>
            <span
              className={`deliver-kpi-value ${detCodePassed === detCodeChecks.length ? 'text-pass' : 'text-warn'}`}
            >
              {detCodePassed}/{detCodeChecks.length} passed
            </span>
          </div>
        ) : (
          <div className="deliver-kpi">
            <span className="plan-kv-label">Evidence quotes</span>
            <span className="deliver-kpi-value">
              {validQuotes}/{quoteChecks.length} verbatim
            </span>
          </div>
        )}
        <div className="deliver-kpi">
          <span className="plan-kv-label">Attempts</span>
          <span className="deliver-kpi-value">
            {runs.length} ({Math.max(0, runs.length - 1)} rev)
          </span>
        </div>
        <div className="deliver-kpi">
          <span className="plan-kv-label">Cost and time</span>
          <span className="deliver-kpi-value">
            ${task.usage.costUsd.toFixed(4)} / {formatLatency(totalRunLatency)}
          </span>
        </div>
      </div>

      {/* Attempt Selector if revisions occurred */}
      {runs.length > 1 && (
        <div style={{ marginBottom: '1.25rem' }}>
          <div className="segmented-control" role="tablist" aria-label="Select run attempt">
            {runs.map((run) => (
              <button
                key={run.id}
                type="button"
                role="tab"
                aria-selected={run.attempt === activeRun.attempt}
                aria-controls="deliver-attempt-panel"
                className="segmented-btn"
                onClick={() => setSelectedAttempt(run.attempt)}
              >
                Attempt {run.attempt} ({run.overall === 'pass' ? 'passed' : (run.overall ?? run.status)})
              </button>
            ))}
          </div>
        </div>
      )}

      <div id="deliver-attempt-panel" role="tabpanel">
        {/* Deliverable First */}
        <div className="stage-section">
          <div className="section-heading-row">
            <h2 className="section-heading">Deliverable</h2>
            <div className="footer-actions">
              <button
                type="button"
                className="btn btn-small btn-copy-fixed"
                onClick={() => void handleCopy()}
              >
                <span className="btn-label-swap">{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button type="button" className="btn btn-small" onClick={handleDownload}>
                Download
              </button>
            </div>
          </div>
          <ExamPlanView outputText={activeRun.outputText} />
        </div>

        {/* Detailed Rubric Scorecard */}
        <div className="stage-section">
          <div className="section-heading-row">
            <h2 className="section-heading">Verification scorecard</h2>
            <span className="footer-note">
              {detCodeChecks.length > 0
                ? `${detCodePassed}/${detCodeChecks.length} code checks, ${validQuotes}/${quoteChecks.length} quotes verified`
                : 'Every evidence quote is verified verbatim against the output'}
            </span>
          </div>

          <div className="scorecard-list">
            {activeRun.scores.map((score) => {
              const rubricRow = rubricById.get(score.id);
              const isCodeCheck =
                score.checkType === 'code' ||
                Boolean(score.checkFn) ||
                rubricRow?.check.type === 'code';
              const checkFnName = score.checkFn ?? rubricRow?.check.fn ?? null;
              return (
                <div
                  key={score.id}
                  className={`scorecard-row${score.pass ? '' : ' scorecard-row-fail'}`}
                >
                  <div className="scorecard-row-top">
                    <div className="scorecard-criterion-wrap">
                      <span className="rubric-id">{score.id}</span>
                      <div className="scorecard-criterion">
                        {rubricRow?.criterion ?? `Criterion ${score.id}`}
                      </div>
                    </div>
                    <div className="scorecard-badges">
                      <span className="meta-tag">w={rubricRow?.weight ?? 1}</span>
                      {isCodeCheck ? (
                        <span
                          className={`check-pill ${score.pass ? 'check-pill-code' : 'verdict-tag-fail'}`}
                        >
                          {checkFnName ?? 'code check'}
                        </span>
                      ) : (
                        <span
                          className={`verdict-tag ${
                            score.quoteValid === false ? 'verdict-tag-fail' : 'verdict-tag-pass'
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

                  <blockquote className="scorecard-quote">
                    {score.evidence
                      ? isCodeCheck
                        ? score.evidence
                        : `“${score.evidence}”`
                      : 'No evidence quote returned.'}
                  </blockquote>

                  {score.fix && (
                    <div className="scorecard-fix">
                      <strong>Fix note:</strong> {score.fix}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Your prompt vs. Brief's prompt */}
        <div className="stage-section">
          <PromptDiffPanel task={task} activeRun={activeRun} />
        </div>
      </div>

      <div className="stage-footer">
        <span className="footer-note">
          Attempt {activeRun.attempt}: {activeRun.tokens.in.toLocaleString()} in,{' '}
          {activeRun.tokens.out.toLocaleString()} out (${activeRun.costUsd.toFixed(4)},{' '}
          {formatLatency(activeRun.latencyMs)})
        </span>
        <div className="footer-actions">
          <button type="button" className="btn" onClick={onViewTrace}>
            View run trace
          </button>
          <button type="button" className="btn btn-primary" onClick={onCompare}>
            Compare blind (A vs. B)
          </button>
          <button type="button" className="btn btn-ghost" onClick={onStartNew}>
            New brief
          </button>
        </div>
      </div>
    </section>
  );
}
