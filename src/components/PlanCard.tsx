import { useEffect, useState } from 'react';
import type { StartRunOptions } from '../api';
import type { TaskRecord, WorkerThinkingLevel } from '../types';

const THINKING_LEVELS: WorkerThinkingLevel[] = ['low', 'medium', 'high', 'xhigh'];

interface PlanCardProps {
  task: TaskRecord;
  submitting: boolean;
  onRun: (options: StartRunOptions) => Promise<void>;
  onViewTrace: () => void;
}

function estimatePlanCostUsd(model: string, estTokens: number): number {
  const lower = model.toLowerCase();
  const inRate = lower.includes('carbon') ? 4.0 : lower.includes('neon') ? 3.0 : 1.5;
  const outRate = lower.includes('carbon') ? 20.0 : lower.includes('neon') ? 15.0 : 7.5;
  const estIn = estTokens * 0.4;
  const estOut = estTokens * 0.6;
  return (estIn / 1_000_000) * inRate + (estOut / 1_000_000) * outRate;
}

export function PlanCard({ task, submitting, onRun, onViewTrace }: PlanCardProps) {
  const plan = task.plan;
  const [enabledSkills, setEnabledSkills] = useState<string[]>([]);
  const [enabledTools, setEnabledTools] = useState<string[]>([]);
  const [thinking, setThinking] = useState<WorkerThinkingLevel>('medium');

  const syncKey = JSON.stringify({ id: task.id, plan });
  useEffect(() => {
    if (!plan) return;
    setEnabledSkills(plan.skills.filter((s) => s.enabled !== false).map((s) => s.name));
    setEnabledTools(plan.tools.filter((t) => t.enabled !== false).map((t) => t.name));
    setThinking(plan.worker.thinking);
  }, [syncKey]);

  if (!plan) {
    return (
      <section className="stage-sheet" aria-labelledby="plan-heading">
        <div className="stage-header">
          <div>
            <h2 id="plan-heading" className="stage-title">
              Execution plan
            </h2>
            <p className="stage-subtitle">
              Confirm the brief in Stage 3 to generate an execution plan.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const isRunning = task.status === 'running' || task.status === 'verifying';
  const hasRun = isRunning || task.status === 'done' || task.status === 'failed';
  const estCost = estimatePlanCostUsd(plan.worker.model, plan.est_tokens);

  function toggleSkill(name: string) {
    setEnabledSkills((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  }

  function toggleTool(name: string) {
    setEnabledTools((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  }

  async function handleRunClick() {
    if (submitting || isRunning) return;
    await onRun({ enabledSkills, enabledTools, thinking });
  }

  return (
    <section className="stage-sheet" aria-labelledby="plan-heading">
      <div className="stage-header">
        <div>
          <h2 id="plan-heading" className="stage-title">
            Execution plan
          </h2>
          <p className="stage-subtitle">
            Planner chose the skills, tools, worker model, and thinking level for this brief. Toggle
            any option before launching the background run.
          </p>
        </div>
        <span className="status-badge">
          {plan.worker.runtime} · {plan.worker.model}
        </span>
      </div>

      {(submitting || isRunning) && (
        <div className="progress-bar" role="status" aria-label="Starting or running brief">
          <div className="progress-bar-fill" />
        </div>
      )}

      {/* Worker Runtime / Model / Thinking */}
      <div className="plan-section">
        <div className="section-heading-row">
          <h3 className="section-heading">Worker configuration</h3>
          <span className="plan-meta-pill">
            est. ~{plan.est_tokens.toLocaleString()} tokens (~${estCost.toFixed(4)})
          </span>
        </div>

        <div className="plan-worker-grid">
          <div className="plan-kv-card">
            <span className="plan-kv-label">Runtime</span>
            <span className="plan-kv-value">{plan.worker.runtime}</span>
          </div>
          <div className="plan-kv-card">
            <span className="plan-kv-label">Worker model</span>
            <span className="plan-kv-value">{plan.worker.model}</span>
          </div>
          <div className="plan-kv-card">
            <span className="plan-kv-label">Output format</span>
            <span className="plan-kv-value">{plan.output_format}</span>
          </div>
          <div className="plan-kv-card">
            <label htmlFor="plan-thinking-select" className="plan-kv-label">
              Thinking level
            </label>
            <select
              id="plan-thinking-select"
              className="select-control plan-thinking-select"
              value={thinking}
              disabled={submitting || isRunning}
              onChange={(e) => setThinking(e.target.value as WorkerThinkingLevel)}
            >
              {THINKING_LEVELS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                </option>
              ))}
            </select>
          </div>
        </div>

        <p className="plan-reason-box">
          <strong>Why this setup:</strong> {plan.worker.reason}
        </p>
      </div>

      {/* Skills */}
      <div className="plan-section">
        <div className="section-heading-row">
          <h3 className="section-heading">Selected skills ({enabledSkills.length}/{plan.skills.length})</h3>
          <span className="footer-note">Full text injected into worker system instruction</span>
        </div>

        {plan.skills.length === 0 ? (
          <p className="empty-note">Planner did not select any skills for this brief.</p>
        ) : (
          <div className="plan-item-list">
            {plan.skills.map((skill) => {
              const checked = enabledSkills.includes(skill.name);
              return (
                <label
                  key={skill.name}
                  className={`plan-item-row${checked ? '' : ' plan-item-row-off'}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={submitting || isRunning}
                    onChange={() => toggleSkill(skill.name)}
                  />
                  <div className="plan-item-body">
                    <div className="plan-item-head">
                      <span className="check-pill check-pill-code">{skill.name}</span>
                      <span className="plan-item-state">{checked ? 'Injected' : 'Disabled'}</span>
                    </div>
                    <p className="plan-item-reason">{skill.reason}</p>
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* Tools */}
      <div className="plan-section">
        <div className="section-heading-row">
          <h3 className="section-heading">Planned tools ({enabledTools.length}/{plan.tools.length})</h3>
          <span className="footer-note">Built-in Gemini tools &amp; NTUMods MCP wired live</span>
        </div>

        {plan.tools.length === 0 ? (
          <p className="empty-note">No external tools required for this brief.</p>
        ) : (
          <div className="plan-item-list">
            {plan.tools.map((tool) => {
              const checked = enabledTools.includes(tool.name);
              return (
                <label
                  key={tool.name}
                  className={`plan-item-row${checked ? '' : ' plan-item-row-off'}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={submitting || isRunning}
                    onChange={() => toggleTool(tool.name)}
                  />
                  <div className="plan-item-body">
                    <div className="plan-item-head">
                      <span className="check-pill check-pill-llm">{tool.name}</span>
                      <span className="plan-item-state">
                        {checked ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    <p className="plan-item-reason">{tool.reason}</p>
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* Worker Prompt Preview */}
      <div className="plan-section">
        <div className="section-heading-row">
          <h3 className="section-heading">Engineered worker prompt</h3>
          <span className="footer-note">Paired with fresh context pack (no raw history)</span>
        </div>
        <pre className="code-block">{plan.worker_prompt}</pre>
      </div>

      <div className="stage-footer">
        <span className="footer-note">
          POST /api/tasks/:id/run returns 202 and streams worker, verifier, and quotes_exist
          progress through Firestore.
        </span>
        <div className="footer-actions">
          {hasRun && (
            <button type="button" className="btn" onClick={onViewTrace}>
              View run trace →
            </button>
          )}
          <button
            type="button"
            className="btn btn-confirm"
            disabled={submitting || isRunning}
            onClick={() => void handleRunClick()}
          >
            {isRunning
              ? 'Run in progress...'
              : submitting
                ? 'Starting...'
                : hasRun
                  ? 'Re-run brief'
                  : 'Run brief'}
          </button>
        </div>
      </div>
    </section>
  );
}
