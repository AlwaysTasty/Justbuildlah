export type CheckType = 'code' | 'llm';

export interface RubricCheck {
  type: CheckType;
  fn: string | null;
}

export interface RubricItem {
  id: string;
  criterion: string;
  weight: number;
  check: RubricCheck;
}

export interface BriefDetails {
  objective: string;
  deliverable: string;
  audience: string;
  constraints: string[];
}

export interface ClarifyingQuestion {
  q: string;
  why: string;
}

export interface ClarifyingAnswer {
  q: string;
  answer: string;
}

export type TaskStatus =
  | 'intake'
  | 'clarify'
  | 'confirmed'
  | 'planned'
  | 'running'
  | 'verifying'
  | 'done'
  | 'failed';

export type PipelineStage =
  | 'intake'
  | 'clarify'
  | 'brief'
  | 'plan'
  | 'run'
  | 'verify'
  | 'deliver'
  | 'compare';

export interface UsageTotals {
  tokensIn: number;
  tokensOut: number;
}

export interface TaskRecord {
  id: string;
  title: string;
  request: string;
  status: TaskStatus;
  clarifyCompleted: boolean;
  questions: ClarifyingQuestion[];
  answers: ClarifyingAnswer[];
  brief: BriefDetails;
  rubric: RubricItem[];
  assessmentDetected: boolean;
  plan: unknown;
  usage: UsageTotals;
  createdAtMs: number;
}

export interface ThoughtRecord {
  id: string;
  runId: string;
  stage: string;
  summary: string;
  createdAtMs: number;
}
