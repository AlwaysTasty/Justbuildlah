import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInAnonymously, type User } from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  type DocumentData,
  type Timestamp,
} from 'firebase/firestore';
import {
  confirmBrief,
  createTask,
  revealTaskCompare,
  startTaskCompare,
  startTaskRun,
  submitAnswers,
  type StartRunOptions,
} from './api';
import { BriefCard } from './components/BriefCard';
import { ClarifyPanel } from './components/ClarifyPanel';
import { ComparePanel } from './components/ComparePanel';
import { DeliverPanel } from './components/DeliverPanel';
import { IntakePanel } from './components/IntakePanel';
import { PlanCard } from './components/PlanCard';
import { RunTracePanel } from './components/RunTracePanel';
import { StageStepper } from './components/StageStepper';
import { TraceRail } from './components/TraceRail';
import { auth, db } from './firebase';
import type {
  BlueprintToolName,
  BriefDetails,
  ChecklistItem,
  ChecklistStatus,
  ClarifyingAnswer,
  ClarifyingQuestion,
  CodeCheckResult,
  ComparePublicSlot,
  CompareRevealInfo,
  CompareSlotMetrics,
  CompareStatus,
  CompareVariant,
  ExecutionPlan,
  PipelineStage,
  RecordedThinkingLevel,
  RubricItem,
  RunRecord,
  TaskComparisonState,
  TaskRecord,
  TaskStatus,
  ThoughtRecord,
  ToolCallLog,
  VerifierScore,
  WorkerRuntime,
  WorkerThinkingLevel,
} from './types';

function timestampToMs(value: unknown): number {
  if (value && typeof value === 'object' && 'toMillis' in value) {
    return (value as Timestamp).toMillis();
  }
  return 0;
}

function mapPlan(raw: unknown): ExecutionPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawWorker = (obj.worker ?? {}) as Record<string, unknown>;

  const skills = Array.isArray(obj.skills)
    ? obj.skills
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .map((s) => ({
          name: typeof s.name === 'string' ? s.name : '',
          reason: typeof s.reason === 'string' ? s.reason : '',
          enabled: s.enabled !== false,
        }))
        .filter((s) => s.name.length > 0)
    : [];

  const tools = Array.isArray(obj.tools)
    ? obj.tools
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
        .map((t) => ({
          name: (typeof t.name === 'string' ? t.name : 'google_search') as BlueprintToolName,
          reason: typeof t.reason === 'string' ? t.reason : '',
          enabled: t.enabled !== false,
        }))
    : [];

  return {
    skills,
    tools,
    worker: {
      runtime: (rawWorker.runtime === 'managed' ? 'managed' : 'direct') as WorkerRuntime,
      model: typeof rawWorker.model === 'string' ? rawWorker.model : '',
      thinking: (typeof rawWorker.thinking === 'string'
        ? rawWorker.thinking
        : 'medium') as WorkerThinkingLevel,
      reason: typeof rawWorker.reason === 'string' ? rawWorker.reason : '',
    },
    worker_prompt: typeof obj.worker_prompt === 'string' ? obj.worker_prompt : '',
    output_format: typeof obj.output_format === 'string' ? obj.output_format : 'markdown',
    est_tokens: typeof obj.est_tokens === 'number' ? obj.est_tokens : 0,
  };
}

function mapScoresList(raw: unknown): VerifierScore[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      pass: Boolean(item.pass),
      evidence: typeof item.evidence === 'string' ? item.evidence : '',
      fix: typeof item.fix === 'string' ? item.fix : null,
      quoteValid: typeof item.quoteValid === 'boolean' ? item.quoteValid : undefined,
      verifierPass: typeof item.verifierPass === 'boolean' ? item.verifierPass : undefined,
      checkType: item.checkType === 'code' ? 'code' : item.checkType === 'llm' ? 'llm' : undefined,
      checkFn: typeof item.checkFn === 'string' ? item.checkFn : null,
    }));
}

