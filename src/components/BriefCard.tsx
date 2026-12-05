import { useEffect, useState, type FormEvent } from 'react';
import type { BriefDetails, CheckType, RubricItem, TaskRecord } from '../types';

const KNOWN_CODE_CHECKS = [
  'exam_dates_match_ntumods',
  'no_study_after_exam',
  'hours_within_budget',
  'all_modules_covered',
];

interface BriefCardProps {
  task: TaskRecord;
  submitting: boolean;
  onConfirm: (brief: BriefDetails, rubric: RubricItem[]) => Promise<void>;
  onViewPlan: () => void;
  onStartNew: () => void;
}

export function BriefCard({
  task,
  submitting,
  onConfirm,
  onViewPlan,
  onStartNew,
}: BriefCardProps) {
  const [brief, setBrief] = useState<BriefDetails>(task.brief);
  const [rubric, setRubric] = useState<RubricItem[]>(task.rubric);

  const syncKey = JSON.stringify({ id: task.id, brief: task.brief, rubric: task.rubric });
  useEffect(() => {
    setBrief({
      objective: task.brief.objective,
      deliverable: task.brief.deliverable,
      audience: task.brief.audience,
      constraints: [...task.brief.constraints],
    });
    setRubric(
      task.rubric.map((row) => ({
        ...row,
        check: { ...row.check },
      })),
    );
  }, [syncKey]);

  const isConfirmed =
    task.status === 'confirmed' ||
    task.status === 'planned' ||
    task.status === 'running' ||
    task.status === 'verifying' ||
    task.status === 'done' ||
    task.status === 'failed';

  function updateConstraint(index: number, value: string) {
    setBrief((prev) => {
      const next = [...prev.constraints];
      next[index] = value;
      return { ...prev, constraints: next };
    });
  }

  function addConstraint() {
    setBrief((prev) => ({ ...prev, constraints: [...prev.constraints, ''] }));
  }

  function removeConstraint(index: number) {
    setBrief((prev) => ({
      ...prev,
      constraints: prev.constraints.filter((_, i) => i !== index),
    }));
  }

  function updateRubricRow(index: number, updater: (row: RubricItem) => RubricItem) {
    setRubric((prev) => prev.map((row, i) => (i === index ? updater(row) : row)));
  }

  function addRubricRow() {
    setRubric((prev) => {
      const nextNum = prev.length + 1;
      return [
        ...prev,
        {
          id: `r${nextNum}`,
          criterion: '',
          weight: 1,
          check: { type: 'llm', fn: null },
        },
      ];
    });
  }

  function removeRubricRow(index: number) {
    setRubric((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleConfirm(e: FormEvent) {
    e.preventDefault();
    if (isConfirmed || submitting) return;
    await onConfirm(brief, rubric);
  }

  return (
    <section
      className={`stage-sheet${isConfirmed ? ' stage-sheet-confirmed' : ''}`}
      aria-labelledby="brief-heading"
    >
      <div className="stage-header">
        <div>
          <h2 id="brief-heading" className="stage-title">
            Specification brief
          </h2>
          <p className="stage-subtitle">
            Edit any field or rubric criterion before confirming. Every criterion shows whether it
            will be checked by deterministic code or by the verifier model.
          </p>
        </div>
        <span className={`status-badge${isConfirmed ? ' status-badge-confirmed' : ''}`}>
          {isConfirmed ? 'Confirmed' : 'Draft'}
        </span>
      </div>

      {submitting && (
        <div className="progress-bar" role="status" aria-label="Confirming brief">
          <div className="progress-bar-fill" />
        </div>
      )}

      {task.assessmentDetected && (
        <div className="banner banner-warning" role="note">
          Assessment notice: this request appears related to a graded assessment. Keep the
          deliverable focused on planning, guidance, or study structure.
        </div>
      )}

      {isConfirmed && (
        <div className="banner banner-confirmed" role="status">
          {task.plan
            ? 'Brief confirmed and execution plan generated. Review the plan before running.'
            : 'Brief confirmed and saved.'}
        </div>
      )}

      <form onSubmit={(e) => void handleConfirm(e)}>
        <div className="brief-grid">
          <div className="brief-field-full">
            <label htmlFor="brief-objective" className="field-label">
              Objective
            </label>
            <textarea
              id="brief-objective"
              className="textarea-control textarea-compact"
              value={brief.objective}
              readOnly={isConfirmed}
              disabled={submitting}
              onChange={(e) => setBrief((prev) => ({ ...prev, objective: e.target.value }))}
            />
          </div>

          <div>
            <label htmlFor="brief-deliverable" className="field-label">
              Deliverable
            </label>
            <input
              id="brief-deliverable"
              type="text"
              className="input-control"
              value={brief.deliverable}
              readOnly={isConfirmed}
              disabled={submitting}
              onChange={(e) => setBrief((prev) => ({ ...prev, deliverable: e.target.value }))}
            />
          </div>

          <div>
            <label htmlFor="brief-audience" className="field-label">
              Audience
            </label>
            <input
              id="brief-audience"
              type="text"
              className="input-control"
              value={brief.audience}
              readOnly={isConfirmed}
              disabled={submitting}
              onChange={(e) => setBrief((prev) => ({ ...prev, audience: e.target.value }))}
            />
          </div>
        </div>

        <div className="constraints-block">
          <div className="section-heading-row">
            <h3 className="section-heading">Constraints</h3>
            {!isConfirmed && (
              <button
                type="button"
                className="btn btn-small"
                disabled={submitting}
                onClick={addConstraint}
              >
                Add constraint
              </button>
            )}
          </div>

          {brief.constraints.length === 0 ? (
            <p className="empty-note">No constraints listed yet.</p>
          ) : (
            <div className="constraint-list">
              {brief.constraints.map((constraint, idx) => (
                <div key={`constraint-${idx}`} className="constraint-row">
                  <input
                    type="text"
                    className="input-control"
                    aria-label={`Constraint ${idx + 1}`}
                    value={constraint}
                    readOnly={isConfirmed}
                    disabled={submitting}
                    onChange={(e) => updateConstraint(idx, e.target.value)}
                  />
                  {!isConfirmed && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      disabled={submitting}
                      aria-label={`Remove constraint ${idx + 1}`}
                      onClick={() => removeConstraint(idx)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rubric-block">
          <div className="section-heading-row">
            <h3 className="section-heading">Verification rubric</h3>
            {!isConfirmed && (
              <button
                type="button"
                className="btn btn-small"
                disabled={submitting}
                onClick={addRubricRow}
              >
                Add criterion
              </button>
            )}
          </div>

          <div className="rubric-legend">
            <span>
              <span className="check-pill check-pill-code">code</span> checked by a pure function in
              the checks registry
            </span>
            <span>
              <span className="check-pill check-pill-llm">llm</span> scored by a fresh verifier with
              an exact quote
            </span>
          </div>

          <datalist id="known-code-checks">
            {KNOWN_CODE_CHECKS.map((fn) => (
              <option key={fn} value={fn} />
            ))}
          </datalist>

          {rubric.length === 0 ? (
            <p className="empty-note">No rubric criteria defined.</p>
          ) : (
            <div className="rubric-list">
              {rubric.map((row, idx) => (
                <div key={`${row.id}-${idx}`} className="rubric-row">
                  <div className="rubric-row-top">
                    <span className="rubric-id">{row.id}</span>
                    <input
                      type="text"
                      className="input-control"
                      aria-label={`Criterion ${row.id}`}
                      placeholder="Testable requirement..."
                      value={row.criterion}
                      readOnly={isConfirmed}
                      disabled={submitting}
                      onChange={(e) =>
                        updateRubricRow(idx, (cur) => ({ ...cur, criterion: e.target.value }))
                      }
                    />
                    <span
                      className={`check-pill ${
                        row.check.type === 'code' ? 'check-pill-code' : 'check-pill-llm'
                      }`}
                    >
                      {row.check.type}
                    </span>
                  </div>

                  <div className="rubric-row-meta">
                    <label className="rubric-weight-wrap">
                      <span>Check</span>
                      <select
                        className="select-control rubric-type-select"
                        value={row.check.type}
                        disabled={isConfirmed || submitting}
                        onChange={(e) => {
                          const nextType = e.target.value as CheckType;
                          updateRubricRow(idx, (cur) => ({
                            ...cur,
                            check: {
                              type: nextType,
                              fn: nextType === 'code' ? (cur.check.fn ?? '') : null,
                            },
                          }));
                        }}
                      >
                        <option value="code">code</option>
                        <option value="llm">llm</option>
                      </select>
                    </label>

                    {row.check.type === 'code' ? (
                      <input
                        type="text"
                        list="known-code-checks"
                        className="input-control rubric-fn-input"
                        aria-label={`Check function for ${row.id}`}
                        placeholder="check_function_name"
                        value={row.check.fn ?? ''}
                        readOnly={isConfirmed}
                        disabled={submitting}
                        onChange={(e) =>
                          updateRubricRow(idx, (cur) => ({
                            ...cur,
                            check: { type: 'code', fn: e.target.value },
                          }))
                        }
                      />
                    ) : (
                      <span className="footer-note">Verified with evidence quote</span>
                    )}

                    <label className="rubric-weight-wrap">
                      <span>Weight</span>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        className="input-control rubric-weight-input"
                        value={row.weight}
                        readOnly={isConfirmed}
                        disabled={submitting}
                        onChange={(e) => {
                          const parsed = Number(e.target.value);
                          updateRubricRow(idx, (cur) => ({
                            ...cur,
                            weight: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
                          }));
                        }}
                      />
                    </label>

                    {!isConfirmed && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-small"
                        disabled={submitting}
                        onClick={() => removeRubricRow(idx)}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="stage-footer">
          <span className="footer-note">
            {isConfirmed
              ? 'Brief locked. Proceed to the execution plan or start a new brief.'
              : 'Nothing runs until you confirm. Confirming generates the execution plan.'}
          </span>
          <div className="footer-actions">
            {isConfirmed ? (
              <>
                <button type="button" className="btn" onClick={onStartNew}>
                  Start new brief
                </button>
                {task.plan && (
                  <button type="button" className="btn btn-primary" onClick={onViewPlan}>
                    Review execution plan →
                  </button>
                )}
              </>
            ) : (
              <button
                type="submit"
                className="btn btn-confirm"
                disabled={submitting || brief.objective.trim().length === 0}
              >
                {submitting ? 'Building plan...' : 'Confirm & build plan'}
              </button>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}
