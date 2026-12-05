import { randomInt } from 'node:crypto';
import { FieldValue, getFirestore, type DocumentReference } from 'firebase-admin/firestore';
import {
  DETERMINISTIC_PLAN_CHECK_FNS,
  extractExamTaskConstraints,
  parseExamPrepPlan,
  runRubricCodeChecks,
} from './checks.js';
import type { ModelConfig } from './env.js';
import { runBlindGrader } from './grader.js';
import { fetchNtuModsExams, type NtuModsExamRecord } from './tools.js';
import type {
  BlueprintToolName,
  BriefDetails,
  ClarifyingAnswer,
  CodeCheckResult,
  ComparePublicSlot,
  CompareRevealInfo,
  CompareSlotMetrics,
  CompareVariant,
  ExecutionPlan,
  RecordedThinkingLevel,
  RubricItem,
  TaskComparisonState,
  UsageTotals,
  VerifierScore,
} from './types.js';
import { runBaselineWorker } from './worker.js';

/**
 * Top-level Firestore collection that is strictly server-only.
 * firestore.rules only allows client reads under `users/{uid}/{document=**}`,
 * so no client can read the A/B mapping before calling POST /api/tasks/:id/compare/reveal.
 */
const COMPARE_SECRETS_COLLECTION = 'compareSecrets';
const MAX_FIRESTORE_OUTPUT_CHARS = 400_000;

interface CompareSecretDoc {
  uid: string;
  taskId: string;
  compareId: string;
  baselineRunId: string;
  mapping: {
    A: CompareVariant;
    B: CompareVariant;
  };
  metrics: {
    A: CompareSlotMetrics;
    B: CompareSlotMetrics;
  };
  baselineScores: VerifierScore[];
  baselineCodeChecks: CodeCheckResult[];
}

export interface ComparePipelineArgs {
  uid: string;
  taskId: string;
  compareId: string;
  models: ModelConfig;
  rawRequest: string;
  answers: ClarifyingAnswer[];
  brief: BriefDetails;
  rubric: RubricItem[];
  plan: ExecutionPlan;
  includeTools: boolean;
  initialUsage: UsageTotals;
  totalUsageBeforeCompare: UsageTotals;
}

function secretDocId(uid: string, taskId: string): string {
  return `${uid}__${taskId}`;
}