function mapCodeChecksList(raw: unknown): CodeCheckResult[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      fn: typeof item.fn === 'string' ? item.fn : 'quotes_exist',
      pass: Boolean(item.pass),
      detail: typeof item.detail === 'string' ? item.detail : '',
    }));
}

function mapCompareSlot(raw: unknown, fallbackLabel: 'A' | 'B'): ComparePublicSlot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  return {
    label: obj.label === 'B' ? 'B' : obj.label === 'A' ? 'A' : fallbackLabel,
    outputText: typeof obj.outputText === 'string' ? obj.outputText : '',
    scores: mapScoresList(obj.scores),
    codeChecks: mapCodeChecksList(obj.codeChecks),
    passedCount: typeof obj.passedCount === 'number' ? obj.passedCount : 0,
    totalCount: typeof obj.totalCount === 'number' ? obj.totalCount : 0,
    weightedPct: typeof obj.weightedPct === 'number' ? obj.weightedPct : 0,
    validQuoteCount: typeof obj.validQuoteCount === 'number' ? obj.validQuoteCount : 0,
  };
}

function mapSlotMetrics(raw: unknown): CompareSlotMetrics {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    tokensIn: typeof obj.tokensIn === 'number' ? obj.tokensIn : 0,
    tokensOut: typeof obj.tokensOut === 'number' ? obj.tokensOut : 0,
    costUsd: typeof obj.costUsd === 'number' ? obj.costUsd : 0,
    latencyMs: typeof obj.latencyMs === 'number' ? obj.latencyMs : 0,
    model: typeof obj.model === 'string' ? obj.model : '',
    thinking: (typeof obj.thinking === 'string' ? obj.thinking : 'medium') as RecordedThinkingLevel,
    toolCallCount: typeof obj.toolCallCount === 'number' ? obj.toolCallCount : 0,
    attempts: typeof obj.attempts === 'number' ? obj.attempts : 1,
    workerOnlyTokensIn:
      typeof obj.workerOnlyTokensIn === 'number' ? obj.workerOnlyTokensIn : undefined,
    workerOnlyTokensOut:
      typeof obj.workerOnlyTokensOut === 'number' ? obj.workerOnlyTokensOut : undefined,
    workerOnlyCostUsd:
      typeof obj.workerOnlyCostUsd === 'number' ? obj.workerOnlyCostUsd : undefined,
    workerOnlyLatencyMs:
      typeof obj.workerOnlyLatencyMs === 'number' ? obj.workerOnlyLatencyMs : undefined,
  };
}

function mapComparison(raw: unknown): TaskComparisonState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawRevealed =
    obj.revealed && typeof obj.revealed === 'object'
      ? (obj.revealed as Record<string, unknown>)
      : null;

  let revealed: CompareRevealInfo | null = null;
  if (rawRevealed && rawRevealed.mapping && typeof rawRevealed.mapping === 'object') {
    const mapObj = rawRevealed.mapping as Record<string, unknown>;
    const metricsObj =
      rawRevealed.metrics && typeof rawRevealed.metrics === 'object'
        ? (rawRevealed.metrics as Record<string, unknown>)
        : {};
    revealed = {
      mapping: {
        A: (mapObj.A === 'brief' ? 'brief' : 'baseline') as CompareVariant,
        B: (mapObj.B === 'brief' ? 'brief' : 'baseline') as CompareVariant,
      },
      metrics: {
        A: mapSlotMetrics(metricsObj.A),
        B: mapSlotMetrics(metricsObj.B),
      },
      revealedAtMs: typeof rawRevealed.revealedAtMs === 'number' ? rawRevealed.revealedAtMs : 0,
    };
  }

  return {
    compareId: typeof obj.compareId === 'string' ? obj.compareId : '',
    status: (typeof obj.status === 'string' ? obj.status : 'failed') as CompareStatus,
    includeTools: obj.includeTools !== false,
    baselineModel: typeof obj.baselineModel === 'string' ? obj.baselineModel : '',
    baselineThinking: (typeof obj.baselineThinking === 'string'
      ? obj.baselineThinking
      : 'medium') as RecordedThinkingLevel,
    baselineTools: Array.isArray(obj.baselineTools)
      ? (obj.baselineTools.filter((t): t is string => typeof t === 'string') as BlueprintToolName[])
      : [],
    graderModel: typeof obj.graderModel === 'string' ? obj.graderModel : '',
    graderTokensIn: typeof obj.graderTokensIn === 'number' ? obj.graderTokensIn : 0,
    graderTokensOut: typeof obj.graderTokensOut === 'number' ? obj.graderTokensOut : 0,
    graderCostUsd: typeof obj.graderCostUsd === 'number' ? obj.graderCostUsd : 0,
    graderLatencyMs: typeof obj.graderLatencyMs === 'number' ? obj.graderLatencyMs : 0,
    slotA: mapCompareSlot(obj.slotA, 'A'),
    slotB: mapCompareSlot(obj.slotB, 'B'),
    winner: obj.winner === 'A' || obj.winner === 'B' || obj.winner === 'tie' ? obj.winner : null,
    rationale: typeof obj.rationale === 'string' ? obj.rationale : '',
    winner_request:
      obj.winner_request === 'A' ||
      obj.winner_request === 'B' ||
      obj.winner_request === 'tie'
        ? obj.winner_request
        : null,
    rationale_request: typeof obj.rationale_request === 'string' ? obj.rationale_request : '',
    revealed,
    errorMessage: typeof obj.errorMessage === 'string' ? obj.errorMessage : null,
  };
}

