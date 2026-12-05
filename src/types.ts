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

export type WorkerRuntime = 'direct' | 'managed';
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

export interface ChecklistItem {
  id: string;
  label: string;
  status: ChecklistStatus;
  evidence: string;
  attempt: number;
  order: number;
}

export interface RunTokens {
  in: number;
  out: number;
  workerIn: number;
  workerOut: number;
  verifierIn: number;
  verifierOut: number;
}

export interface RunRecord {
  id: string;
  variant: 'layer' | 'baseline';
  attempt: number;
  runtime: WorkerRuntime;
  model: string;
  thinking: RecordedThinkingLevel;
  skills: string[];
  tools: string[];
  workerPrompt: string;
  earlierRunsSummary: string;
  contextPackTokens: number;
  rawHistoryTokens: number;
  outputText: string;
  tokens: RunTokens;
  costUsd: number;
  workerCostUsd: number;
  verifierCostUsd: number;
  latencyMs: number;
  workerLatencyMs: number;
  verifierLatencyMs: number;
  codeChecks: CodeCheckResult[];
  scores: VerifierScore[];
  toolCalls: ToolCallLog[];
  overall: 'pass' | 'revise' | null;
  status: string;
  createdAtMs: number;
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
  coachModeDecision: CoachModeDecision | null;
  plan: ExecutionPlan | null;
  latestRunId: string | null;
  currentAttempt: number;
  attemptCount: number;
  verificationPassed: boolean | null;
  revisionLimitReached: boolean;
  errorMessage: string | null;
  usage: UsageTotals;
  comparison: TaskComparisonState | null;
  createdAtMs: number;
}

export interface ThoughtRecord {
  id: string;
  runId: string;
  stage: string;
  attempt: number;
  summary: string;
  createdAtMs: number;
}
