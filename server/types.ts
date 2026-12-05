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

export interface PlannerIntakeOutput {
  questions: ClarifyingQuestion[];
  brief: BriefDetails & {
    rubric: RubricItem[];
  };
  assessment_detected: boolean;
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

export interface UsageTotals {
  tokensIn: number;
  tokensOut: number;
}