function mapTaskDoc(id: string, data: DocumentData): TaskRecord {
  const rawBrief = (data.brief ?? {}) as Record<string, unknown>;
  const brief: BriefDetails = {
    objective: typeof rawBrief.objective === 'string' ? rawBrief.objective : '',
    deliverable: typeof rawBrief.deliverable === 'string' ? rawBrief.deliverable : '',
    audience: typeof rawBrief.audience === 'string' ? rawBrief.audience : '',
    constraints: Array.isArray(rawBrief.constraints)
      ? rawBrief.constraints.filter((c): c is string => typeof c === 'string')
      : [],
  };

  const rubric: RubricItem[] = Array.isArray(data.rubric)
    ? data.rubric.map((item: Record<string, unknown>, idx: number) => {
        const checkObj = (item.check ?? {}) as Record<string, unknown>;
        return {
          id: typeof item.id === 'string' ? item.id : `r${idx + 1}`,
          criterion: typeof item.criterion === 'string' ? item.criterion : '',
          weight: typeof item.weight === 'number' ? item.weight : 1,
          check: {
            type: checkObj.type === 'code' ? 'code' : 'llm',
            fn: typeof checkObj.fn === 'string' ? checkObj.fn : null,
          },
        };
      })
    : [];

  const questions: ClarifyingQuestion[] = Array.isArray(data.questions)
    ? data.questions.map((item: Record<string, unknown>) => ({
        q: typeof item.q === 'string' ? item.q : '',
        why: typeof item.why === 'string' ? item.why : '',
      }))
    : [];

  const answers: ClarifyingAnswer[] = Array.isArray(data.answers)
    ? data.answers.map((item: Record<string, unknown>) => ({
        q: typeof item.q === 'string' ? item.q : '',
        answer: typeof item.answer === 'string' ? item.answer : '',
      }))
    : [];

  const rawUsage = (data.usage ?? {}) as Record<string, unknown>;

  return {
    id,
    title: typeof data.title === 'string' ? data.title : 'Untitled brief',
    request: typeof data.request === 'string' ? data.request : '',
    status: (typeof data.status === 'string' ? data.status : 'intake') as TaskStatus,
    clarifyCompleted: Boolean(data.clarifyCompleted),
    questions,
    answers,
    brief,
    rubric,
    assessmentDetected: Boolean(data.assessmentDetected),
    plan: mapPlan(data.plan),
    latestRunId: typeof data.latestRunId === 'string' ? data.latestRunId : null,
    currentAttempt: typeof data.currentAttempt === 'number' ? data.currentAttempt : 0,
    attemptCount: typeof data.attemptCount === 'number' ? data.attemptCount : 0,
    verificationPassed:
      typeof data.verificationPassed === 'boolean' ? data.verificationPassed : null,
    revisionLimitReached: Boolean(data.revisionLimitReached),
    errorMessage: typeof data.errorMessage === 'string' ? data.errorMessage : null,
    usage: {
      tokensIn: typeof rawUsage.tokensIn === 'number' ? rawUsage.tokensIn : 0,
      tokensOut: typeof rawUsage.tokensOut === 'number' ? rawUsage.tokensOut : 0,
      costUsd: typeof rawUsage.costUsd === 'number' ? rawUsage.costUsd : 0,
    },
    comparison: mapComparison(data.comparison),
    createdAtMs: timestampToMs(data.createdAt),
  };
}

