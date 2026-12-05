import type { PipelineStage, RunRecord, TaskRecord } from '../types';

interface StageDef {
  id: PipelineStage;
  num: string | null;
  label: string;
  available: boolean;
}

const STAGES: StageDef[] = [
  { id: 'intake', num: '1', label: 'Intake', available: true },
  { id: 'clarify', num: '2', label: 'Clarify', available: true },
  { id: 'brief', num: '3', label: 'Brief', available: true },
  { id: 'plan', num: '4', label: 'Plan', available: true },
  { id: 'run', num: '5', label: 'Run', available: true },
  { id: 'verify', num: '6', label: 'Verify', available: true },
  { id: 'deliver', num: '7', label: 'Deliver', available: true },
  { id: 'compare', num: null, label: 'Compare', available: true },
];

interface StageStepperProps {
  activeStage: PipelineStage;
  task: TaskRecord | null;
  runs: RunRecord[];
  onSelectStage: (stage: PipelineStage) => void;
}

const CONFIRMED_OR_LATER = new Set(['confirmed', 'planned', 'running', 'verifying', 'done', 'failed']);
const RUN_STARTED = new Set(['running', 'verifying', 'done', 'failed']);

function isStageDone(stage: PipelineStage, task: TaskRecord | null, runs: RunRecord[]): boolean {
  if (!task) return false;
  switch (stage) {
    case 'intake':
      return true;
    case 'clarify':
      return task.clarifyCompleted || CONFIRMED_OR_LATER.has(task.status);
    case 'brief':
      return CONFIRMED_OR_LATER.has(task.status);
    case 'plan':
      return Boolean(task.plan) && (RUN_STARTED.has(task.status) || runs.length > 0);
    case 'run':
      return task.status === 'done' || task.status === 'verifying';
    case 'verify':
      return task.status === 'done';
    case 'deliver':
      return task.status === 'done';
    case 'compare':
      return task.comparison?.status === 'revealed';
    default:
      return false;
  }
}

function isStageClickable(stage: PipelineStage, task: TaskRecord | null, runs: RunRecord[]): boolean {
  if (stage === 'intake') return true;
  if (!task) return false;
  switch (stage) {
    case 'clarify':
    case 'brief':
      return true;
    case 'plan':
      return Boolean(task.plan);
    case 'run':
      return RUN_STARTED.has(task.status) || runs.length > 0;
    case 'verify':
      return (
        task.status === 'verifying' ||
        task.status === 'done' ||
        task.status === 'failed' ||
        runs.some((r) => r.scores.length > 0)
      );
    case 'deliver':
      return task.status === 'done' || runs.some((r) => r.outputText.length > 0);
    case 'compare':
      return (
        task.status === 'done' ||
        runs.some((r) => r.outputText.length > 0) ||
        Boolean(task.comparison)
      );
  }
}

export function StageStepper({ activeStage, task, runs, onSelectStage }: StageStepperProps) {
  return (
    <nav className="stepper-bar" aria-label="Brief pipeline stages">
      <ol className="stepper-list">
        {STAGES.map((stage, idx) => {
          const isActive = activeStage === stage.id;
          const done = isStageDone(stage.id, task, runs);
          const clickable = isStageClickable(stage.id, task, runs);
          const locked = !stage.available || (!clickable && !isActive);

          const classNames = ['stepper-node'];
          if (isActive) classNames.push('stepper-node-active');
          else if (done) classNames.push('stepper-node-done');
          if (clickable) classNames.push('stepper-node-clickable');
          if (locked && !isActive) classNames.push('stepper-node-locked');

          const prevDone = idx > 0 && isStageDone(STAGES[idx - 1].id, task, runs);

          return (
            <li key={stage.id} className="stepper-item">
              {idx > 0 && (
                <span
                  className={`stepper-connector${prevDone ? ' stepper-connector-done' : ''}`}
                  aria-hidden="true"
                />
              )}
              <button
                type="button"
                className={classNames.join(' ')}
                disabled={!clickable}
                aria-current={isActive ? 'step' : undefined}
                onClick={() => clickable && onSelectStage(stage.id)}
              >
                {stage.num && <span className="stepper-num">{done && !isActive ? '✓' : stage.num}</span>}
                <span>{stage.label}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
