import { useState } from 'react';
import type {
  ComparePublicSlot,
  CompareSlotMetrics,
  CompareVariant,
  RunRecord,
  TaskRecord,
} from '../types';
import { ExamPlanView } from './ExamPlanView';
import { PromptDiffPanel } from './PromptDiffPanel';

interface ComparePanelProps {
  task: TaskRecord;
  runs: RunRecord[];
  busy: boolean;
  onStartCompare: (includeTools: boolean) => Promise<void>;
  onReveal: () => Promise<void>;
  onViewDeliver: () => void;
  onStartNew: () => void;
}

function formatLatency(ms: number): string {
  if (!ms || ms <= 0) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.0000';
  return `$${usd.toFixed(4)}`;
}

function formatDecisionScoreTone(score: number): string {
  if (score >= 2.25) return 'decision-score-high';
  if (score >= 1.5) return 'decision-score-mid';
  return 'decision-score-low';
}

function computeAvgDecisionsStats(
  slot: ComparePublicSlot,
): { avgScore: number; avgConf: number; count: number } | null {
  const scored = slot.scores.filter((s) => typeof s.decisionScore === 'number');
  if (scored.length === 0) return null;
  const avgScore = scored.reduce((acc, s) => acc + (s.decisionScore ?? 0), 0) / scored.length;
  const avgConf = scored.reduce((acc, s) => acc + (s.decisionConfidence ?? 0), 0) / scored.length;
  return { avgScore, avgConf, count: scored.length };
}

function variantDisplayName(variant: CompareVariant): string {
  return variant === 'brief' ? 'Brief workflow' : 'Raw prompt baseline';
}

function formatRevealedWinner(
  winner: 'A' | 'B' | 'tie' | null,
  mapping: { A: CompareVariant; B: CompareVariant },
): string {
  if (winner === 'A') return `Output A (${variantDisplayName(mapping.A)})`;
  if (winner === 'B') return `Output B (${variantDisplayName(mapping.B)})`;
  return 'Tie';
}

function renderSlotCard(
  slot: ComparePublicSlot,
  revealedVariant: CompareVariant | null,
  metrics: CompareSlotMetrics | null,
  isWinner: boolean,
) {
  const cardClasses = ['compare-specimen'];
  if (revealedVariant === 'brief') cardClasses.push('compare-specimen-brief');

  return (
    <article className={cardClasses.join(' ')} aria-label={`Specimen ${slot.label}`}>
      <header className="compare-specimen-head">
        <div className="compare-specimen-id-group">
          <span className="compare-slot-letter">{slot.label}</span>
          <div>
            <h3 className="compare-specimen-title">
              {revealedVariant ? variantDisplayName(revealedVariant) : `Output ${slot.label}`}
            </h3>
            <span className="compare-specimen-sub">
              {revealedVariant
                ? `Slot ${slot.label}, ${metrics?.model ?? ''} (${metrics?.thinking ?? ''})`
                : 'Identity sealed until reveal'}
            </span>
          </div>
        </div>
        <div className="compare-specimen-badges">
          {revealedVariant && (
            <span
              className={`compare-identity-pill ${
                revealedVariant === 'brief'
                  ? 'compare-identity-brief'
                  : 'compare-identity-baseline'
              }`}
            >
              {revealedVariant === 'brief' ? 'Brief' : 'Baseline'}
            </span>
          )}
          <span
            className={`status-badge${
              slot.passedCount === slot.totalCount && slot.totalCount > 0
                ? ' status-badge-confirmed'
                : isWinner
                  ? ' status-badge-warn'
                  : ''
            }`}
          >
            {slot.passedCount}/{slot.totalCount} ({slot.weightedPct}%)
          </span>
        </div>
      </header>

      <ExamPlanView outputText={slot.outputText} compact />

      <footer className="compare-specimen-foot">
        {revealedVariant && metrics ? (
          <dl className="compare-slot-telemetry">
            <div>
              <dt>Tokens (in / out)</dt>
              <dd>
                {metrics.tokensIn.toLocaleString()} / {metrics.tokensOut.toLocaleString()}
              </dd>
            </div>
            <div>
              <dt>Cost</dt>
              <dd>{formatUsd(metrics.costUsd)}</dd>
            </div>
            <div>
              <dt>Time</dt>
              <dd>{formatLatency(metrics.latencyMs)}</dd>
            </div>
          </dl>
        ) : (
          <span className="compare-sealed-note">
            Tokens, cost, and time stay sealed until Reveal so they do not give away A vs. B.
          </span>
        )}
      </footer>
    </article>
  );
}

