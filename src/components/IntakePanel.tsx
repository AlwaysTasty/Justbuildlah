import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

interface StarterTemplate {
  title: string;
  category: string;
  prompt: string;
}

const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    title: 'NTU Exam Revision Plan',
    category: 'Study schedule',
    prompt:
      'Make a day-by-day NTU exam revision plan for SC1003, SC1007, and MH1810 over the next two weeks.',
  },
  {
    title: 'Hostel Expense Splitter MVP',
    category: 'Product spec',
    prompt:
      'Scope an MVP for a lightweight group expense splitter built for university hostel trips.',
  },
  {
    title: 'PostgreSQL vs. Firestore Memo',
    category: 'Technical memo',
    prompt:
      'Draft a concise technical proposal comparing PostgreSQL and Firestore for a student club portal.',
  },
];

const WORKFLOW_PILLARS = [
  {
    index: '01',
    title: 'Clarify & specify',
    detail:
      'Up to three targeted questions turn a rough prompt into an editable specification and weighted rubric.',
  },
  {
    index: '02',
    title: 'Verify independently',
    detail:
      'A fresh session checks deterministic code rules and verbatim evidence quotes, revising automatically on gaps.',
  },
  {
    index: '03',
    title: 'Compare blind (A vs. B)',
    detail:
      'Inspect the verified deliverable beside a raw-prompt baseline with transparent token, cost, and time totals.',
  },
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
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  async function submitCurrent() {
    const trimmed = request.trim();
    if (!trimmed || submitting || readOnly) return;
    await onSubmit(trimmed);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await submitCurrent();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void submitCurrent();
    }
  }

  function handleSelectTemplate(prompt: string) {
    setRequest(prompt);
    textareaRef.current?.focus();
  }

  return (
    <section className="stage-sheet" aria-labelledby="intake-heading">
      <div className="stage-header">
        <div>
          <h1 id="intake-heading" className="stage-title">
            {readOnly ? 'Submitted request' : 'Specify the work before it runs.'}
          </h1>
          <p className="stage-subtitle">
            {readOnly
              ? 'The original request recorded at intake for this brief.'
              : 'Describe your goal in plain language. Brief asks only the questions that change the outcome, drafts a testable rubric, and verifies the result in an independent session.'}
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
          What are you working on?
        </label>
        <textarea
          ref={textareaRef}
          id="intake-request"
          className="textarea-control"
          placeholder="Example: Build a realistic two-week study schedule for my upcoming NTU finals..."
          value={readOnly ? initialRequest : request}
          readOnly={readOnly}
          disabled={submitting}
          onChange={(e) => setRequest(e.target.value)}
          onKeyDown={handleKeyDown}
        />

        {!readOnly && (
          <div className="intake-submit-row">
            <span className="footer-note">
              Press <kbd className="kbd-key">Ctrl</kbd> + <kbd className="kbd-key">Enter</kbd> to
              draft brief
            </span>
            <div className="footer-actions">
              {request.trim().length > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  disabled={submitting}
                  onClick={() => setRequest('')}
                >
                  Clear
                </button>
              )}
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

      {!readOnly && (
        <>
          <div className="stage-section">
            <div className="section-heading-row">
              <h2 className="section-heading">Start from an example</h2>
              <span className="footer-note">Click any template to populate the request</span>
            </div>
            <div className="template-grid">
              {STARTER_TEMPLATES.map((tpl) => {
                const selected = request.trim() === tpl.prompt;
                return (
                  <button
                    key={tpl.title}
                    type="button"
                    className={`template-card${selected ? ' template-card-selected' : ''}`}
                    disabled={submitting}
                    onClick={() => handleSelectTemplate(tpl.prompt)}
                  >
                    <div className="template-card-head">
                      <span className="template-card-title">{tpl.title}</span>
                      <span className="meta-tag">{tpl.category}</span>
                    </div>
                    <p className="template-card-body">{tpl.prompt}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="stage-section">
            <div className="section-heading-row">
              <h2 className="section-heading">How Brief works</h2>
            </div>
            <div className="pillar-strip">
              {WORKFLOW_PILLARS.map((pillar) => (
                <div key={pillar.index} className="pillar-col">
                  <span className="pillar-index">{pillar.index}</span>
                  <h3 className="pillar-title">{pillar.title}</h3>
                  <p className="pillar-detail">{pillar.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
