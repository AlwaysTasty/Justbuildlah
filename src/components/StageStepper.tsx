import type { PipelineStage, TaskRecord } from '../types';

interface StageDef {
  id: PipelineStage;
  num: string | null;
  label: string;
  m1Available: boolean;
}

const STAGES: StageDef[] = [
  { id: 'intake', num: '1', label: 'Intake', m1Available: true },
  { id: 'clarify', num: '2', label: 'Clarify', m1Available: true },
  { id: 'brief', num: '3', label: 'Brief', m1Available: true },
  { id: 'plan', num: '4', label: 'Plan', m1Available: false },
  { id: 'run', num: '5', label: 'Run', m1Available: false },
  { id: 'verify', num: '6', label: 'Verify', m1Available: false },
  { id: 'deliver', num: '7', label: 'Deliver', m1Available: false },
  { id: 'compare', num: null, label: 'Compare', m1Available: false },
];

interface StageStepperProps {
  activeStage: PipelineStage;
  task: TaskRecord | null;
  onSelectStage: (stage: PipelineStage) => void;
}

function isStageDone(stage: PipelineStage, task: TaskRecord | null): boolean {
  if (!task) return false;
  if (stage === 'intake') return true;
  if (stage === 'clarify') return task.clarifyCompleted || task.status === 'confirmed';
  if (stage === 'brief') return task.status === 'confirmed';
  return false;
}

function isStageClickable(stage: PipelineStage, task: TaskRecord | null): boolean {
  if (stage === 'intake') return true;
  if (!task) return false;
  if (stage === 'clarify' || stage === 'brief') return true;
  return false;
}

export function StageStepper({ activeStage, task, onSelectStage }: StageStepperProps) {
  return (
    <nav className="stepper-bar" aria-label="Brief pipeline stages">
      <ol className="stepper-list">
        {STAGES.map((stage, idx) => {
          const isActive = activeStage === stage.id;
          const done = isStageDone(stage.id, task);
          const clickable = isStageClickable(stage.id, task);
          const locked = !stage.m1Available || (!task && stage.id !== 'intake');

          const classNames = ['stepper-node'];
          if (isActive) classNames.push('stepper-node-active');
          else if (done) classNames.push('stepper-node-done');
          if (clickable) classNames.push('stepper-node-clickable');
          if (locked && !isActive) classNames.push('stepper-node-locked');

          const prevDone = idx > 0 && isStageDone(STAGES[idx - 1].id, task);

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
