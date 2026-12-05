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

function formatPct(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  return `${Math.round(value * 100)}%`;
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
            <h1 id="plan-heading" className="stage-title">
              Execution plan
            </h1>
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
          <h1 id="plan-heading" className="stage-title">
            Execution plan
          </h1>
          <p className="stage-subtitle">
            {plan.routingSource === 'decisions'
              ? 'Routing selected the thinking level, skills, and tools with calibrated confidence. Adjust any option before starting the run.'
              : 'Planner chose the skills, tools, worker model, and thinking level for this brief. Adjust any option before starting.'}
          </p>
        </div>
        <div className="plan-header-badges">
          {plan.routingSource === 'decisions' && (
            <span className="decision-conf-pill" title="Routed via Gemini Decisions API">
              Calibrated routing
            </span>
          )}
          <span className="status-badge">{plan.worker.model}</span>
        </div>
      </div>

      {plan.routingFallbackError && (
        <div className="banner banner-warning" role="note">
          Calibrated routing fell back to the planner model: {plan.routingFallbackError}
        </div>
      )}

      {(submitting || isRunning) && (
        <div className="progress-bar" role="status" aria-label="Starting or running brief">
          <div className="progress-bar-fill" />
        </div>
      )}

      {/* Worker Runtime / Model / Thinking */}
      <div className="stage-section">
        <div className="section-heading-row">
          <h2 className="section-heading">Worker setup</h2>
          <span className="meta-tag">
            Est. {plan.est_tokens.toLocaleString()} tokens (~${estCost.toFixed(4)})
          </span>
        </div>

        <div className="plan-worker-strip">
          <div className="plan-kv-cell">
            <span className="plan-kv-label">Runtime</span>
            <span className="plan-kv-value">{plan.worker.runtime}</span>
          </div>
          <div className="plan-kv-cell">
            <span className="plan-kv-label">Worker model</span>
            <span className="plan-kv-value">{plan.worker.model}</span>
          </div>
          <div className="plan-kv-cell">
            <span className="plan-kv-label">Output format</span>
            <span className="plan-kv-value">{plan.output_format}</span>
          </div>
          <div className="plan-kv-cell">
            <div className="plan-kv-label-row">
              <label htmlFor="plan-thinking-select" className="plan-kv-label">
                Thinking level
              </label>
              {typeof plan.worker.thinkingConfidence === 'number' && (
                <span
                  className="decision-conf-pill"
                  title="Calibrated confidence for the routed thinking level"
                >
                  {formatPct(plan.worker.thinkingConfidence)}
                </span>
              )}
            </div>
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
                  {plan.worker.thinkingProbabilities
                    ? ` (${formatPct(plan.worker.thinkingProbabilities[lvl])})`
                    : ''}
                </option>
              ))}
            </select>
            {plan.worker.thinkingProbabilities && (
              <div className="decision-prob-strip" aria-label="Thinking level probabilities">
                {THINKING_LEVELS.map((lvl) => (
                  <span
                    key={lvl}
                    className={
                      lvl === plan.worker.thinking ? 'decision-prob-win' : 'decision-prob-item'
                    }
                  >
                    {lvl} {formatPct(plan.worker.thinkingProbabilities?.[lvl])}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <p className="plan-reason-note">
          <strong>Why this setup:</strong> {plan.worker.reason}
        </p>
      </div>

      {/* Skills */}
      <div className="stage-section">
        <div className="section-heading-row">
          <h2 className="section-heading">
            Selected skills ({enabledSkills.length}/{plan.skills.length})
          </h2>
          <span className="footer-note">Added to the worker system instructions</span>
        </div>

        {plan.skills.length === 0 ? (
          <p className="empty-note">No domain skills selected for this brief.</p>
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
                      <div className="plan-item-head-left">
                        <span className="check-pill check-pill-code">{skill.name}</span>
                        {typeof skill.confidence === 'number' && (
                          <span className="decision-conf-pill">
                            {formatPct(skill.confidence)} confidence
                          </span>
                        )}
                      </div>
                      <span className="plan-item-state">{checked ? 'Active' : 'Off'}</span>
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
      <div className="stage-section">
        <div className="section-heading-row">
          <h2 className="section-heading">
            Tools ({enabledTools.length}/{plan.tools.length})
          </h2>
          <span className="footer-note">Live search, Python execution, and NTUMods lookup</span>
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
                      <div className="plan-item-head-left">
                        <span className="check-pill check-pill-llm">{tool.name}</span>
                        {typeof tool.confidence === 'number' && (
                          <span className="decision-conf-pill">
                            {formatPct(tool.confidence)} confidence
                          </span>
                        )}
                      </div>
                      <span className="plan-item-state">{checked ? 'Enabled' : 'Off'}</span>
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
      <div className="stage-section">
        <div className="section-heading-row">
          <h2 className="section-heading">Engineered worker prompt</h2>
          <span className="footer-note">Sent with a fresh context pack (no raw history)</span>
        </div>
        <pre className="code-block">{plan.worker_prompt}</pre>
      </div>

      <div className="stage-footer">
        <span className="footer-note">
          Runs in the background with live progress, automatic verification, and up to two
          revisions.
        </span>
        <div className="footer-actions">
          {hasRun && (
            <button type="button" className="btn" onClick={onViewTrace}>
              View run trace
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
