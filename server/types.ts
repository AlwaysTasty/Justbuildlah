import type { WorkerRuntime } from './env.js';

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

export type WorkerThinkingLevel = 'low' | 'medium' | 'high' | 'xhigh';
export type RecordedThinkingLevel = WorkerThinkingLevel | 'high (fallback)';

export type BlueprintToolName = 'google_search' | 'url_context' | 'code_execution' | 'ntumods';

export type DecisionSource = 'decisions' | 'neon' | 'neon-fallback';

export interface CoachModeDecision {
  source: DecisionSource;
  model: string;
  isGraded: boolean;
  noul?: number;
  confidence?: number;
  threshold: number;
  error?: string | null;
}

export interface PlanSkillSelection {
  name: string;
  reason: string;
  enabled?: boolean;
  confidence?: number;
  noul?: number;
  decisionSource?: DecisionSource;
}

export interface PlanToolSelection {
  name: BlueprintToolName;
  reason: string;
  enabled?: boolean;
  confidence?: number;
  noul?: number;
  decisionSource?: DecisionSource;
}

export interface PlanWorkerConfig {
  runtime: WorkerRuntime;
  model: string;
  thinking: WorkerThinkingLevel;
  reason: string;
  thinkingConfidence?: number;
  thinkingProbabilities?: Record<WorkerThinkingLevel, number>;
  decisionSource?: DecisionSource;
}

export interface ExecutionPlan {
  skills: PlanSkillSelection[];
  tools: PlanToolSelection[];
  worker: PlanWorkerConfig;
  worker_prompt: string;
  output_format: string;
  est_tokens: number;
  routingSource?: DecisionSource;
  routingModel?: string;
  routingFallbackError?: string | null;
}

export interface VerifierScore {
  id: string;
  pass: boolean;
  evidence: string;
  fix: string | null;
  quoteValid?: boolean;
  verifierPass?: boolean;
  checkType?: CheckType;
  checkFn?: string | null;
  decisionScore?: number;
  decisionConfidence?: number;
  decisionLabel?: string;
  decisionProbabilities?: Record<string, number>;
}

export interface ExamPlanBlock {
  date: string;
  module: string;
  hours: number;
  topic: string;
}

export interface ExamPlanExam {
  module: string;
  date: string;
  name?: string;
  start_time?: string;
  end_time?: string;
  semester?: string;
}

export interface ExamPrepPlanJson {
  plan: ExamPlanBlock[];
  exams: ExamPlanExam[];
  summary?: string;
  daily_hours_budget?: number;
}

export interface VerifierOutput {
  scores: VerifierScore[];
  overall: 'pass' | 'revise';
}

export interface CodeCheckResult {
  id: string;
  fn: string;
  pass: boolean;
  detail: string;
}

export interface ToolCallLog {
  name: string;
  args: unknown;
  resultSummary: string;
  latencyMs: number;
}

export type ChecklistStatus = 'todo' | 'doing' | 'done' | 'failed';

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
  costUsd: number;
}

export type CompareStatus =
  | 'running_baseline'
  | 'grading'
  | 'ready'
  | 'revealed'
  | 'failed';

export type CompareVariant = 'brief' | 'baseline';

export interface ComparePublicSlot {
  label: 'A' | 'B';
  outputText: string;
  scores: VerifierScore[];
  codeChecks: CodeCheckResult[];
  passedCount: number;
  totalCount: number;
  weightedPct: number;
  validQuoteCount: number;
}

export interface CompareSlotMetrics {
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  model: string;
  thinking: RecordedThinkingLevel;
  toolCallCount: number;
  attempts: number;
  workerOnlyTokensIn?: number;
  workerOnlyTokensOut?: number;
  workerOnlyCostUsd?: number;
  workerOnlyLatencyMs?: number;
}

export interface CompareRevealInfo {
  mapping: {
    A: CompareVariant;
    B: CompareVariant;
  };
  metrics: {
    A: CompareSlotMetrics;
    B: CompareSlotMetrics;
  };
  revealedAtMs: number;
}

export interface TaskComparisonState {
  compareId: string;
  status: CompareStatus;
  includeTools: boolean;
  baselineModel: string;
  baselineThinking: RecordedThinkingLevel;
  baselineTools: BlueprintToolName[];
  graderModel: string;
  graderSource?: DecisionSource;
  graderFallbackError?: string | null;
  graderTokensIn: number;
  graderTokensOut: number;
  graderCostUsd: number;
  graderLatencyMs: number;
  slotA: ComparePublicSlot | null;
  slotB: ComparePublicSlot | null;
  winner: 'A' | 'B' | 'tie' | null;
  rationale: string;
  winner_request: 'A' | 'B' | 'tie' | null;
  rationale_request: string;
  revealed: CompareRevealInfo | null;
  errorMessage: string | null;
}