function mapRunDoc(id: string, data: DocumentData): RunRecord {
  const rawTokens = (data.tokens ?? {}) as Record<string, unknown>;
  const codeChecks: CodeCheckResult[] = Array.isArray(data.codeChecks)
    ? data.codeChecks.map((item: Record<string, unknown>) => ({
        id: typeof item.id === 'string' ? item.id : '',
        fn: typeof item.fn === 'string' ? item.fn : 'quotes_exist',
        pass: Boolean(item.pass),
        detail: typeof item.detail === 'string' ? item.detail : '',
      }))
    : [];

  const scores: VerifierScore[] = Array.isArray(data.scores)
    ? data.scores.map((item: Record<string, unknown>) => ({
        id: typeof item.id === 'string' ? item.id : '',
        pass: Boolean(item.pass),
        evidence: typeof item.evidence === 'string' ? item.evidence : '',
        fix: typeof item.fix === 'string' ? item.fix : null,
        quoteValid: typeof item.quoteValid === 'boolean' ? item.quoteValid : undefined,
        verifierPass: typeof item.verifierPass === 'boolean' ? item.verifierPass : undefined,
        checkType: item.checkType === 'code' ? 'code' : item.checkType === 'llm' ? 'llm' : undefined,
        checkFn: typeof item.checkFn === 'string' ? item.checkFn : null,
      }))
    : [];

  const toolCalls: ToolCallLog[] = Array.isArray(data.toolCalls)
    ? data.toolCalls
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          name: typeof item.name === 'string' ? item.name : 'tool',
          args: item.args ?? null,
          resultSummary: typeof item.resultSummary === 'string' ? item.resultSummary : '',
          latencyMs: typeof item.latencyMs === 'number' ? item.latencyMs : 0,
        }))
    : [];

  return {
    id,
    variant: data.variant === 'baseline' ? 'baseline' : 'layer',
    attempt: typeof data.attempt === 'number' ? data.attempt : 1,
    runtime: (data.runtime === 'managed' ? 'managed' : 'direct') as WorkerRuntime,
    model: typeof data.model === 'string' ? data.model : '',
    thinking: (typeof data.thinking === 'string'
      ? data.thinking
      : 'medium') as RecordedThinkingLevel,
    skills: Array.isArray(data.skills)
      ? data.skills.filter((s): s is string => typeof s === 'string')
      : [],
    tools: Array.isArray(data.tools)
      ? data.tools.filter((t): t is string => typeof t === 'string')
      : [],
    workerPrompt: typeof data.workerPrompt === 'string' ? data.workerPrompt : '',
    earlierRunsSummary: typeof data.earlierRunsSummary === 'string' ? data.earlierRunsSummary : '',
    contextPackTokens: typeof data.contextPackTokens === 'number' ? data.contextPackTokens : 0,
    rawHistoryTokens: typeof data.rawHistoryTokens === 'number' ? data.rawHistoryTokens : 0,
    outputText: typeof data.outputText === 'string' ? data.outputText : '',
    tokens: {
      in: typeof rawTokens.in === 'number' ? rawTokens.in : 0,
      out: typeof rawTokens.out === 'number' ? rawTokens.out : 0,
      workerIn: typeof rawTokens.workerIn === 'number' ? rawTokens.workerIn : 0,
      workerOut: typeof rawTokens.workerOut === 'number' ? rawTokens.workerOut : 0,
      verifierIn: typeof rawTokens.verifierIn === 'number' ? rawTokens.verifierIn : 0,
      verifierOut: typeof rawTokens.verifierOut === 'number' ? rawTokens.verifierOut : 0,
    },
    costUsd: typeof data.costUsd === 'number' ? data.costUsd : 0,
    workerCostUsd: typeof data.workerCostUsd === 'number' ? data.workerCostUsd : 0,
    verifierCostUsd: typeof data.verifierCostUsd === 'number' ? data.verifierCostUsd : 0,
    latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0,
    workerLatencyMs: typeof data.workerLatencyMs === 'number' ? data.workerLatencyMs : 0,
    verifierLatencyMs: typeof data.verifierLatencyMs === 'number' ? data.verifierLatencyMs : 0,
    codeChecks,
    scores,
    toolCalls,
    overall: data.overall === 'pass' ? 'pass' : data.overall === 'revise' ? 'revise' : null,
    status: typeof data.status === 'string' ? data.status : 'running',
    createdAtMs: timestampToMs(data.createdAt),
  };
}

