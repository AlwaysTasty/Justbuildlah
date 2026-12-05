import { useEffect, useState, type FormEvent } from 'react';
import type { ClarifyingAnswer, TaskRecord } from '../types';

interface ClarifyPanelProps {
  task: TaskRecord;
  submitting: boolean;
  onSubmitAnswers: (answers: ClarifyingAnswer[]) => Promise<void>;
  onSkipToBrief: () => void;
}

export function ClarifyPanel({
  task,
  submitting,
  onSubmitAnswers,
  onSkipToBrief,
}: ClarifyPanelProps) {
  const [values, setValues] = useState<string[]>([]);

  useEffect(() => {
    const existingByQ = new Map(task.answers.map((a) => [a.q, a.answer]));
    setValues(task.questions.map((item) => existingByQ.get(item.q) ?? ''));
  }, [task.id, task.questions, task.answers]);

  const isConfirmed = task.status === 'confirmed';
  const hasAnyAnswer = values.some((v) => v.trim().length > 0);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting || isConfirmed) return;
    const answers: ClarifyingAnswer[] = task.questions
      .map((item, idx) => ({
        q: item.q,
        answer: (values[idx] ?? '').trim(),
      }))
      .filter((entry) => entry.answer.length > 0);

    if (answers.length === 0) return;
    await onSubmitAnswers(answers);
  }

  return (
    <section className="stage-sheet" aria-labelledby="clarify-heading">
      <div className="stage-header">
        <div>
          <h1 id="clarify-heading" className="stage-title">
            Clarify details
          </h1>
          <p className="stage-subtitle">
            Only questions whose answers change the deliverable or verification rubric.
          </p>
        </div>
        <button type="button" className="btn btn-small" onClick={onSkipToBrief}>
          View draft brief
        </button>
      </div>

      {submitting && (
        <div className="progress-bar" role="status" aria-label="Updating brief">
          <div className="progress-bar-fill" />
        </div>
      )}

      {task.assessmentDetected && (
        <div className="banner banner-warning" role="note">
          Graded assessment detected. Brief can help structure study plans, outlines, and checklists,
          not write work intended for direct submission.
        </div>
      )}

      {task.questions.length === 0 ? (
        <div>
          <p className="empty-note">
            No clarifying questions were needed for this request. Review the draft brief and rubric next.
          </p>
          <div className="stage-footer">
            <span className="footer-note">Ready to review the specification sheet.</span>
            <button type="button" className="btn btn-primary" onClick={onSkipToBrief}>
              Open brief
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="clarify-list">
            {task.questions.map((item, idx) => (
              <div key={`${item.q}-${idx}`} className="clarify-item">
                <div className="clarify-q-row">
                  <span className="clarify-index">{idx + 1}.</span>
                  <h2 className="clarify-question">{item.q}</h2>
                </div>
                <p className="clarify-why">
                  <strong>Why:</strong> {item.why}
                </p>
                <label htmlFor={`clarify-answer-${idx}`} className="field-label">
                  Your answer
                </label>
                <input
                  id={`clarify-answer-${idx}`}
                  type="text"
                  className="input-control"
                  placeholder="Enter specific details..."
                  value={values[idx] ?? ''}
                  readOnly={isConfirmed}
                  disabled={submitting}
                  onChange={(e) => {
                    const next = [...values];
                    next[idx] = e.target.value;
                    setValues(next);
                  }}
                />
              </div>
            ))}
          </div>

          <div className="stage-footer">
            <span className="footer-note">
              {isConfirmed
                ? 'This brief is already confirmed.'
                : 'Answers refine the draft brief and rubric before you confirm.'}
            </span>
            <div className="footer-actions">
              {!isConfirmed && (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={submitting}
                    onClick={onSkipToBrief}
                  >
                    Skip to draft brief
                  </button>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={submitting || !hasAnyAnswer}
                  >
                    {submitting ? 'Updating brief...' : 'Update brief'}
                  </button>
                </>
              )}
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
