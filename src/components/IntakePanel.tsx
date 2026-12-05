import { useState, type FormEvent } from 'react';

const STARTER_REQUESTS = [
  'Make a day-by-day NTU exam revision plan for SC1003, SC1007, and MH1810 over the next two weeks.',
  'Scope an MVP for a lightweight group expense splitter built for university hostel trips.',
  'Draft a concise technical proposal comparing PostgreSQL and Firestore for a student club portal.',
];

interface IntakePanelProps {
  initialRequest?: string;
  readOnly?: boolean;
  submitting: boolean;
  onSubmit: (request: string) => Promise<void>;
  onStartNew?: () => void;
}

export function IntakePanel({
  initialRequest = '',
  readOnly = false,
  submitting,
  onSubmit,
  onStartNew,
}: IntakePanelProps) {
  const [request, setRequest] = useState(initialRequest);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = request.trim();
    if (!trimmed || submitting || readOnly) return;
    await onSubmit(trimmed);
  }

  return (
    <section className="stage-sheet" aria-labelledby="intake-heading">
      <div className="stage-header">
        <div>
          <h2 id="intake-heading" className="stage-title">
            {readOnly ? 'Submitted request' : 'Describe what you need'}
          </h2>
          <p className="stage-subtitle">
            {readOnly
              ? 'The original request recorded at intake for this brief.'
              : 'State your goal in plain words. Brief will ask up to three clarifying questions and draft a testable rubric before any work runs.'}
          </p>
        </div>
        {readOnly && onStartNew && (
          <button type="button" className="btn btn-small" onClick={onStartNew}>
            New brief
          </button>
        )}
      </div>

      {submitting && (
        <div className="progress-bar" role="status" aria-label="Drafting brief">
          <div className="progress-bar-fill" />
        </div>
      )}

      <form onSubmit={(e) => void handleSubmit(e)}>
        <label htmlFor="intake-request" className="field-label">
          Request
        </label>
        <textarea
          id="intake-request"
          className="textarea-control"
          placeholder="Example: Build a realistic two-week study schedule for my upcoming NTU finals..."
          value={readOnly ? initialRequest : request}
          readOnly={readOnly}
          disabled={submitting}
          onChange={(e) => setRequest(e.target.value)}
        />

        {!readOnly && (
          <div className="starter-row">
            <span className="starter-label">Try an example request</span>
            <div className="starter-list">
              {STARTER_REQUESTS.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  className="starter-chip"
                  disabled={submitting}
                  onClick={() => setRequest(sample)}
                >
                  {sample}
                </button>
              ))}
            </div>
          </div>
        )}

        {!readOnly && (
          <div className="stage-footer">
            <span className="footer-note">
              Planner analyzes the request and generates questions plus a draft brief.
            </span>
            <div className="footer-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting || request.trim().length === 0}
              >
                {submitting ? 'Drafting brief...' : 'Draft brief'}
              </button>
            </div>
          </div>
        )}
      </form>
    </section>
  );
}