function defaultStageForTask(task: TaskRecord): PipelineStage {
  if (task.status === 'done') return 'deliver';
  if (task.status === 'running' || task.status === 'verifying' || task.status === 'failed') {
    return 'run';
  }
  if (task.status === 'planned' && task.plan) return 'plan';
  if (task.status === 'confirmed') return 'brief';
  if (!task.clarifyCompleted && task.questions.length > 0) return 'clarify';
  return 'brief';
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeTask, setActiveTask] = useState<TaskRecord | null>(null);
  const [thoughts, setThoughts] = useState<ThoughtRecord[]>([]);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [viewStage, setViewStage] = useState<PipelineStage>('intake');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevStatusRef = useRef<TaskStatus | null>(null);

  // Anonymous Firebase sign-in
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      if (nextUser) {
        setUser(nextUser);
        setAuthError(null);
      } else {
        signInAnonymously(auth).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : 'Anonymous sign-in failed';
          setAuthError(message);
        });
      }
    });
    return unsubscribe;
  }, []);

  // Subscribe to the user's task list with onSnapshot (read-only)
  useEffect(() => {
    if (!user) return;
    const tasksQuery = query(
      collection(db, 'users', user.uid, 'tasks'),
      orderBy('createdAt', 'desc'),
    );
    const unsubscribe = onSnapshot(
      tasksQuery,
      (snapshot) => {
        const nextTasks = snapshot.docs.map((d) => mapTaskDoc(d.id, d.data()));
        setTasks(nextTasks);
      },
      (err) => {
        setError(`Firestore listener error: ${err.message}`);
      },
    );
    return unsubscribe;
  }, [user]);

  // Subscribe to the active task document and its thoughts, checklist, and runs subcollections
  useEffect(() => {
    if (!user || !activeTaskId) {
      setActiveTask(null);
      setThoughts([]);
      setChecklist([]);
      setRuns([]);
      prevStatusRef.current = null;
      return;
    }

    const taskRef = doc(db, 'users', user.uid, 'tasks', activeTaskId);
    const unsubTask = onSnapshot(
      taskRef,
      (snap) => {
        if (!snap.exists()) {
          setActiveTask(null);
          return;
        }
        const mapped = mapTaskDoc(snap.id, snap.data());
        setActiveTask(mapped);

        const prevStatus = prevStatusRef.current;
        prevStatusRef.current = mapped.status;

        if (
          (prevStatus === 'running' || prevStatus === 'verifying') &&
          mapped.status === 'done'
        ) {
          setViewStage((cur) => (cur === 'run' || cur === 'verify' ? 'deliver' : cur));
        }
      },
      (err) => {
        setError(`Failed to sync brief: ${err.message}`);
      },
    );

    const thoughtsQuery = query(
      collection(db, 'users', user.uid, 'tasks', activeTaskId, 'thoughts'),
      orderBy('createdAt', 'asc'),
    );
    const unsubThoughts = onSnapshot(
      thoughtsQuery,
      (snap) => {
        setThoughts(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              runId: typeof data.runId === 'string' ? data.runId : '',
              stage: typeof data.stage === 'string' ? data.stage : 'planner',
              attempt: typeof data.attempt === 'number' ? data.attempt : 0,
              summary: typeof data.summary === 'string' ? data.summary : '',
              createdAtMs: timestampToMs(data.createdAt),
            };
          }),
        );
      },
      () => {
        // Non-blocking: thoughts are optional
      },
    );

    const checklistQuery = query(
      collection(db, 'users', user.uid, 'tasks', activeTaskId, 'checklist'),
      orderBy('order', 'asc'),
    );
    const unsubChecklist = onSnapshot(
      checklistQuery,
      (snap) => {
        setChecklist(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              label: typeof data.label === 'string' ? data.label : d.id,
              status: (typeof data.status === 'string' ? data.status : 'todo') as ChecklistStatus,
              evidence: typeof data.evidence === 'string' ? data.evidence : '',
              attempt: typeof data.attempt === 'number' ? data.attempt : 0,
              order: typeof data.order === 'number' ? data.order : 0,
            };
          }),
        );
      },
      () => {
        // Non-blocking
      },
    );

    const runsQuery = query(
      collection(db, 'users', user.uid, 'tasks', activeTaskId, 'runs'),
      orderBy('attempt', 'asc'),
    );
    const unsubRuns = onSnapshot(
      runsQuery,
      (snap) => {
        const mapped = snap.docs
          .map((d) => mapRunDoc(d.id, d.data()))
          .filter((r) => r.variant === 'layer');
        setRuns(mapped);
      },
      () => {
        // Non-blocking
      },
    );

    return () => {
      unsubTask();
      unsubThoughts();
      unsubChecklist();
      unsubRuns();
    };
  }, [user, activeTaskId]);

  function handleStartNew() {
    setActiveTaskId(null);
    setActiveTask(null);
    setThoughts([]);
    setChecklist([]);
    setRuns([]);
    prevStatusRef.current = null;
    setViewStage('intake');
    setError(null);
  }

  function handleSelectTask(taskId: string) {
    const found = tasks.find((t) => t.id === taskId) ?? null;
    prevStatusRef.current = found?.status ?? null;
    setActiveTaskId(taskId);
    setError(null);
    if (found) {
      setActiveTask(found);
      setViewStage(defaultStageForTask(found));
    }
  }

  async function handleIntakeSubmit(request: string) {
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const res = await createTask(user, request);
      setActiveTaskId(res.taskId);
      setViewStage(res.clarifyCompleted ? 'brief' : 'clarify');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to draft brief');
    } finally {
      setBusy(false);
    }
  }

  async function handleAnswersSubmit(answers: ClarifyingAnswer[]) {
    if (!user || !activeTaskId) return;
    setBusy(true);
    setError(null);
    try {
      await submitAnswers(user, activeTaskId, answers);
      setViewStage('brief');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update brief');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmBrief(brief: BriefDetails, rubric: RubricItem[]) {
    if (!user || !activeTaskId) return;
    setBusy(true);
    setError(null);
    try {
      await confirmBrief(user, activeTaskId, brief, rubric);
      setViewStage('plan');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to confirm brief and build plan');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartRun(options: StartRunOptions) {
    if (!user || !activeTaskId) return;
    setBusy(true);
    setError(null);
    try {
      await startTaskRun(user, activeTaskId, options);
      setViewStage('run');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to launch background run');
    } finally {
      setBusy(false);
    }
  }

  async function handleStartCompare(includeTools: boolean) {
    if (!user || !activeTaskId) return;
    setBusy(true);
    setError(null);
    try {
      await startTaskCompare(user, activeTaskId, { includeTools });
      setViewStage('compare');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to start blind comparison');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevealCompare() {
    if (!user || !activeTaskId) return;
    setError(null);
    try {
      await revealTaskCompare(user, activeTaskId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to reveal comparison');
    }
  }

  const effectiveStage: PipelineStage = activeTask ? viewStage : 'intake';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-group">
            <h1 className="brand-name">Brief</h1>
            <span className="brand-tagline">Specify and verify before running</span>
          </div>
          <div className="topbar-actions">
            {activeTask && (
              <button type="button" className="btn btn-small" onClick={handleStartNew}>
                New brief
              </button>
            )}
            <span className="uid-chip" title="Anonymous Firebase UID">
              uid: {user ? user.uid : authError ? 'auth error' : 'signing in...'}
            </span>
          </div>
        </div>
      </header>

      <StageStepper
        activeStage={effectiveStage}
        task={activeTask}
        runs={runs}
        onSelectStage={(stage) => {
          setError(null);
          setViewStage(stage);
        }}
      />

      <main
        className={`workspace-grid${effectiveStage === 'compare' ? ' workspace-grid-compare' : ''}`}
      >
        <div>
          {authError && (
            <div className="banner banner-error" role="alert">
              Firebase sign-in failed: {authError}. Check src/firebaseConfig.ts and ensure Anonymous
              Authentication is enabled.
            </div>
          )}

          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}

          {effectiveStage === 'intake' && (
            <IntakePanel
              key={activeTask ? activeTask.id : 'new-intake'}
              initialRequest={activeTask?.request ?? ''}
              readOnly={Boolean(activeTask)}
              submitting={busy}
              onSubmit={handleIntakeSubmit}
              onStartNew={handleStartNew}
            />
          )}

          {effectiveStage === 'clarify' && activeTask && (
            <ClarifyPanel
              task={activeTask}
              submitting={busy}
              onSubmitAnswers={handleAnswersSubmit}
              onSkipToBrief={() => setViewStage('brief')}
            />
          )}

          {effectiveStage === 'brief' && activeTask && (
            <BriefCard
              task={activeTask}
              submitting={busy}
              onConfirm={handleConfirmBrief}
              onViewPlan={() => setViewStage('plan')}
              onStartNew={handleStartNew}
            />
          )}

          {effectiveStage === 'plan' && activeTask && (
            <PlanCard
              task={activeTask}
              submitting={busy}
              onRun={handleStartRun}
              onViewTrace={() => setViewStage('run')}
            />
          )}

          {(effectiveStage === 'run' || effectiveStage === 'verify') && activeTask && (
            <RunTracePanel
              task={activeTask}
              checklist={checklist}
              runs={runs}
              thoughts={thoughts}
              onViewDeliver={() => setViewStage('deliver')}
              onBackToPlan={() => setViewStage('plan')}
            />
          )}

          {effectiveStage === 'deliver' && activeTask && (
            <DeliverPanel
              task={activeTask}
              runs={runs}
              onViewTrace={() => setViewStage('run')}
              onCompare={() => setViewStage('compare')}
              onStartNew={handleStartNew}
            />
          )}

          {effectiveStage === 'compare' && activeTask && (
            <ComparePanel
              task={activeTask}
              runs={runs}
              busy={busy}
              onStartCompare={handleStartCompare}
              onReveal={handleRevealCompare}
              onViewDeliver={() => setViewStage('deliver')}
              onStartNew={handleStartNew}
            />
          )}

          {activeTaskId && !activeTask && (
            <section className="stage-sheet" aria-live="polite">
              <div className="progress-bar">
                <div className="progress-bar-fill" />
              </div>
              <p className="empty-note">Loading brief from Firestore...</p>
            </section>
          )}
        </div>

        <TraceRail
          task={activeTask}
          checklist={checklist}
          runs={runs}
          thoughts={thoughts}
          tasks={tasks}
          onSelectTask={handleSelectTask}
        />
      </main>
    </div>
  );
}
