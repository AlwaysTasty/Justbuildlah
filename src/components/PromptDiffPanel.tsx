import { useState } from 'react';
import type { RunRecord, TaskRecord } from '../types';

interface PromptDiffPanelProps {
  task: TaskRecord;
  activeRun: RunRecord | null;
  heading?: string;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function PromptDiffPanel({
  task,
  activeRun,
  heading = "Your prompt vs. Brief's prompt",
}: PromptDiffPanelProps) {
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const briefWorkerPrompt = activeRun?.workerPrompt || task.plan?.worker_prompt || '';
  const activeSkills =
    activeRun && activeRun.skills.length > 0
      ? activeRun.skills
      : (task.plan?.skills ?? []).filter((s) => s.enabled !== false).map((s) => s.name);
  const activeTools =
    activeRun && activeRun.tools.length > 0
      ? activeRun.tools
      : (task.plan?.tools ?? []).filter((t) => t.enabled !== false).map((t) => t.name);
  const skillReasons = new Map((task.plan?.skills ?? []).map((s) => [s.name, s.reason]));

  const rawWordCount = countWords(task.request);
  const briefWordCount = countWords(briefWorkerPrompt);

  const missingElements: string[] = [];
  if (task.answers.length > 0) {
    missingElements.push(`${task.answers.length} clarifying details left implicit`);
  }
  if (task.brief.audience) {
    missingElements.push('No explicit target audience');
  }
  if (task.brief.constraints.length > 0) {
    missingElements.push(`${task.brief.constraints.length} constraints unstated`);
  }
  if (task.rubric.length > 0) {
    missingElements.push(`No acceptance rubric (${task.rubric.length} criteria)`);
  }
  if (activeSkills.length > 0) {
    missingElements.push('No domain skill instructions');
  }

  const additions: Array<{ tag: string; title: string; detail: string }> = [];

  if (task.answers.length > 0) {
    additions.push({
      tag: 'Clarified',
      title: `${task.answers.length} answers folded into the spec`,
      detail: task.answers.map((a) => `${a.q}: ${a.answer}`).join(' — '),
    });
  }

  additions.push({
    tag: 'Contract',
    title: 'Explicit deliverable, audience, and constraints',
    detail: [
      task.brief.deliverable ? `Deliverable: ${task.brief.deliverable}` : '',
      task.brief.audience ? `Audience: ${task.brief.audience}` : '',
      task.plan?.output_format ? `Format: ${task.plan.output_format}` : '',
      task.brief.constraints.length > 0
        ? `Constraints: ${task.brief.constraints.join('; ')}`
        : '',
    ]
      .filter(Boolean)
      .join('; '),
  });

  if (activeSkills.length > 0) {
    additions.push({
      tag: 'Skills',
      title: `${activeSkills.length} domain skills added to instructions`,
      detail: activeSkills
        .map((name) => {
          const reason = skillReasons.get(name);
          return reason ? `${name} (${reason})` : name;
        })
        .join('; '),
    });
  }

  if (task.rubric.length > 0) {
    const codeCount = task.rubric.filter((r) => r.check.type === 'code').length;
    const llmCount = task.rubric.length - codeCount;
    additions.push({
      tag: 'Rubric',
      title: `${task.rubric.length} testable checks verified in a fresh session`,
      detail: `${codeCount} deterministic code checks and ${llmCount} verifier checks with verbatim quotes.`,
    });
  }

  async function handleCopyBriefPrompt() {
    if (!briefWorkerPrompt) return;
    try {
      await navigator.clipboard.writeText(briefWorkerPrompt);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      // Clipboard may be restricted in non-HTTPS contexts.
    }
  }

  return (
    <div className="prompt-diff-panel">
      <div className="section-heading-row">
        <div>
          <h2 className="section-heading">{heading}</h2>
          <p className="prompt-diff-sub">
            See what Brief added to your intake request so you can write sharper prompts yourself.
          </p>
        </div>
        {briefWorkerPrompt && (
          <button
            type="button"
            className="btn btn-small"
            onClick={() => void handleCopyBriefPrompt()}
          >
            <span className="btn-label-swap">
              {copiedPrompt ? 'Copied prompt' : "Copy Brief's prompt"}
            </span>
          </button>
        )}
      </div>

      <div className="prompt-diff-grid">
        <div className="prompt-diff-col">
          <div className="prompt-diff-card-head">
            <span className="prompt-diff-title">Your original prompt</span>
            <span className="meta-tag">
              {rawWordCount} {rawWordCount === 1 ? 'word' : 'words'}
            </span>
          </div>
          <p className="prompt-diff-body">{task.request || 'No raw prompt recorded.'}</p>
          {missingElements.length > 0 && (
            <div className="prompt-diff-gaps">
              <div className="prompt-diff-gaps-label">Left underspecified</div>
              <ul className="prompt-diff-gap-list">
                {missingElements.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="prompt-diff-col prompt-diff-col-brief">
          <div className="prompt-diff-card-head">
            <span className="prompt-diff-title">Brief&apos;s engineered prompt</span>
            <span className="meta-tag">
              {briefWordCount} {briefWordCount === 1 ? 'word' : 'words'}
            </span>
          </div>
          <p className="prompt-diff-body">
            {briefWorkerPrompt || 'Confirm the brief to generate a worker prompt.'}
          </p>
          <div className="prompt-diff-tags">
            {activeSkills.map((skill) => (
              <span key={skill} className="check-pill check-pill-code">
                Skill: {skill}
              </span>
            ))}
            {activeTools.map((tool) => (
              <span key={tool} className="meta-tag">
                Tool: {tool}
              </span>
            ))}
            {(activeRun?.model || task.plan?.worker.model) && (
              <span className="check-pill check-pill-llm">
                {activeRun?.model ?? task.plan?.worker.model} (
                {activeRun?.thinking ?? task.plan?.worker.thinking})
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="prompt-diff-annotations" aria-label="What Brief changed">
        {additions.map((item) => (
          <div key={item.tag} className="prompt-diff-note">
            <span className="prompt-diff-note-tag">{item.tag}</span>
            <div className="prompt-diff-note-body">
              <div className="prompt-diff-note-title">{item.title}</div>
              {item.detail && <div className="prompt-diff-note-detail">{item.detail}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