export function ComparePanel({
  task,
  runs,
  busy,
  onStartCompare,
  onReveal,
  onViewDeliver,
  onStartNew,
}: ComparePanelProps) {
  const comparison = task.comparison;
  const [includeTools, setIncludeTools] = useState<boolean>(comparison?.includeTools ?? true);
  const [revealing, setRevealing] = useState(false);

  const latestLayerRun = runs.length > 0 ? runs[runs.length - 1] : null;
  const hasDeliverable = Boolean(latestLayerRun && latestLayerRun.outputText.trim().length > 0);
  const planTools = (task.plan?.tools ?? [])
    .filter((t) => t.enabled !== false)
    .map((t) => t.name);

  const isRunning =
    comparison?.status === 'running_baseline' || comparison?.status === 'grading';
  const isReady = comparison?.status === 'ready';
  const isRevealed = comparison?.status === 'revealed' && Boolean(comparison.revealed);

  const rubricById = new Map(task.rubric.map((r) => [r.id, r]));

  async function handleRevealClick() {
    setRevealing(true);
    try {
      await onReveal();
    } finally {
      setRevealing(false);
    }
  }

  let briefSlot: ComparePublicSlot | null = null;
  let baselineSlot: ComparePublicSlot | null = null;
  let briefMetrics: CompareSlotMetrics | null = null;
  let baselineMetrics: CompareSlotMetrics | null = null;

  if (isRevealed && comparison?.revealed && comparison.slotA && comparison.slotB) {
    const briefIsA = comparison.revealed.mapping.A === 'brief';
    briefSlot = briefIsA ? comparison.slotA : comparison.slotB;
    baselineSlot = briefIsA ? comparison.slotB : comparison.slotA;
    briefMetrics = briefIsA ? comparison.revealed.metrics.A : comparison.revealed.metrics.B;
    baselineMetrics = briefIsA ? comparison.revealed.metrics.B : comparison.revealed.metrics.A;
  }

  const scoreIds =
    comparison?.slotA && comparison?.slotB
      ? Array.from(
          new Set([
            ...task.rubric.map((r) => r.id),
            ...comparison.slotA.scores.map((s) => s.id),
            ...comparison.slotB.scores.map((s) => s.id),
          ]),
        )
      : [];

  const scoreMapA = new Map((comparison?.slotA?.scores ?? []).map((s) => [s.id, s]));
  const scoreMapB = new Map((comparison?.slotB?.scores ?? []).map((s) => [s.id, s]));

  const statusBadgeText = !comparison
    ? 'Not run'
    : comparison.status === 'running_baseline'
      ? 'Running baseline'
      : comparison.status === 'grading'
        ? 'Blind grading'
        : comparison.status === 'ready'
          ? 'Scores ready'
          : comparison.status === 'revealed'
            ? 'Revealed'
            : 'Failed';

  return (
    <section
      className={`stage-sheet${isRevealed ? ' stage-sheet-confirmed' : ''}`}
      aria-labelledby="compare-heading"
    >
      <div className="stage-header">
        <div>
          <h1 id="compare-heading" className="stage-title">
            Blind comparison (A vs. B)
          </h1>
          <p className="stage-subtitle">
            Baseline runs your original raw prompt on the same worker model, thinking level, and
            tools — with no brief, skills, or verification loop. A fresh grader scores A and B in
            random order and ignores length.
          </p>
        </div>
        <span
          className={`status-badge${
            isRevealed
              ? ' status-badge-confirmed'
              : comparison?.status === 'failed'
                ? ' status-badge-failed'
                : isReady
                  ? ' status-badge-warn'
                  : ''
          }`}
        >
          {statusBadgeText}
        </span>
      </div>

      {!hasDeliverable && (
        <div className="banner banner-warning">
          Complete a Brief run first so there is a verified deliverable to compare against the raw
          prompt baseline.
        </div>
      )}

      {comparison?.status === 'failed' && comparison.errorMessage && (
        <div className="banner banner-error" role="alert">
          Comparison failed: {comparison.errorMessage}
        </div>
      )}

      {comparison?.graderFallbackError && (
        <div className="banner banner-warning" role="note">
          Calibrated grader fell back to {comparison.graderModel}: {comparison.graderFallbackError}
        </div>
      )}

      {/* Launch / Configuration Control Bar */}
      <div className="compare-controls-bar">
        <div className="compare-controls-meta">
          <div className="compare-raw-preview">
            <span className="compare-raw-label">Baseline raw prompt</span>
            <span className="compare-raw-text">&ldquo;{task.request}&rdquo;</span>
          </div>
          <label className="compare-tool-toggle">
            <input
              type="checkbox"
              checked={includeTools}
              disabled={busy || isRunning}
              onChange={(e) => setIncludeTools(e.target.checked)}
            />
            <span>
              Give baseline the same tools
              {planTools.length > 0 ? ` (${planTools.join(', ')})` : ' (none active in plan)'}
            </span>
          </label>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          disabled={!hasDeliverable || busy || isRunning}
          onClick={() => void onStartCompare(includeTools)}
        >
          {isRunning
            ? comparison?.status === 'grading'
              ? 'Blind grader scoring...'
              : 'Running baseline...'
            : comparison
              ? 'Re-run blind comparison'
              : 'Run blind comparison'}
        </button>
      </div>

      {/* Live Progress Track */}
      {isRunning && comparison && (
        <div className="compare-progress-panel" role="status" aria-live="polite">
          <div className="progress-bar">
            <div className="progress-bar-fill" />
          </div>
          <ol className="compare-step-track">
            <li
              className={`compare-step-item ${
                comparison.status === 'running_baseline'
                  ? 'compare-step-active'
                  : 'compare-step-done'
              }`}
            >
              <span
                className={`checklist-mark ${
                  comparison.status === 'running_baseline'
                    ? 'checklist-mark-doing'
                    : 'checklist-mark-done'
                }`}
                aria-hidden="true"
              >
                {comparison.status === 'running_baseline' ? '…' : '✓'}
              </span>
              <div>
                <div className="compare-step-title">
                  Run raw-prompt baseline ({comparison.baselineModel}, {comparison.baselineThinking})
                </div>
                <div className="compare-step-detail">
                  {comparison.status === 'running_baseline'
                    ? `Sending only your raw prompt${comparison.baselineTools.length > 0 ? ` with ${comparison.baselineTools.join(', ')}` : ' without tools'}...`
                    : 'Baseline output captured.'}
                </div>
              </div>
            </li>
            <li
              className={`compare-step-item ${
                comparison.status === 'grading' ? 'compare-step-active' : ''
              }`}
            >
              <span
                className={`checklist-mark ${
                  comparison.status === 'grading' ? 'checklist-mark-doing' : ''
                }`}
                aria-hidden="true"
              >
                {comparison.status === 'grading' ? '…' : '2'}
              </span>
              <div>
                <div className="compare-step-title">
                  Score A and B blindly ({comparison.graderModel})
                </div>
                <div className="compare-step-detail">
                  {comparison.status === 'grading'
                    ? 'Randomizing A/B order on the server, running code checks, and scoring each output independently...'
                    : 'Waiting for baseline output.'}
                </div>
              </div>
            </li>
          </ol>
        </div>
      )}

      {/* Side-by-side Spread: A and B */}
      {comparison && comparison.slotA && comparison.slotB && !isRunning && (
        <>
          <div className="stage-section">
            <div className="section-heading-row">
              <h2 className="section-heading">Side-by-side outputs</h2>
              <span className="footer-note">
                {isRevealed
                  ? 'Blind seal opened — identities and resource usage shown below'
                  : 'Randomized order stored on the server; inspect both before revealing'}
              </span>
            </div>

            <div className="compare-spread">
              {renderSlotCard(
                comparison.slotA,
                isRevealed && comparison.revealed ? comparison.revealed.mapping.A : null,
                isRevealed && comparison.revealed ? comparison.revealed.metrics.A : null,
                comparison.winner === 'A',
              )}
              {renderSlotCard(
                comparison.slotB,
                isRevealed && comparison.revealed ? comparison.revealed.mapping.B : null,
                isRevealed && comparison.revealed ? comparison.revealed.metrics.B : null,
                comparison.winner === 'B',
              )}
            </div>
          </div>

          {/* Blind Rubric Scorecard Matrix */}
          <div className="stage-section">
            <div className="section-heading-row">
              <div>
                <h2 className="section-heading">Blind rubric scorecard</h2>
                <p className="compare-section-note">
                  {comparison.graderSource === 'decisions'
                    ? `Scored independently by ${comparison.graderModel} on a 0–3 scale with calibrated confidence, alongside deterministic code checks.`
                    : `Graded by ${comparison.graderModel} in a fresh session (ignoring length), with verbatim evidence quotes verified on both outputs.`}
                </p>
              </div>
              <span className="meta-tag">
                {comparison.winner === 'A'
                  ? 'Output A ahead'
                  : comparison.winner === 'B'
                    ? 'Output B ahead'
                    : 'Tie on rubric'}
              </span>
            </div>

            {comparison.rationale && (
              <div className="compare-rationale-box">
                <span className="compare-rationale-label">Grader summary</span>
                <p className="compare-rationale-text">{comparison.rationale}</p>
              </div>
            )}

            <div className="compare-matrix" role="table" aria-label="Blind rubric comparison">
              <div role="rowgroup">
                <div className="compare-matrix-head" role="row">
                  <div role="columnheader">Rubric criterion</div>
                  <div role="columnheader">
                    {isRevealed && comparison.revealed
                      ? `Output A (${variantDisplayName(comparison.revealed.mapping.A)})`
                      : 'Output A'}
                    <span className="compare-col-score">
                      {comparison.slotA.passedCount}/{comparison.slotA.totalCount} (
                      {comparison.slotA.weightedPct}%)
                    </span>
                  </div>
                  <div role="columnheader">
                    {isRevealed && comparison.revealed
                      ? `Output B (${variantDisplayName(comparison.revealed.mapping.B)})`
                      : 'Output B'}
                    <span className="compare-col-score">
                      {comparison.slotB.passedCount}/{comparison.slotB.totalCount} (
                      {comparison.slotB.weightedPct}%)
                    </span>
                  </div>
                </div>
              </div>

              <div role="rowgroup">
                {scoreIds.map((id) => {
                  const rubricRow = rubricById.get(id);
                  const sA = scoreMapA.get(id);
                  const sB = scoreMapB.get(id);

                  return (
                    <div key={id} className="compare-matrix-row" role="row">
                      <div className="compare-matrix-criterion" role="cell">
                        <div className="compare-criterion-top">
                          <span className="rubric-id">{id}</span>
                          <span className="meta-tag">w={rubricRow?.weight ?? 1}</span>
                        </div>
                        <div className="compare-criterion-text">
                          {rubricRow?.criterion ?? `Criterion ${id}`}
                        </div>
                      </div>

                      {[
                        { label: 'A', score: sA },
                        { label: 'B', score: sB },
                      ].map(({ label, score }) => {
                        const isCodeCheck =
                          score?.checkType === 'code' ||
                          Boolean(score?.checkFn) ||
                          rubricRow?.check.type === 'code';
                        const checkFnName = score?.checkFn ?? rubricRow?.check.fn ?? null;
                        const hasDecisionScore = typeof score?.decisionScore === 'number';
                        const decScore = score?.decisionScore ?? 0;
                        const decConfPct =
                          typeof score?.decisionConfidence === 'number'
                            ? Math.round(score.decisionConfidence * 100)
                            : null;
                        const decProbs = score?.decisionProbabilities;

                        return (
                          <div
                            key={label}
                            role="cell"
                            className={`compare-matrix-cell ${
                              score?.pass ? 'compare-cell-pass' : 'compare-cell-fail'
                            }`}
                          >
                            <div className="compare-cell-badges">
                              <span className="compare-mobile-slot">Output {label}</span>
                              <span
                                className={`verdict-tag ${
                                  score?.pass ? 'verdict-tag-pass' : 'verdict-tag-fail'
                                }`}
                              >
                                {score?.pass ? 'Pass' : 'Fail'}
                              </span>
                              {isCodeCheck && (
                                <span
                                  className={`check-pill ${
                                    score?.pass ? 'check-pill-code' : 'verdict-tag-fail'
                                  }`}
                                >
                                  {checkFnName ?? 'code check'}
                                </span>
                              )}
                              {hasDecisionScore ? (
                                <>
                                  <span
                                    className={`decision-score-pill ${formatDecisionScoreTone(decScore)}`}
                                  >
                                    {decScore.toFixed(2)}/3
                                    {score?.decisionLabel ? ` (${score.decisionLabel})` : ''}
                                  </span>
                                  {decConfPct !== null && (
                                    <span className="decision-conf-pill">{decConfPct}% conf</span>
                                  )}
                                </>
                              ) : !isCodeCheck ? (
                                score?.quoteValid === false ? (
                                  <span className="verdict-tag verdict-tag-fail">Quote missing</span>
                                ) : score?.quoteValid === true ? (
                                  <span className="verdict-tag verdict-tag-pass">
                                    Quote verified
                                  </span>
                                ) : (
                                  <span className="meta-tag">Omitted</span>
                                )
                              ) : null}
                            </div>
                            {decProbs && (
                              <div className="decision-prob-strip" aria-label="Score distribution">
                                <span>Not met {Math.round((decProbs['0'] ?? 0) * 100)}%</span>
                                <span>Partly {Math.round((decProbs['1'] ?? 0) * 100)}%</span>
                                <span>Mostly {Math.round((decProbs['2'] ?? 0) * 100)}%</span>
                                <span>Fully {Math.round((decProbs['3'] ?? 0) * 100)}%</span>
                              </div>
                            )}
                            {score?.evidence ? (
                              <blockquote className="compare-cell-quote">
                                {isCodeCheck ? (
                                  score.evidence
                                ) : (
                                  <>&ldquo;{score.evidence}&rdquo;</>
                                )}
                              </blockquote>
                            ) : !hasDecisionScore ? (
                              <div className="compare-cell-empty">No verbatim quote cited.</div>
                            ) : null}
                            {score?.fix && <div className="compare-cell-fix">{score.fix}</div>}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Reveal Gate */}
          {isReady && !isRevealed && (
            <div className="compare-reveal-gate">
              <div>
                <h2 className="compare-reveal-title">Ready to reveal A and B?</h2>
                <p className="compare-reveal-copy">
                  The random mapping is stored on the server only. Revealing unlocks which output
                  was Brief vs. the raw baseline, along with real tokens, cost, and time for each.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-confirm compare-reveal-btn"
                disabled={revealing || busy}
                onClick={() => void handleRevealClick()}
              >
                {revealing ? 'Unlocking...' : 'Reveal which is which'}
              </button>
            </div>
          )}

          {/* Post-Reveal Honest Ledger & Verdicts */}
          {isRevealed && briefSlot && baselineSlot && briefMetrics && baselineMetrics && (
            <div className="compare-reveal-panel">
              <div className="compare-reveal-banner">
                <div>
                  <h2 className="compare-reveal-banner-title">
                    Output {briefSlot.label} was Brief workflow, Output {baselineSlot.label} was the
                    raw prompt baseline
                  </h2>
                  <p className="compare-reveal-banner-sub">
                    Brief spends more tokens because it plans, verifies in a fresh session, and
                    revises on failure — here are the real tokens, cost, and wall time for both.
                  </p>
                </div>
                <span className="status-badge status-badge-confirmed">
                  Rubric delta:{' '}
                  {briefSlot.weightedPct - baselineSlot.weightedPct >= 0 ? '+' : ''}
                  {briefSlot.weightedPct - baselineSlot.weightedPct}%
                </span>
              </div>

              {comparison.revealed && (
                <div className="compare-verdicts-grid">
                  <div className="compare-verdict-card">
                    <div className="compare-verdict-head">
                      <span className="compare-verdict-label">Rubric winner</span>
                      <span
                        className={`compare-identity-pill ${
                          comparison.winner === 'A'
                            ? comparison.revealed.mapping.A === 'brief'
                              ? 'compare-identity-brief'
                              : 'compare-identity-baseline'
                            : comparison.winner === 'B'
                              ? comparison.revealed.mapping.B === 'brief'
                                ? 'compare-identity-brief'
                                : 'compare-identity-baseline'
                              : 'compare-identity-baseline'
                        }`}
                      >
                        {formatRevealedWinner(comparison.winner, comparison.revealed.mapping)}
                      </span>
                    </div>
                    <p className="compare-verdict-rationale">
                      {comparison.rationale || 'Judged against the confirmed brief rubric.'}
                    </p>
                  </div>

                  <div className="compare-verdict-card">
                    <div className="compare-verdict-head">
                      <span className="compare-verdict-label">Original-request winner</span>
                      <span
                        className={`compare-identity-pill ${
                          comparison.winner_request === 'A'
                            ? comparison.revealed.mapping.A === 'brief'
                              ? 'compare-identity-brief'
                              : 'compare-identity-baseline'
                            : comparison.winner_request === 'B'
                              ? comparison.revealed.mapping.B === 'brief'
                                ? 'compare-identity-brief'
                                : 'compare-identity-baseline'
                              : 'compare-identity-baseline'
                        }`}
                      >
                        {formatRevealedWinner(
                          comparison.winner_request,
                          comparison.revealed.mapping,
                        )}
                      </span>
                    </div>
                    <p className="compare-verdict-rationale">
                      {comparison.rationale_request ||
                        'Judged solely on how well each output serves the original raw request.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="compare-ledger-wrap">
                <table className="compare-ledger">
                  <thead>
                    <tr>
                      <th scope="col">Metric</th>
                      <th scope="col">Brief workflow (Slot {briefSlot.label})</th>
                      <th scope="col">Raw baseline (Slot {baselineSlot.label})</th>
                      <th scope="col">Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row">Rubric score</th>
                      <td className="ledger-num ledger-brief">
                        {briefSlot.passedCount}/{briefSlot.totalCount} ({briefSlot.weightedPct}%)
                      </td>
                      <td className="ledger-num">
                        {baselineSlot.passedCount}/{baselineSlot.totalCount} (
                        {baselineSlot.weightedPct}%)
                      </td>
                      <td className="ledger-num">
                        {briefSlot.weightedPct - baselineSlot.weightedPct >= 0 ? '+' : ''}
                        {briefSlot.weightedPct - baselineSlot.weightedPct}%
                      </td>
                    </tr>
                    {(() => {
                      const briefDet = briefSlot.codeChecks.filter((c) => c.fn !== 'quotes_exist');
                      const baseDet = baselineSlot.codeChecks.filter(
                        (c) => c.fn !== 'quotes_exist',
                      );
                      if (briefDet.length === 0 && baseDet.length === 0) return null;
                      const briefDetPass = briefDet.filter((c) => c.pass).length;
                      const baseDetPass = baseDet.filter((c) => c.pass).length;
                      const delta = briefDetPass - baseDetPass;
                      return (
                        <tr>
                          <th scope="row">Code checks</th>
                          <td className="ledger-num ledger-brief">
                            {briefDetPass}/{briefDet.length} passed
                          </td>
                          <td className="ledger-num">
                            {baseDetPass}/{baseDet.length} passed
                          </td>
                          <td className="ledger-num">
                            {delta >= 0 ? '+' : ''}
                            {delta}
                          </td>
                        </tr>
                      );
                    })()}
                    {(() => {
                      const briefDec = computeAvgDecisionsStats(briefSlot);
                      const baseDec = computeAvgDecisionsStats(baselineSlot);
                      if (!briefDec || !baseDec) return null;
                      const delta = briefDec.avgScore - baseDec.avgScore;
                      return (
                        <tr>
                          <th scope="row">Calibrated rubric avg</th>
                          <td className="ledger-num ledger-brief">
                            {briefDec.avgScore.toFixed(2)}/3
                            <span className="ledger-sub">
                              {Math.round(briefDec.avgConf * 100)}% avg confidence
                            </span>
                          </td>
                          <td className="ledger-num">
                            {baseDec.avgScore.toFixed(2)}/3
                            <span className="ledger-sub">
                              {Math.round(baseDec.avgConf * 100)}% avg confidence
                            </span>
                          </td>
                          <td className="ledger-num">
                            {delta >= 0 ? '+' : ''}
                            {delta.toFixed(2)}
                          </td>
                        </tr>
                      );
                    })()}
                    {(() => {
                      const briefQuotesTotal = briefSlot.codeChecks.filter(
                        (c) => c.fn === 'quotes_exist',
                      ).length;
                      const baseQuotesTotal = baselineSlot.codeChecks.filter(
                        (c) => c.fn === 'quotes_exist',
                      ).length;
                      if (briefQuotesTotal === 0 && baseQuotesTotal === 0) return null;
                      return (
                        <tr>
                          <th scope="row">Verbatim quotes</th>
                          <td className="ledger-num">
                            {briefSlot.validQuoteCount}/{briefQuotesTotal} valid
                          </td>
                          <td className="ledger-num">
                            {baselineSlot.validQuoteCount}/{baseQuotesTotal} valid
                          </td>
                          <td className="ledger-num">
                            {briefSlot.validQuoteCount - baselineSlot.validQuoteCount >= 0
                              ? '+'
                              : ''}
                            {briefSlot.validQuoteCount - baselineSlot.validQuoteCount}
                          </td>
                        </tr>
                      );
                    })()}
                    <tr>
                      <th scope="row">Tokens (in / out)</th>
                      <td className="ledger-num">
                        {briefMetrics.tokensIn.toLocaleString()} /{' '}
                        {briefMetrics.tokensOut.toLocaleString()}
                        {typeof briefMetrics.workerOnlyTokensIn === 'number' && (
                          <span className="ledger-sub">
                            worker only: {briefMetrics.workerOnlyTokensIn.toLocaleString()} /{' '}
                            {(briefMetrics.workerOnlyTokensOut ?? 0).toLocaleString()}
                          </span>
                        )}
                      </td>
                      <td className="ledger-num">
                        {baselineMetrics.tokensIn.toLocaleString()} /{' '}
                        {baselineMetrics.tokensOut.toLocaleString()}
                      </td>
                      <td className="ledger-num">
                        {briefMetrics.tokensIn +
                          briefMetrics.tokensOut -
                          (baselineMetrics.tokensIn + baselineMetrics.tokensOut) >=
                        0
                          ? '+'
                          : ''}
                        {(
                          briefMetrics.tokensIn +
                          briefMetrics.tokensOut -
                          (baselineMetrics.tokensIn + baselineMetrics.tokensOut)
                        ).toLocaleString()}{' '}
                        total
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">Cost (USD)</th>
                      <td className="ledger-num">
                        {formatUsd(briefMetrics.costUsd)}
                        {typeof briefMetrics.workerOnlyCostUsd === 'number' && (
                          <span className="ledger-sub">
                            worker only: {formatUsd(briefMetrics.workerOnlyCostUsd)}
                          </span>
                        )}
                      </td>
                      <td className="ledger-num">{formatUsd(baselineMetrics.costUsd)}</td>
                      <td className="ledger-num">
                        {briefMetrics.costUsd - baselineMetrics.costUsd >= 0 ? '+' : '-'}
                        {formatUsd(Math.abs(briefMetrics.costUsd - baselineMetrics.costUsd))}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">Wall time</th>
                      <td className="ledger-num">
                        {formatLatency(briefMetrics.latencyMs)}
                        <span className="ledger-sub">
                          {briefMetrics.attempts} attempt{briefMetrics.attempts === 1 ? '' : 's'}
                          {typeof briefMetrics.workerOnlyLatencyMs === 'number'
                            ? ` (worker ${formatLatency(briefMetrics.workerOnlyLatencyMs)})`
                            : ''}
                        </span>
                      </td>
                      <td className="ledger-num">
                        {formatLatency(baselineMetrics.latencyMs)}
                        <span className="ledger-sub">1 shot (no verification)</span>
                      </td>
                      <td className="ledger-num">
                        {briefMetrics.latencyMs - baselineMetrics.latencyMs >= 0 ? '+' : '-'}
                        {formatLatency(Math.abs(briefMetrics.latencyMs - baselineMetrics.latencyMs))}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row">Model and tools</th>
                      <td className="ledger-num">
                        {briefMetrics.model} ({briefMetrics.thinking})
                        <span className="ledger-sub">
                          {briefMetrics.toolCallCount} tool{' '}
                          {briefMetrics.toolCallCount === 1 ? 'call' : 'calls'}
                        </span>
                      </td>
                      <td className="ledger-num">
                        {baselineMetrics.model} ({baselineMetrics.thinking})
                        <span className="ledger-sub">
                          {baselineMetrics.toolCallCount} tool{' '}
                          {baselineMetrics.toolCallCount === 1 ? 'call' : 'calls'}
                        </span>
                      </td>
                      <td className="ledger-num">
                        {comparison.includeTools ? 'Same tools' : 'Tools off on baseline'}
                      </td>
                    </tr>
                  </tbody>
                </table>

                <p className="compare-grader-footnote">
                  Blind grader ({comparison.graderModel}, separate from both sides):{' '}
                  {comparison.graderTokensIn.toLocaleString()} in,{' '}
                  {comparison.graderTokensOut.toLocaleString()} out,{' '}
                  {formatUsd(comparison.graderCostUsd)}, {formatLatency(comparison.graderLatencyMs)}
                </p>
              </div>

              <div className="stage-section">
                <PromptDiffPanel
                  task={task}
                  activeRun={latestLayerRun}
                  heading="What made the difference: your prompt vs. Brief's prompt"
                />
              </div>
            </div>
          )}
        </>
      )}

      <div className="stage-footer">
        <span className="footer-note">
          Fair test: same {task.plan?.worker.model ?? 'worker model'} and thinking level for both
          sides.
        </span>
        <div className="footer-actions">
          <button type="button" className="btn" onClick={onViewDeliver}>
            Back to deliverable
          </button>
          <button type="button" className="btn btn-ghost" onClick={onStartNew}>
            New brief
          </button>
        </div>
      </div>
    </section>
  );
}