function truncateForFirestore(text: string): string {
  if (text.length <= MAX_FIRESTORE_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_FIRESTORE_OUTPUT_CHARS)}\n\n[Output truncated for Firestore 1 MiB record limit]`;
}

function addUsage(base: UsageTotals, tokensIn: number, tokensOut: number, costUsd: number): UsageTotals {
  return {
    tokensIn: base.tokensIn + tokensIn,
    tokensOut: base.tokensOut + tokensOut,
    costUsd: Number((base.costUsd + costUsd).toFixed(6)),
  };
}

async function clearPreviousBaselineRuns(taskRef: DocumentReference): Promise<void> {
  const db = getFirestore();
  const snap = await taskRef.collection('runs').where('variant', '==', 'baseline').get();
  if (snap.empty) return;
  const batch = db.batch();
  for (const docSnap of snap.docs) {
    batch.delete(docSnap.ref);
  }
  await batch.commit();
}

interface LayerRunSummary {
  outputText: string;
  model: string;
  thinking: RecordedThinkingLevel;
  attempts: number;
  totalToolCalls: number;
  totalLayerLatencyMs: number;
  workerOnlyTokensIn: number;
  workerOnlyTokensOut: number;
  workerOnlyCostUsd: number;
  workerOnlyLatencyMs: number;
}

async function loadLatestLayerSummary(
  taskRef: DocumentReference,
  fallbackModel: string,
  fallbackThinking: RecordedThinkingLevel,
): Promise<LayerRunSummary> {
  const snap = await taskRef.collection('runs').where('variant', '==', 'layer').get();
  const docs = snap.docs
    .map((d) => ({ id: d.id, data: d.data() }))
    .sort((a, b) => {
      const attA = typeof a.data.attempt === 'number' ? a.data.attempt : 0;
      const attB = typeof b.data.attempt === 'number' ? b.data.attempt : 0;
      return attA - attB;
    });

  const withOutput = docs.filter(
    (d) => typeof d.data.outputText === 'string' && d.data.outputText.trim().length > 0,
  );
  if (withOutput.length === 0) {
    throw new Error('No completed Brief deliverable found to compare against.');
  }

  const latest = withOutput[withOutput.length - 1].data;
  let totalLayerLatencyMs = 0;
  let totalToolCalls = 0;
  let workerOnlyTokensIn = 0;
  let workerOnlyTokensOut = 0;
  let workerOnlyCostUsd = 0;
  let workerOnlyLatencyMs = 0;

  for (const entry of docs) {
    const d = entry.data;
    totalLayerLatencyMs += typeof d.latencyMs === 'number' ? d.latencyMs : 0;
    totalToolCalls += Array.isArray(d.toolCalls) ? d.toolCalls.length : 0;
    const rawTokens =
      d.tokens && typeof d.tokens === 'object' ? (d.tokens as Record<string, unknown>) : {};
    workerOnlyTokensIn += typeof rawTokens.workerIn === 'number' ? rawTokens.workerIn : 0;
    workerOnlyTokensOut += typeof rawTokens.workerOut === 'number' ? rawTokens.workerOut : 0;
    workerOnlyCostUsd += typeof d.workerCostUsd === 'number' ? d.workerCostUsd : 0;
    workerOnlyLatencyMs += typeof d.workerLatencyMs === 'number' ? d.workerLatencyMs : 0;
  }

  return {
    outputText: String(latest.outputText),
    model: typeof latest.model === 'string' && latest.model ? latest.model : fallbackModel,
    thinking:
      typeof latest.thinking === 'string' && latest.thinking
        ? (latest.thinking as RecordedThinkingLevel)
        : fallbackThinking,
    attempts: docs.length,
    totalToolCalls,
    totalLayerLatencyMs,
    workerOnlyTokensIn,
    workerOnlyTokensOut,
    workerOnlyCostUsd: Number(workerOnlyCostUsd.toFixed(6)),
    workerOnlyLatencyMs,
  };
}

/**
 * Runs M4 Compare in the background after POST /api/tasks/:id/compare returns 202:
 *  1. Runs raw-prompt baseline on same WORKER_MODEL, thinking level, and tools (no brief/skills/verify).
 *  2. Randomizes A/B order using crypto.randomInt and stores mapping ONLY in server-private `compareSecrets`.
 *  3. Runs a brand-new blind grader session on GRADER_MODEL (instructed to ignore length) + deterministic quotes_exist.
 *  4. Publishes ONLY blind A/B outputs and scores to Firestore until the user triggers Reveal.
 */
export async function executeComparePipeline(args: ComparePipelineArgs): Promise<void> {
  const db = getFirestore();
  const taskRef = db.collection('users').doc(args.uid).collection('tasks').doc(args.taskId);
  const secretRef = db.collection(COMPARE_SECRETS_COLLECTION).doc(secretDocId(args.uid, args.taskId));

  let cumulativeUsage: UsageTotals = {
    tokensIn: args.totalUsageBeforeCompare.tokensIn,
    tokensOut: args.totalUsageBeforeCompare.tokensOut,
    costUsd: args.totalUsageBeforeCompare.costUsd,
  };

  const baselineTools: BlueprintToolName[] = args.includeTools
    ? args.plan.tools.filter((t) => t.enabled !== false).map((t) => t.name)
    : [];

  const baseState: TaskComparisonState = {
    compareId: args.compareId,
    status: 'running_baseline',
    includeTools: args.includeTools,
    baselineModel: args.models.worker,
    baselineThinking: args.plan.worker.thinking,
    baselineTools,
    graderModel: args.models.decisionsEnabled ? args.models.decisionsModel : args.models.grader,
    graderSource: args.models.decisionsEnabled ? 'decisions' : 'neon',
    graderFallbackError: null,
    graderTokensIn: 0,
    graderTokensOut: 0,
    graderCostUsd: 0,
    graderLatencyMs: 0,
    slotA: null,
    slotB: null,
    winner: null,
    rationale: '',
    winner_request: null,
    rationale_request: '',
    revealed: null,
    errorMessage: null,
  };

  try {
    const [layerSummary] = await Promise.all([
      loadLatestLayerSummary(taskRef, args.models.worker, args.plan.worker.thinking),
      clearPreviousBaselineRuns(taskRef),
      secretRef.delete().catch(() => undefined),
    ]);

    // 1. Run baseline with the user's ORIGINAL raw prompt only.
    const baselineRes = await runBaselineWorker({
      model: args.models.worker,
      thinking: args.plan.worker.thinking,
      enabledTools: baselineTools,
      rawPrompt: args.rawRequest,
    });

    cumulativeUsage = addUsage(
      cumulativeUsage,
      baselineRes.tokensIn,
      baselineRes.tokensOut,
      baselineRes.costUsd,
    );

    const baselineOutputStored = truncateForFirestore(baselineRes.outputText);
    const baselineRunRef = taskRef.collection('runs').doc();

    await Promise.all([
      baselineRunRef.set({
        variant: 'baseline',
        attempt: 1,
        runtime: args.plan.worker.runtime,
        model: args.models.worker,
        thinking: baselineRes.thinking,
        skills: [],
        tools: baselineTools,
        workerPrompt: '',
        earlierRunsSummary: '',
        prompt: args.rawRequest,
        contextPackTokens: 0,
        rawHistoryTokens: 0,
        outputText: baselineOutputStored,
        outputRef: null,
        tokens: {
          in: baselineRes.tokensIn,
          out: baselineRes.tokensOut,
          workerIn: baselineRes.tokensIn,
          workerOut: baselineRes.tokensOut,
          verifierIn: 0,
          verifierOut: 0,
        },
        costUsd: baselineRes.costUsd,
        workerCostUsd: baselineRes.costUsd,
        verifierCostUsd: 0,
        latencyMs: baselineRes.latencyMs,
        workerLatencyMs: baselineRes.latencyMs,
        verifierLatencyMs: 0,
        codeChecks: [],
        scores: [],
        toolCalls: baselineRes.toolCalls,
        overall: null,
        status: 'done',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }),
      taskRef.collection('thoughts').add({
        runId: baselineRunRef.id,
        stage: 'baseline',
        attempt: 1,
        summary: baselineRes.thoughtSummary,
        createdAt: FieldValue.serverTimestamp(),
      }),
      taskRef.update({
        comparison: {
          ...baseState,
          status: 'grading',
          baselineThinking: baselineRes.thinking,
        },
        usage: cumulativeUsage,
        updatedAt: FieldValue.serverTimestamp(),
      }),
    ]);

    // 2. Assign A and B in cryptographically random order (stored server-only).
    const briefIsA = randomInt(0, 2) === 0;
    const mapping: { A: CompareVariant; B: CompareVariant } = briefIsA
      ? { A: 'brief', B: 'baseline' }
      : { A: 'baseline', B: 'brief' };

    const outputA = briefIsA ? layerSummary.outputText : baselineRes.outputText;
    const outputB = briefIsA ? baselineRes.outputText : layerSummary.outputText;

    // Brief workflow metrics reflect the FULL Brief pipeline usage before compare started
    // (intake + clarify + plan + context packs + worker attempts + verifiers) — honest accounting!
    const briefMetrics: CompareSlotMetrics = {
      tokensIn: args.initialUsage.tokensIn,
      tokensOut: args.initialUsage.tokensOut,
      costUsd: args.initialUsage.costUsd,
      latencyMs: layerSummary.totalLayerLatencyMs,
      model: layerSummary.model,
      thinking: layerSummary.thinking,
      toolCallCount: layerSummary.totalToolCalls,
      attempts: layerSummary.attempts,
      workerOnlyTokensIn: layerSummary.workerOnlyTokensIn,
      workerOnlyTokensOut: layerSummary.workerOnlyTokensOut,
      workerOnlyCostUsd: layerSummary.workerOnlyCostUsd,
      workerOnlyLatencyMs: layerSummary.workerOnlyLatencyMs,
    };

    const baselineMetrics: CompareSlotMetrics = {
      tokensIn: baselineRes.tokensIn,
      tokensOut: baselineRes.tokensOut,
      costUsd: baselineRes.costUsd,
      latencyMs: baselineRes.latencyMs,
      model: args.models.worker,
      thinking: baselineRes.thinking,
      toolCallCount: baselineRes.toolCalls.length,
      attempts: 1,
    };

    const metricsBySlot = {
      A: briefIsA ? briefMetrics : baselineMetrics,
      B: briefIsA ? baselineMetrics : briefMetrics,
    };

    // 3. Run deterministic code checks on BOTH Output A and Output B before the blind grader.
    const hasDeterministicCodeChecks = args.rubric.some(
      (r) =>
        r.check.type === 'code' &&
        r.check.fn !== null &&
        DETERMINISTIC_PLAN_CHECK_FNS.has(r.check.fn),
    );
    let sharedOfficialExams: Map<string, NtuModsExamRecord> | undefined;
    if (hasDeterministicCodeChecks) {
      const constraints = extractExamTaskConstraints({
        brief: args.brief,
        rubric: args.rubric,
        answers: args.answers,
        rawRequest: args.rawRequest,
      });
      const planA = parseExamPrepPlan(outputA);
      const planB = parseExamPrepPlan(outputB);
      const unionModules = Array.from(
        new Set([
          ...constraints.modules,
          ...(planA ? planA.exams.map((e) => e.module.toUpperCase()) : []),
          ...(planA ? planA.plan.map((b) => b.module.toUpperCase()) : []),
          ...(planB ? planB.exams.map((e) => e.module.toUpperCase()) : []),
          ...(planB ? planB.plan.map((b) => b.module.toUpperCase()) : []),
        ]),
      );
      if (unionModules.length > 0) {
        try {
          sharedOfficialExams = await fetchNtuModsExams(unionModules);
        } catch {
          sharedOfficialExams = undefined;
        }
      }
    }

    const [codeChecksA, codeChecksB] = await Promise.all([
      runRubricCodeChecks({
        outputText: outputA,
        rubric: args.rubric,
        brief: args.brief,
        answers: args.answers,
        rawRequest: args.rawRequest,
        prefetchedExams: sharedOfficialExams,
      }),
      runRubricCodeChecks({
        outputText: outputB,
        rubric: args.rubric,
        brief: args.brief,
        answers: args.answers,
        rawRequest: args.rawRequest,
        prefetchedExams: sharedOfficialExams,
      }),
    ]);

    // 4. Run blind grader (Decisions API when enabled, with automatic Neon fallback).
    const gradeRes = await runBlindGrader({
      graderModel: args.models.grader,
      decisionsEnabled: args.models.decisionsEnabled,
      rawRequest: args.rawRequest,
      brief: args.brief,
      rubric: args.rubric,
      outputA,
      outputB,
      codeChecksA,
      codeChecksB,
    });

    cumulativeUsage = addUsage(
      cumulativeUsage,
      gradeRes.tokensIn,
      gradeRes.tokensOut,
      gradeRes.costUsd,
    );

    const baselineSlotResult = briefIsA ? gradeRes.slotB : gradeRes.slotA;

    const secretPayload: CompareSecretDoc = {
      uid: args.uid,
      taskId: args.taskId,
      compareId: args.compareId,
      baselineRunId: baselineRunRef.id,
      mapping,
      metrics: metricsBySlot,
      baselineScores: baselineSlotResult.scores,
      baselineCodeChecks: baselineSlotResult.codeChecks,
    };

    const slotA: ComparePublicSlot = {
      label: 'A',
      outputText: truncateForFirestore(outputA),
      scores: gradeRes.slotA.scores,
      codeChecks: gradeRes.slotA.codeChecks,
      passedCount: gradeRes.slotA.passedCount,
      totalCount: gradeRes.slotA.totalCount,
      weightedPct: gradeRes.slotA.weightedPct,
      validQuoteCount: gradeRes.slotA.validQuoteCount,
    };

    const slotB: ComparePublicSlot = {
      label: 'B',
      outputText: truncateForFirestore(outputB),
      scores: gradeRes.slotB.scores,
      codeChecks: gradeRes.slotB.codeChecks,
      passedCount: gradeRes.slotB.passedCount,
      totalCount: gradeRes.slotB.totalCount,
      weightedPct: gradeRes.slotB.weightedPct,
      validQuoteCount: gradeRes.slotB.validQuoteCount,
    };

    const readyComparison: TaskComparisonState = {
      compareId: args.compareId,
      status: 'ready',
      includeTools: args.includeTools,
      baselineModel: args.models.worker,
      baselineThinking: baselineRes.thinking,
      baselineTools,
      graderModel: gradeRes.graderModel,
      graderSource: gradeRes.graderSource,
      graderFallbackError: gradeRes.fallbackError ?? null,
      graderTokensIn: gradeRes.tokensIn,
      graderTokensOut: gradeRes.tokensOut,
      graderCostUsd: gradeRes.costUsd,
      graderLatencyMs: gradeRes.latencyMs,
      slotA,
      slotB,
      winner: gradeRes.winner,
      rationale: gradeRes.rationale,
      winner_request: gradeRes.winner_request,
      rationale_request: gradeRes.rationale_request,
      revealed: null,
      errorMessage: null,
    };

    // Save mapping strictly to server-only collection first, then publish blind result.
    await secretRef.set({
      ...secretPayload,
      createdAt: FieldValue.serverTimestamp(),
    });

    const finalizeWrites: Promise<unknown>[] = [
      taskRef.collection('messages').add({
        role: 'grader',
        text: gradeRes.rawText,
        model: gradeRes.graderModel,
        thinking: gradeRes.graderSource === 'decisions' ? null : 'high',
        tokensIn: gradeRes.tokensIn,
        tokensOut: gradeRes.tokensOut,
        createdAt: FieldValue.serverTimestamp(),
      }),
      taskRef.collection('thoughts').add({
        runId: args.compareId,
        stage: 'grader',
        attempt: 1,
        summary: gradeRes.thoughtSummary,
        createdAt: FieldValue.serverTimestamp(),
      }),
      taskRef.update({
        comparison: readyComparison,
        usage: cumulativeUsage,
        updatedAt: FieldValue.serverTimestamp(),
      }),
    ];
    if (gradeRes.decisionsTraceSummary && gradeRes.fallbackError) {
      finalizeWrites.push(
        taskRef.collection('thoughts').add({
          runId: args.compareId,
          stage: 'decisions-grader-fallback',
          attempt: 1,
          summary: gradeRes.decisionsTraceSummary,
          createdAt: FieldValue.serverTimestamp(),
        }),
      );
    }
    await Promise.all(finalizeWrites);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Blind comparison failed';
    console.error(`[compare] task=${args.taskId} failed:`, err);
    await taskRef.update({
      comparison: {
        ...baseState,
        status: 'failed',
        errorMessage: message,
      },
      usage: cumulativeUsage,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
}

/**
 * Reveals the server-stored A/B mapping and honest per-side metrics for a completed comparison.
 */
export async function revealComparison(
  uid: string,
  taskId: string,
): Promise<{ compareId: string; revealed: CompareRevealInfo }> {
  const db = getFirestore();
  const taskRef = db.collection('users').doc(uid).collection('tasks').doc(taskId);
  const secretRef = db.collection(COMPARE_SECRETS_COLLECTION).doc(secretDocId(uid, taskId));

  const [taskSnap, secretSnap] = await Promise.all([taskRef.get(), secretRef.get()]);
  if (!taskSnap.exists) {
    throw new Error('Task not found');
  }

  const taskData = taskSnap.data() as Record<string, unknown>;
  const currentComparison =
    taskData.comparison && typeof taskData.comparison === 'object'
      ? (taskData.comparison as TaskComparisonState)
      : null;

  if (!currentComparison) {
    throw new Error('No comparison exists for this task yet');
  }

  if (currentComparison.status === 'revealed' && currentComparison.revealed) {
    return {
      compareId: currentComparison.compareId,
      revealed: currentComparison.revealed,
    };
  }

  if (currentComparison.status !== 'ready') {
    throw new Error(`Comparison is not ready to reveal (status: ${currentComparison.status})`);
  }

  if (!secretSnap.exists) {
    throw new Error('Comparison mapping not found on server; please re-run Compare');
  }

  const secret = secretSnap.data() as CompareSecretDoc;
  if (secret.uid !== uid || secret.taskId !== taskId) {
    throw new Error('Comparison mapping ownership mismatch');
  }

  const revealed: CompareRevealInfo = {
    mapping: secret.mapping,
    metrics: secret.metrics,
    revealedAtMs: Date.now(),
  };

  const baselineRunRef = secret.baselineRunId
    ? taskRef.collection('runs').doc(secret.baselineRunId)
    : null;

  await Promise.all([
    taskRef.update({
      'comparison.status': 'revealed',
      'comparison.revealed': revealed,
      updatedAt: FieldValue.serverTimestamp(),
    }),
    baselineRunRef
      ? baselineRunRef
          .update({
            scores: secret.baselineScores,
            codeChecks: secret.baselineCodeChecks,
            updatedAt: FieldValue.serverTimestamp(),
          })
          .catch(() => undefined)
      : Promise.resolve(),
  ]);

  return {
    compareId: secret.compareId,
    revealed,
  };
}
