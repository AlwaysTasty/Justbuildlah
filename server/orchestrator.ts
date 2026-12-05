import { FieldValue, getFirestore, type DocumentReference } from 'firebase-admin/firestore';
import {
  applyQuotesExistChecks,
  DETERMINISTIC_PLAN_CHECK_FNS,
  runRubricCodeChecks,
} from './checks.js';
import { buildContextPack, type PriorAttemptContext } from './contextPack.js';
import type { ModelConfig } from './env.js';
import { getSkillsByNames } from './skills.js';
import type {
  BriefDetails,
  ChecklistStatus,
  ClarifyingAnswer,
  CodeCheckResult,
  ExecutionPlan,
  RubricItem,
  UsageTotals,
  VerifierScore,
} from './types.js';
import { runVerifier } from './verifier.js';
import { runDirectWorker } from './worker.js';

const MAX_REVISIONS = 2;
const MAX_ATTEMPTS = 1 + MAX_REVISIONS; // Initial attempt + at most 2 revisions
const MAX_FIRESTORE_OUTPUT_CHARS = 400_000;

export interface RunPipelineArgs {
  uid: string;
  taskId: string;
  models: ModelConfig;
  rawRequest: string;
  answers: ClarifyingAnswer[];
  brief: BriefDetails;
  rubric: RubricItem[];
  plan: ExecutionPlan;
  assessmentDetected: boolean;
  initialUsage: UsageTotals;
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

async function setChecklistItem(
  taskRef: DocumentReference,
  id: string,
  item: {
    label: string;
    status: ChecklistStatus;
    evidence: string;
    attempt: number;
    order: number;
  },
): Promise<void> {
  await taskRef
    .collection('checklist')
    .doc(id)
    .set(
      {
        label: item.label,
        status: item.status,
        evidence: item.evidence,
        attempt: item.attempt,
        order: item.order,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
}

async function recordThought(
  taskRef: DocumentReference,
  entry: {
    runId: string;
    stage: string;
    attempt: number;
    summary: string;
  },
): Promise<void> {
  await taskRef.collection('thoughts').add({
    runId: entry.runId,
    stage: entry.stage,
    attempt: entry.attempt,
    summary: entry.summary,
    createdAt: FieldValue.serverTimestamp(),
  });
}

async function clearPreviousLayerRunState(taskRef: DocumentReference): Promise<void> {
  const db = getFirestore();
  const [checklistSnap, runsSnap] = await Promise.all([
    taskRef.collection('checklist').get(),
    taskRef.collection('runs').where('variant', '==', 'layer').get(),
  ]);
  if (checklistSnap.empty && runsSnap.empty) return;
  const batch = db.batch();
  for (const docSnap of checklistSnap.docs) {
    batch.delete(docSnap.ref);
  }
  for (const docSnap of runsSnap.docs) {
    batch.delete(docSnap.ref);
  }
  await batch.commit();
}

async function computeRawHistoryTokens(taskRef: DocumentReference): Promise<number> {
  const snap = await taskRef.collection('messages').get();
  let total = 0;
  for (const docSnap of snap.docs) {
    const data = docSnap.data();
    const tokensIn = typeof data.tokensIn === 'number' ? data.tokensIn : 0;
    const tokensOut = typeof data.tokensOut === 'number' ? data.tokensOut : 0;
    const text = typeof data.text === 'string' ? data.text : '';
    total += tokensIn + tokensOut > 0 ? tokensIn + tokensOut : estimateTokensFromText(text);
  }
  return total;
}

async function listAttachedFileRefs(taskRef: DocumentReference): Promise<string[]> {
  const snap = await taskRef.collection('files').get();
  return snap.docs
    .map((d) => {
      const data = d.data();
      const name = typeof data.name === 'string' ? data.name : d.id;
      const storagePath = typeof data.storagePath === 'string' ? data.storagePath : '';
      return storagePath ? `${name} (${storagePath})` : name;
    })
    .filter((entry) => entry.length > 0);
}

function addUsage(base: UsageTotals, tokensIn: number, tokensOut: number, costUsd: number): UsageTotals {
  return {
    tokensIn: base.tokensIn + tokensIn,
    tokensOut: base.tokensOut + tokensOut,
    costUsd: Number((base.costUsd + costUsd).toFixed(6)),
  };
}

function truncateForFirestore(text: string): { outputText: string; truncated: boolean } {
  if (text.length <= MAX_FIRESTORE_OUTPUT_CHARS) {
    return { outputText: text, truncated: false };
  }
  return {
    outputText: `${text.slice(0, MAX_FIRESTORE_OUTPUT_CHARS)}\n\n[Output truncated for Firestore 1 MiB record limit]`,
    truncated: true,
  };
}

function mergeScoresInRubricOrder(
  rubric: RubricItem[],
  codeScores: VerifierScore[],
  llmScores: VerifierScore[],
): VerifierScore[] {
  const byId = new Map<string, VerifierScore>();
  for (const s of llmScores) byId.set(s.id, s);
  for (const s of codeScores) byId.set(s.id, s);

  const ordered: VerifierScore[] = [];
  const seen = new Set<string>();
  for (const item of rubric) {
    const found = byId.get(item.id);
    if (found) {
      ordered.push(found);
      seen.add(item.id);
    }
  }
  for (const [id, score] of byId.entries()) {
    if (!seen.has(id)) ordered.push(score);
  }
  return ordered;
}

/**
 * Executes the M2/M5 pipeline in the background after POST /api/tasks/:id/run returns 202:
 *   context pack (§10) -> direct worker (WORKER_MODEL @ plan.worker.thinking + skills + tools/MCP)
 *   -> deterministic code checks (checks.ts, run BEFORE verifier)
 *   -> independent verifier (NEW session on VERIFIER_MODEL for remaining llm criteria)
 *   -> quotes_exist on every llm quote
 *   -> revise at most 2 times.
 */
export async function executeTaskPipeline(args: RunPipelineArgs): Promise<void> {
  const db = getFirestore();
  const taskRef = db.collection('users').doc(args.uid).collection('tasks').doc(args.taskId);

  let cumulativeUsage: UsageTotals = {
    tokensIn: args.initialUsage.tokensIn,
    tokensOut: args.initialUsage.tokensOut,
    costUsd: args.initialUsage.costUsd,
  };

  try {
    await clearPreviousLayerRunState(taskRef);

    const enabledSkillNames = args.plan.skills
      .filter((s) => s.enabled !== false)
      .map((s) => s.name);
    const chosenSkills = getSkillsByNames(enabledSkillNames);
    const enabledTools = args.plan.tools
      .filter((t) => t.enabled !== false)
      .map((t) => t.name);
    const fileRefs = await listAttachedFileRefs(taskRef);

    const deterministicRubricCount = args.rubric.filter(
      (item) =>
        item.check.type === 'code' &&
        item.check.fn !== null &&
        DETERMINISTIC_PLAN_CHECK_FNS.has(item.check.fn),
    ).length;

    const priorAttempts: PriorAttemptContext[] = [];
    let latestRunId = '';
    let verificationPassed = false;
    let attemptsCompleted = 0;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const orderBase = (attempt - 1) * 10;
      const runRef = taskRef.collection('runs').doc();
      const runId = runRef.id;
      latestRunId = runId;
      attemptsCompleted = attempt;

      const packCheckId = `a${attempt}-pack`;
      const workerCheckId = `a${attempt}-worker`;
      const codeCheckId = `a${attempt}-code`;
      const verifyCheckId = `a${attempt}-verify`;
      const quotesCheckId = `a${attempt}-quotes`;

      await Promise.all([
        taskRef.update({
          status: 'running',
          currentAttempt: attempt,
          latestRunId: runId,
          errorMessage: null,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        setChecklistItem(taskRef, packCheckId, {
          label: `Attempt ${attempt}: Build fresh context pack`,
          status: 'doing',
          evidence:
            attempt === 1
              ? 'Assembling brief, rubric, and active skills (no raw history).'
              : 'Compressing prior attempt & verifier feedback into <= 300 tokens...',
          attempt,
          order: orderBase + 1,
        }),
        setChecklistItem(taskRef, workerCheckId, {
          label: `Attempt ${attempt}: Run worker (${args.plan.worker.model} @ ${args.plan.worker.thinking})`,
          status: 'todo',
          evidence: `Waiting for context pack · skills: ${chosenSkills.map((s) => s.name).join(', ') || 'none'} · tools: ${enabledTools.join(', ') || 'none'}`,
          attempt,
          order: orderBase + 2,
        }),
        ...(deterministicRubricCount > 0
          ? [
              setChecklistItem(taskRef, codeCheckId, {
                label: `Attempt ${attempt}: Deterministic code checks (${deterministicRubricCount})`,
                status: 'todo',
                evidence: 'Pending worker output (runs before LLM verifier)',
                attempt,
                order: orderBase + 3,
              }),
            ]
          : []),
        setChecklistItem(taskRef, verifyCheckId, {
          label: `Attempt ${attempt}: Independent verifier (${args.models.verifier}, new session)`,
          status: 'todo',
          evidence: 'Pending worker output & code checks',
          attempt,
          order: orderBase + 4,
        }),
        setChecklistItem(taskRef, quotesCheckId, {
          label: `Attempt ${attempt}: Verify evidence quotes (quotes_exist)`,
          status: 'todo',
          evidence: 'Pending verifier scores',
          attempt,
          order: orderBase + 5,
        }),
      ]);

      // 1. Build §10 context pack (never sends raw history to the worker).
      const rawHistoryTokens = await computeRawHistoryTokens(taskRef);
      const pack = await buildContextPack({
        plannerModel: args.models.planner,
        brief: args.brief,
        rubric: args.rubric,
        chosenSkillNames: chosenSkills.map((s) => s.name),
        fileRefs,
        outputFormat: args.plan.output_format,
        assessmentDetected: args.assessmentDetected,
        priorAttempts,
      });

      if (pack.summaryTokensIn > 0 || pack.summaryTokensOut > 0) {
        cumulativeUsage = addUsage(
          cumulativeUsage,
          pack.summaryTokensIn,
          pack.summaryTokensOut,
          pack.summaryCostUsd,
        );
        await recordThought(taskRef, {
          runId,
          stage: 'context-pack',
          attempt,
          summary: pack.summaryThought,
        });
      }

      await Promise.all([
        setChecklistItem(taskRef, packCheckId, {
          label: `Attempt ${attempt}: Build fresh context pack`,
          status: 'done',
          evidence:
            attempt === 1
              ? `Pack ready (${chosenSkills.length} skill(s) injected; ${rawHistoryTokens.toLocaleString()} history tokens kept out of worker context).`
              : `Compressed prior feedback into <= 300 tokens (${pack.earlierRunsSummary.length} chars) vs ${rawHistoryTokens.toLocaleString()} history tokens.`,
          attempt,
          order: orderBase + 1,
        }),
        setChecklistItem(taskRef, workerCheckId, {
          label: `Attempt ${attempt}: Run worker (${args.plan.worker.model} @ ${args.plan.worker.thinking})`,
          status: 'doing',
          evidence: `Running direct worker with ${chosenSkills.length} skill(s) and ${enabledTools.length} tool(s)${enabledTools.length > 0 ? ` (${enabledTools.join(', ')})` : ''}...`,
          attempt,
          order: orderBase + 2,
        }),
        runRef.set({
          variant: 'layer',
          attempt,
          runtime: args.plan.worker.runtime,
          model: args.plan.worker.model,
          thinking: args.plan.worker.thinking,
          skills: chosenSkills.map((s) => s.name),
          tools: enabledTools,
          workerPrompt: args.plan.worker_prompt,
          earlierRunsSummary: pack.earlierRunsSummary,
          prompt: '',
          contextPackTokens: 0,
          rawHistoryTokens,
          outputText: '',
          outputRef: null,
          tokens: {
            in: pack.summaryTokensIn,
            out: pack.summaryTokensOut,
            workerIn: 0,
            workerOut: 0,
            verifierIn: 0,
            verifierOut: 0,
          },
          costUsd: pack.summaryCostUsd,
          latencyMs: pack.summaryLatencyMs,
          codeChecks: [],
          scores: [],
          overall: null,
          toolCalls: [],
          status: 'running',
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }),
      ]);

      // 2. Run fresh direct worker on WORKER_MODEL at plan.worker.thinking (with MCP + built-in tools).
      const workerRes = await runDirectWorker({
        model: args.plan.worker.model,
        thinking: args.plan.worker.thinking,
        skills: chosenSkills,
        enabledTools,
        workerPrompt: args.plan.worker_prompt,
        contextPackText: pack.packText,
        outputFormat: args.plan.output_format,
      });

      cumulativeUsage = addUsage(
        cumulativeUsage,
        workerRes.tokensIn,
        workerRes.tokensOut,
        workerRes.costUsd,
      );

      const { outputText: storedOutputText } = truncateForFirestore(workerRes.outputText);

      await Promise.all([
        recordThought(taskRef, {
          runId,
          stage: 'worker',
          attempt,
          summary: workerRes.thoughtSummary,
        }),
        taskRef.collection('messages').add({
          role: 'worker',
          text: storedOutputText,
          model: args.plan.worker.model,
          thinking: workerRes.thinking,
          tokensIn: workerRes.tokensIn,
          tokensOut: workerRes.tokensOut,
          createdAt: FieldValue.serverTimestamp(),
        }),
        runRef.update({
          thinking: workerRes.thinking,
          prompt: workerRes.combinedInput,
          contextPackTokens: workerRes.tokensIn,
          outputText: storedOutputText,
          toolCalls: workerRes.toolCalls,
          tokens: {
            in: pack.summaryTokensIn + workerRes.tokensIn,
            out: pack.summaryTokensOut + workerRes.tokensOut,
            workerIn: workerRes.tokensIn,
            workerOut: workerRes.tokensOut,
            verifierIn: 0,
            verifierOut: 0,
          },
          costUsd: Number((pack.summaryCostUsd + workerRes.costUsd).toFixed(6)),
          workerCostUsd: workerRes.costUsd,
          latencyMs: pack.summaryLatencyMs + workerRes.latencyMs,
          workerLatencyMs: workerRes.latencyMs,
          status: 'verifying',
          updatedAt: FieldValue.serverTimestamp(),
        }),
        taskRef.update({
          status: 'verifying',
          usage: cumulativeUsage,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        setChecklistItem(taskRef, workerCheckId, {
          label: `Attempt ${attempt}: Run worker (${args.plan.worker.model} @ ${workerRes.thinking})`,
          status: 'done',
          evidence: `${workerRes.tokensIn.toLocaleString()} in / ${workerRes.tokensOut.toLocaleString()} out · $${workerRes.costUsd.toFixed(4)} · ${(workerRes.latencyMs / 1000).toFixed(1)}s${workerRes.toolCalls.length > 0 ? ` · ${workerRes.toolCalls.length} tool call(s)` : ''}`,
          attempt,
          order: orderBase + 2,
        }),
        ...(deterministicRubricCount > 0
          ? [
              setChecklistItem(taskRef, codeCheckId, {
                label: `Attempt ${attempt}: Deterministic code checks (${deterministicRubricCount})`,
                status: 'doing',
                evidence: 'Running exam-prep code checks against live NTUMods MCP & constraints...',
                attempt,
                order: orderBase + 3,
              }),
            ]
          : []),
      ]);

      // 3. Run deterministic code checks BEFORE the independent LLM verifier (BLUEPRINT §6.6 & §9).
      const codeRes = await runRubricCodeChecks({
        outputText: workerRes.outputText,
        rubric: args.rubric,
        brief: args.brief,
        answers: args.answers,
        rawRequest: args.rawRequest,
      });

      const codePassedCount = codeRes.codeChecks.filter((c) => c.pass).length;
      const llmRubricCount = Math.max(0, args.rubric.length - codeRes.codeChecks.length);

      await Promise.all([
        ...(codeRes.codeChecks.length > 0
          ? [
              runRef.update({
                codeChecks: codeRes.codeChecks,
                updatedAt: FieldValue.serverTimestamp(),
              }),
              setChecklistItem(taskRef, codeCheckId, {
                label: `Attempt ${attempt}: Deterministic code checks (${codeRes.codeChecks.length})`,
                status: codeRes.allPassed ? 'done' : 'failed',
                evidence: `${codePassedCount}/${codeRes.codeChecks.length} passed: ${codeRes.codeChecks.map((c) => `${c.fn} ${c.pass ? '✓' : '✗'}`).join(', ')}`,
                attempt,
                order: orderBase + 3,
              }),
            ]
          : []),
        setChecklistItem(taskRef, verifyCheckId, {
          label: `Attempt ${attempt}: Independent verifier (${args.models.verifier}, new session)`,
          status: 'doing',
          evidence:
            llmRubricCount > 0
              ? `Scoring ${llmRubricCount} LLM rubric criterion(s) in a fresh session (with ${codeRes.codeChecks.length} pre-run code checks)...`
              : 'All rubric criteria verified in code; finalizing verifier stage...',
          attempt,
          order: orderBase + 4,
        }),
      ]);

      // 4. Run independent verifier (brand-new session on VERIFIER_MODEL) on remaining llm criteria.
      const verifierRes = await runVerifier({
        verifierModel: args.models.verifier,
        brief: args.brief,
        rubric: args.rubric,
        workerOutput: workerRes.outputText,
        codeCheckResults: codeRes.codeChecks,
      });

      cumulativeUsage = addUsage(
        cumulativeUsage,
        verifierRes.tokensIn,
        verifierRes.tokensOut,
        verifierRes.costUsd,
      );

      const initialLlmPassCount = verifierRes.output.scores.filter((s) => s.pass).length;

      await Promise.all([
        recordThought(taskRef, {
          runId,
          stage: 'verifier',
          attempt,
          summary: verifierRes.thoughtSummary,
        }),
        ...(verifierRes.tokensIn > 0 || verifierRes.tokensOut > 0
          ? [
              taskRef.collection('messages').add({
                role: 'verifier',
                text: verifierRes.rawText,
                model: args.models.verifier,
                thinking: 'high',
                tokensIn: verifierRes.tokensIn,
                tokensOut: verifierRes.tokensOut,
                createdAt: FieldValue.serverTimestamp(),
              }),
            ]
          : []),
        setChecklistItem(taskRef, verifyCheckId, {
          label: `Attempt ${attempt}: Independent verifier (${args.models.verifier}, new session)`,
          status: 'done',
          evidence:
            verifierRes.output.scores.length > 0
              ? `${initialLlmPassCount}/${verifierRes.output.scores.length} LLM criteria passed · $${verifierRes.costUsd.toFixed(4)} · ${(verifierRes.latencyMs / 1000).toFixed(1)}s`
              : 'No separate LLM criteria (all criteria checked deterministically in code).',
          attempt,
          order: orderBase + 4,
        }),
        setChecklistItem(taskRef, quotesCheckId, {
          label: `Attempt ${attempt}: Verify evidence quotes (quotes_exist)`,
          status: 'doing',
          evidence:
            verifierRes.output.scores.length > 0
              ? `Checking ${verifierRes.output.scores.length} LLM evidence quote(s) verbatim against output...`
              : 'No LLM quotes to verify.',
          attempt,
          order: orderBase + 5,
        }),
      ]);

      // 5. Deterministic quotes_exist check on every LLM verifier evidence quote.
      const {
        scores: checkedLlmScores,
        codeChecks: quoteChecks,
        allQuotesValid,
      } = applyQuotesExistChecks(workerRes.outputText, verifierRes.output.scores);

      const mergedScores = mergeScoresInRubricOrder(
        args.rubric,
        codeRes.codeScores,
        checkedLlmScores,
      );
      const mergedCodeChecks: CodeCheckResult[] = [...codeRes.codeChecks, ...quoteChecks];

      const passedAfterAll = mergedScores.filter((s) => s.pass).length;
      const validQuoteCount = quoteChecks.filter((c) => c.pass).length;
      const finalOverall: 'pass' | 'revise' =
        codeRes.allPassed &&
        allQuotesValid &&
        mergedScores.length > 0 &&
        mergedScores.every((s) => s.pass)
          ? 'pass'
          : 'revise';

      const attemptTokensIn = pack.summaryTokensIn + workerRes.tokensIn + verifierRes.tokensIn;
      const attemptTokensOut = pack.summaryTokensOut + workerRes.tokensOut + verifierRes.tokensOut;
      const attemptCostUsd = Number(
        (pack.summaryCostUsd + workerRes.costUsd + verifierRes.costUsd).toFixed(6),
      );
      const attemptLatencyMs = pack.summaryLatencyMs + workerRes.latencyMs + verifierRes.latencyMs;

      await Promise.all([
        runRef.update({
          tokens: {
            in: attemptTokensIn,
            out: attemptTokensOut,
            workerIn: workerRes.tokensIn,
            workerOut: workerRes.tokensOut,
            verifierIn: verifierRes.tokensIn,
            verifierOut: verifierRes.tokensOut,
          },
          costUsd: attemptCostUsd,
          verifierCostUsd: verifierRes.costUsd,
          latencyMs: attemptLatencyMs,
          verifierLatencyMs: verifierRes.latencyMs,
          codeChecks: mergedCodeChecks,
          scores: mergedScores,
          overall: finalOverall,
          status: 'done',
          updatedAt: FieldValue.serverTimestamp(),
        }),
        taskRef.update({
          usage: cumulativeUsage,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        setChecklistItem(taskRef, quotesCheckId, {
          label: `Attempt ${attempt}: Verify evidence quotes (quotes_exist)`,
          status: allQuotesValid ? 'done' : 'failed',
          evidence:
            quoteChecks.length === 0
              ? `No LLM quotes required · Final verdict: ${finalOverall} (${passedAfterAll}/${mergedScores.length} passed)`
              : allQuotesValid
                ? `${validQuoteCount}/${quoteChecks.length} quotes verified verbatim · Final verdict: ${finalOverall} (${passedAfterAll}/${mergedScores.length} passed)`
                : `${validQuoteCount}/${quoteChecks.length} quotes verified; missing quotes forced failure · Final verdict: revise`,
          attempt,
          order: orderBase + 5,
        }),
      ]);

      if (finalOverall === 'pass') {
        verificationPassed = true;
        break;
      }

      priorAttempts.push({
        attempt,
        outputPreview: workerRes.outputText,
        scores: mergedScores,
        codeChecks: mergedCodeChecks,
      });
    }

    const revisionLimitReached = !verificationPassed && attemptsCompleted >= MAX_ATTEMPTS;

    await Promise.all([
      setChecklistItem(taskRef, 'finalize', {
        label: 'Finalize deliverable and scorecard',
        status: verificationPassed ? 'done' : 'failed',
        evidence: verificationPassed
          ? `All code checks, rubric criteria, and quotes_exist checks passed on attempt ${attemptsCompleted}/${MAX_ATTEMPTS}.`
          : `Stopped after ${MAX_REVISIONS} revisions (${attemptsCompleted} total attempts). Deliverable and scorecard ready for review.`,
        attempt: attemptsCompleted,
        order: 999,
      }),
      taskRef.update({
        status: 'done',
        latestRunId,
        attemptCount: attemptsCompleted,
        verificationPassed,
        revisionLimitReached,
        usage: cumulativeUsage,
        briefUsage: cumulativeUsage,
        updatedAt: FieldValue.serverTimestamp(),
      }),
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Background run failed';
    console.error(`[orchestrator] task=${args.taskId} failed:`, err);
    await Promise.all([
      setChecklistItem(taskRef, 'finalize', {
        label: 'Pipeline error',
        status: 'failed',
        evidence: message,
        attempt: 0,
        order: 999,
      }),
      taskRef.update({
        status: 'failed',
        errorMessage: message,
        usage: cumulativeUsage,
        updatedAt: FieldValue.serverTimestamp(),
      }),
    ]);
  }
}
