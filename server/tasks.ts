import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import type { AuthenticatedRequest } from './auth.js';
import { executeComparePipeline, revealComparison } from './compare.js';
import type { ModelConfig } from './env.js';
import { executeTaskPipeline } from './orchestrator.js';
import { runPlannerAnswer, runPlannerIntake, runPlannerPlan } from './planner.js';
import { estimateCostUsd, normalizeThinkingLevel } from './pricing.js';
import { listSkillCatalog } from './skills.js';
import type {
  BlueprintToolName,
  BriefDetails,
  ClarifyingAnswer,
  ClarifyingQuestion,
  ExecutionPlan,
  RubricItem,
  UsageTotals,
} from './types.js';

function deriveTitle(objective: string, fallbackRequest: string): string {
  const source = (objective || fallbackRequest).trim().replace(/\s+/g, ' ');
  return source.length > 84 ? `${source.slice(0, 81)}...` : source || 'Untitled brief';
}

function sanitizeBrief(input: unknown, fallback: BriefDetails): BriefDetails {
  if (!input || typeof input !== 'object') return fallback;
  const obj = input as Record<string, unknown>;
  const constraints = Array.isArray(obj.constraints)
    ? obj.constraints
        .filter((c): c is string => typeof c === 'string')
        .map((c) => c.trim())
        .filter((c) => c.length > 0)
    : fallback.constraints;

  return {
    objective: typeof obj.objective === 'string' ? obj.objective.trim() : fallback.objective,
    deliverable: typeof obj.deliverable === 'string' ? obj.deliverable.trim() : fallback.deliverable,
    audience: typeof obj.audience === 'string' ? obj.audience.trim() : fallback.audience,
    constraints,
  };
}

function sanitizeRubric(input: unknown, fallback: RubricItem[]): RubricItem[] {
  if (!Array.isArray(input)) return fallback;
  return input
    .map((item, idx): RubricItem | null => {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, unknown>;
      const criterion = typeof rec.criterion === 'string' ? rec.criterion.trim() : '';
      if (!criterion) return null;
      const id =
        typeof rec.id === 'string' && rec.id.trim().length > 0 ? rec.id.trim() : `r${idx + 1}`;
      const weight =
        typeof rec.weight === 'number' && Number.isFinite(rec.weight) && rec.weight > 0
          ? rec.weight
          : 1;
      const checkRec =
        rec.check && typeof rec.check === 'object' ? (rec.check as Record<string, unknown>) : {};
      const type = checkRec.type === 'code' ? 'code' : 'llm';
      const fn =
        type === 'code' && typeof checkRec.fn === 'string' && checkRec.fn.trim().length > 0
          ? checkRec.fn.trim()
          : null;
      return { id, criterion, weight, check: { type, fn } };
    })
    .filter((item): item is RubricItem => item !== null);
}

function normalizeAnswers(
  rawAnswers: unknown,
  questions: ClarifyingQuestion[],
): ClarifyingAnswer[] {
  if (Array.isArray(rawAnswers)) {
    return rawAnswers
      .map((entry, idx): ClarifyingAnswer | null => {
        if (typeof entry === 'string') {
          const q = questions[idx]?.q ?? `Question ${idx + 1}`;
          return { q, answer: entry.trim() };
        }
        if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>;
          const q =
            typeof rec.q === 'string' && rec.q.trim()
              ? rec.q.trim()
              : (questions[idx]?.q ?? `Question ${idx + 1}`);
          const answer = typeof rec.answer === 'string' ? rec.answer.trim() : '';
          return { q, answer };
        }
        return null;
      })
      .filter((entry): entry is ClarifyingAnswer => entry !== null && entry.answer.length > 0);
  }

  if (rawAnswers && typeof rawAnswers === 'object') {
    const rec = rawAnswers as Record<string, unknown>;
    return Object.entries(rec)
      .map(([q, val]) => ({
        q: q.trim(),
        answer: typeof val === 'string' ? val.trim() : '',
      }))
      .filter((entry) => entry.q.length > 0 && entry.answer.length > 0);
  }

  return [];
}

const RUN_LOCK_MS = 10 * 60 * 1000;

function readTimestampMs(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === 'string') {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof raw === 'object') {
    const obj = raw as {
      toMillis?: () => number;
      toDate?: () => Date;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof obj.toMillis === 'function') {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    if (typeof obj.toDate === 'function') {
      const ms = obj.toDate().getTime();
      return Number.isFinite(ms) ? ms : null;
    }
    const secs =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : null;
    if (secs !== null && Number.isFinite(secs)) {
      return secs * 1000;
    }
  }
  return null;
}

function readUsage(raw: unknown): UsageTotals {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    tokensIn: typeof obj.tokensIn === 'number' && Number.isFinite(obj.tokensIn) ? obj.tokensIn : 0,
    tokensOut:
      typeof obj.tokensOut === 'number' && Number.isFinite(obj.tokensOut) ? obj.tokensOut : 0,
    costUsd: typeof obj.costUsd === 'number' && Number.isFinite(obj.costUsd) ? obj.costUsd : 0,
  };
}

function applyPlanOverrides(
  basePlan: ExecutionPlan,
  body: unknown,
  models: ModelConfig,
): ExecutionPlan {
  const rec = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};

  let nextSkills = basePlan.skills.map((s) => ({ ...s, enabled: s.enabled !== false }));
  if (Array.isArray(rec.enabledSkills)) {
    const enabledSet = new Set(
      rec.enabledSkills.filter((v): v is string => typeof v === 'string').map((v) => v.trim()),
    );
    nextSkills = nextSkills.map((s) => ({ ...s, enabled: enabledSet.has(s.name) }));
  }

  let nextTools = basePlan.tools.map((t) => ({ ...t, enabled: t.enabled !== false }));
  if (Array.isArray(rec.enabledTools)) {
    const enabledSet = new Set(
      rec.enabledTools.filter((v): v is string => typeof v === 'string').map((v) => v.trim()),
    );
    nextTools = nextTools.map((t) => ({
      ...t,
      name: t.name as BlueprintToolName,
      enabled: enabledSet.has(t.name),
    }));
  }

  const nextThinking =
    typeof rec.thinking === 'string'
      ? normalizeThinkingLevel(rec.thinking)
      : normalizeThinkingLevel(basePlan.worker.thinking);

  return {
    ...basePlan,
    skills: nextSkills,
    tools: nextTools,
    worker: {
      ...basePlan.worker,
      runtime: models.workerRuntime,
      model: models.worker,
      thinking: nextThinking,
    },
  };
}

export function createTasksRouter(models: ModelConfig): Router {
  const router = Router();
  const db = getFirestore();

  router.post('/tasks', async (req: AuthenticatedRequest, res) => {
    const uid = req.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const rawRequest = typeof req.body?.request === 'string' ? req.body.request.trim() : '';
    if (!rawRequest) {
      res.status(400).json({ error: 'Request text is required' });
      return;
    }

    try {
      const result = await runPlannerIntake(models.planner, rawRequest, {
        decisionsEnabled: models.decisionsEnabled,
      });
      const { questions, brief: plannerBrief, assessment_detected } = result.output;
      const brief: BriefDetails = {
        objective: plannerBrief.objective,
        deliverable: plannerBrief.deliverable,
        audience: plannerBrief.audience,
        constraints: plannerBrief.constraints,
      };
      const rubric = plannerBrief.rubric;
      const clarifyCompleted = questions.length === 0;
      const title = deriveTitle(brief.objective, rawRequest);
      const plannerCostUsd = estimateCostUsd(models.planner, result.tokensIn, result.tokensOut);
      const totalTokensIn = result.tokensIn + (result.decisionsTokensIn ?? 0);
      const totalTokensOut = result.tokensOut + (result.decisionsTokensOut ?? 0);
      const costUsd = Number((plannerCostUsd + (result.decisionsCostUsd ?? 0)).toFixed(6));

      const tasksCol = db.collection('users').doc(uid).collection('tasks');
      const taskRef = tasksCol.doc();

      await taskRef.set({
        title,
        request: rawRequest,
        status: 'clarify',
        clarifyCompleted,
        questions,
        answers: [],
        brief,
        rubric,
        assessmentDetected: assessment_detected,
        coachModeDecision: result.coachModeDecision ?? null,
        plan: null,
        latestRunId: null,
        attemptCount: 0,
        verificationPassed: null,
        revisionLimitReached: false,
        errorMessage: null,
        usage: {
          tokensIn: totalTokensIn,
          tokensOut: totalTokensOut,
          costUsd,
        },
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      const messagesCol = taskRef.collection('messages');
      const writes: Promise<unknown>[] = [
        messagesCol.add({
          role: 'user',
          text: rawRequest,
          model: null,
          thinking: null,
          tokensIn: 0,
          tokensOut: 0,
          createdAt: FieldValue.serverTimestamp(),
        }),
        messagesCol.add({
          role: 'planner',
          text: result.rawText,
          model: models.planner,
          thinking: 'high',
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          createdAt: FieldValue.serverTimestamp(),
        }),
        taskRef.collection('thoughts').add({
          runId: 'intake',
          stage: 'intake',
          attempt: 0,
          summary: result.thoughtSummary,
          createdAt: FieldValue.serverTimestamp(),
        }),
      ];
      if (result.decisionsTraceSummary) {
        writes.push(
          taskRef.collection('thoughts').add({
            runId: 'intake',
            stage: result.decisionsFallbackError
              ? 'decisions-intake-fallback'
              : 'decisions-intake',
            attempt: 0,
            summary: result.decisionsTraceSummary,
            createdAt: FieldValue.serverTimestamp(),
          }),
        );
      }
      await Promise.all(writes);

      res.status(201).json({
        taskId: taskRef.id,
        title,
        status: 'clarify',
        clarifyCompleted,
        questions,
        brief,
        rubric,
        assessment_detected,
        coachModeDecision: result.coachModeDecision ?? null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create task';
      res.status(500).json({ error: message });
    }
  });

  router.post('/tasks/:id/answer', async (req: AuthenticatedRequest, res) => {
    const uid = req.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const taskId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!taskId) {
      res.status(400).json({ error: 'Task ID is required' });
      return;
    }
    const taskRef = db.collection('users').doc(uid).collection('tasks').doc(taskId);

    try {
      const snap = await taskRef.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }

      const data = snap.data() as Record<string, unknown>;
      const existingQuestions = Array.isArray(data.questions)
        ? (data.questions as ClarifyingQuestion[])
        : [];
      const answers = normalizeAnswers(req.body?.answers, existingQuestions);

      if (answers.length === 0) {
        res.status(400).json({ error: 'At least one answer is required' });
        return;
      }

      const currentBrief = sanitizeBrief(data.brief, {
        objective: '',
        deliverable: '',
        audience: '',
        constraints: [],
      });
      const currentRubric = sanitizeRubric(data.rubric, []);
      const originalRequest = typeof data.request === 'string' ? data.request : '';

      const result = await runPlannerAnswer(models.planner, {
        request: originalRequest,
        questions: existingQuestions,
        answers,
        currentBrief,
        currentRubric,
      });

      const { brief: plannerBrief, assessment_detected } = result.output;
      const existingCoachDecision =
        data.coachModeDecision && typeof data.coachModeDecision === 'object'
          ? (data.coachModeDecision as Record<string, unknown>)
          : null;
      const finalAssessmentDetected =
        existingCoachDecision?.source === 'decisions'
          ? Boolean(data.assessmentDetected)
          : assessment_detected;
      const brief: BriefDetails = {
        objective: plannerBrief.objective,
        deliverable: plannerBrief.deliverable,
        audience: plannerBrief.audience,
        constraints: plannerBrief.constraints,
      };
      const rubric = plannerBrief.rubric;
      const title = deriveTitle(brief.objective, originalRequest);

      const prevUsage = readUsage(data.usage);
      const callCostUsd = estimateCostUsd(models.planner, result.tokensIn, result.tokensOut);
      const nextUsage: UsageTotals = {
        tokensIn: prevUsage.tokensIn + result.tokensIn,
        tokensOut: prevUsage.tokensOut + result.tokensOut,
        costUsd: Number((prevUsage.costUsd + callCostUsd).toFixed(6)),
      };

      await taskRef.update({
        title,
        status: 'clarify',
        clarifyCompleted: true,
        answers,
        brief,
        rubric,
        assessmentDetected: finalAssessmentDetected,
        usage: nextUsage,
        updatedAt: FieldValue.serverTimestamp(),
      });

      const messagesCol = taskRef.collection('messages');
      await Promise.all([
        messagesCol.add({
          role: 'user',
          text: answers.map((a) => `${a.q}: ${a.answer}`).join('\n'),
          model: null,
          thinking: null,
          tokensIn: 0,
          tokensOut: 0,
          createdAt: FieldValue.serverTimestamp(),
        }),
        messagesCol.add({
          role: 'planner',
          text: result.rawText,
          model: models.planner,
          thinking: 'high',
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          createdAt: FieldValue.serverTimestamp(),
        }),
        taskRef.collection('thoughts').add({
          runId: 'clarify',
          stage: 'clarify',
          attempt: 0,
          summary: result.thoughtSummary,
          createdAt: FieldValue.serverTimestamp(),
        }),
      ]);

      res.json({
        taskId,
        title,
        status: 'clarify',
        clarifyCompleted: true,
        brief,
        rubric,
        assessment_detected: finalAssessmentDetected,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update brief';
      res.status(500).json({ error: message });
    }
  });

  router.post('/tasks/:id/confirm', async (req: AuthenticatedRequest, res) => {
    const uid = req.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const taskId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!taskId) {
      res.status(400).json({ error: 'Task ID is required' });
      return;
    }
    const taskRef = db.collection('users').doc(uid).collection('tasks').doc(taskId);

    try {
      const snap = await taskRef.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }

      const data = snap.data() as Record<string, unknown>;
      const existingBrief = sanitizeBrief(data.brief, {
        objective: '',
        deliverable: '',
        audience: '',
        constraints: [],
      });
      const existingRubric = sanitizeRubric(data.rubric, []);

      const nextBrief = req.body?.brief ? sanitizeBrief(req.body.brief, existingBrief) : existingBrief;
      const nextRubric = req.body?.rubric
        ? sanitizeRubric(req.body.rubric, existingRubric)
        : existingRubric;

      if (!nextBrief.objective) {
        res.status(400).json({ error: 'Brief objective cannot be empty' });
        return;
      }

      const originalRequest = typeof data.request === 'string' ? data.request : '';
      const answers = Array.isArray(data.answers) ? (data.answers as ClarifyingAnswer[]) : [];
      const assessmentDetected = Boolean(data.assessmentDetected);
      const title = deriveTitle(nextBrief.objective, originalRequest);

      // Persist confirmed brief first before generating the execution plan.
      await taskRef.update({
        title,
        status: 'confirmed',
        clarifyCompleted: true,
        brief: nextBrief,
        rubric: nextRubric,
        updatedAt: FieldValue.serverTimestamp(),
      });

      // Load skills catalog (ONLY name and description are shown to the planner).
      const skillCatalog = listSkillCatalog();

      const planResult = await runPlannerPlan(models, {
        request: originalRequest,
        brief: nextBrief,
        rubric: nextRubric,
        answers,
        assessmentDetected,
        skillCatalog,
      });

      const prevUsage = readUsage(data.usage);
      const nextUsage: UsageTotals = {
        tokensIn: prevUsage.tokensIn + planResult.tokensIn + planResult.decisionsTokensIn,
        tokensOut: prevUsage.tokensOut + planResult.tokensOut + planResult.decisionsTokensOut,
        costUsd: Number(
          (prevUsage.costUsd + planResult.costUsd + planResult.decisionsCostUsd).toFixed(6),
        ),
      };

      const planWrites: Promise<unknown>[] = [
        taskRef.update({
          title,
          status: 'planned',
          brief: nextBrief,
          rubric: nextRubric,
          plan: planResult.plan,
          usage: nextUsage,
          errorMessage: null,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        taskRef.collection('messages').add({
          role: 'planner',
          text: planResult.rawText,
          model: models.planner,
          thinking: 'high',
          tokensIn: planResult.tokensIn,
          tokensOut: planResult.tokensOut,
          createdAt: FieldValue.serverTimestamp(),
        }),
        taskRef.collection('thoughts').add({
          runId: 'plan',
          stage: 'plan',
          attempt: 0,
          summary: planResult.thoughtSummary,
          createdAt: FieldValue.serverTimestamp(),
        }),
      ];
      if (planResult.decisionsTraceSummary) {
        planWrites.push(
          taskRef.collection('thoughts').add({
            runId: 'plan',
            stage: planResult.decisionsFallbackError ? 'decisions-plan-fallback' : 'decisions-plan',
            attempt: 0,
            summary: planResult.decisionsTraceSummary,
            createdAt: FieldValue.serverTimestamp(),
          }),
        );
      }
      await Promise.all(planWrites);

      res.json({
        taskId,
        title,
        status: 'planned',
        brief: nextBrief,
        rubric: nextRubric,
        plan: planResult.plan,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to confirm brief and build plan';
      res.status(500).json({ error: message });
    }
  });

  router.post('/tasks/:id/run', async (req: AuthenticatedRequest, res) => {
    const uid = req.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const taskId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!taskId) {
      res.status(400).json({ error: 'Task ID is required' });
      return;
    }
    const taskRef = db.collection('users').doc(uid).collection('tasks').doc(taskId);

    try {
      const snap = await taskRef.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }

      const data = snap.data() as Record<string, unknown>;
      const status = typeof data.status === 'string' ? data.status : 'intake';
      const updatedAtMs = readTimestampMs(data.updatedAt);
      if (
        (status === 'running' || status === 'verifying') &&
        updatedAtMs !== null &&
        Date.now() - updatedAtMs < RUN_LOCK_MS
      ) {
        res.status(409).json({ error: 'A run is already in progress for this task' });
        return;
      }

      if (!data.plan || typeof data.plan !== 'object') {
        res.status(400).json({ error: 'Confirm the brief to generate a plan before running' });
        return;
      }

      const brief = sanitizeBrief(data.brief, {
        objective: '',
        deliverable: '',
        audience: '',
        constraints: [],
      });
      const rubric = sanitizeRubric(data.rubric, []);
      const basePlan = data.plan as ExecutionPlan;
      const activePlan = applyPlanOverrides(basePlan, req.body, models);
      const initialUsage = readUsage(data.usage);

      await taskRef.update({
        status: 'running',
        plan: activePlan,
        currentAttempt: 1,
        verificationPassed: null,
        revisionLimitReached: false,
        comparison: null,
        errorMessage: null,
        updatedAt: FieldValue.serverTimestamp(),
      });

      const originalRequest = typeof data.request === 'string' ? data.request : '';
      const answers = Array.isArray(data.answers) ? (data.answers as ClarifyingAnswer[]) : [];

      // Kick off background execution and immediately return 202 (BLUEPRINT §7 & §13).
      void executeTaskPipeline({
        uid,
        taskId,
        models,
        rawRequest: originalRequest,
        answers,
        brief,
        rubric,
        plan: activePlan,
        assessmentDetected: Boolean(data.assessmentDetected),
        initialUsage,
      }).catch((bgErr: unknown) => {
        console.error(`[run] Unhandled background error for task=${taskId}:`, bgErr);
      });

      res.status(202).json({
        taskId,
        status: 'running',
        accepted: true,
        runtime: activePlan.worker.runtime,
        model: activePlan.worker.model,
        thinking: activePlan.worker.thinking,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start background run';
      res.status(500).json({ error: message });
    }
  });

  router.post('/tasks/:id/compare', async (req: AuthenticatedRequest, res) => {
    const uid = req.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const taskId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!taskId) {
      res.status(400).json({ error: 'Task ID is required' });
      return;
    }
    const taskRef = db.collection('users').doc(uid).collection('tasks').doc(taskId);

    try {
      const snap = await taskRef.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }

      const data = snap.data() as Record<string, unknown>;
      const status = typeof data.status === 'string' ? data.status : 'intake';
      if (status === 'running' || status === 'verifying') {
        res.status(409).json({ error: 'Wait for the Brief pipeline run to finish before comparing' });
        return;
      }

      if (!data.plan || typeof data.plan !== 'object') {
        res.status(400).json({ error: 'Run the Brief plan first before starting Compare' });
        return;
      }

      const layerRunsSnap = await taskRef
        .collection('runs')
        .where('variant', '==', 'layer')
        .get();
      const hasLayerOutput = layerRunsSnap.docs.some((d) => {
        const out = d.data().outputText;
        return typeof out === 'string' && out.trim().length > 0;
      });
      if (!hasLayerOutput) {
        res.status(400).json({ error: 'No completed Brief deliverable found to compare against' });
        return;
      }

      const existingCompare =
        data.comparison && typeof data.comparison === 'object'
          ? (data.comparison as Record<string, unknown>)
          : null;
      const existingCompareStatus =
        existingCompare && typeof existingCompare.status === 'string'
          ? existingCompare.status
          : null;
      const updatedAtMs = readTimestampMs(data.updatedAt);
      if (
        (existingCompareStatus === 'running_baseline' || existingCompareStatus === 'grading') &&
        updatedAtMs !== null &&
        Date.now() - updatedAtMs < RUN_LOCK_MS
      ) {
        res.status(409).json({ error: 'A blind comparison is already running for this task' });
        return;
      }

      const rawRequest = typeof data.request === 'string' ? data.request.trim() : '';
      if (!rawRequest) {
        res.status(400).json({ error: 'Original user prompt is missing on this task' });
        return;
      }

      const brief = sanitizeBrief(data.brief, {
        objective: '',
        deliverable: '',
        audience: '',
        constraints: [],
      });
      const rubric = sanitizeRubric(data.rubric, []);
      const plan = applyPlanOverrides(data.plan as ExecutionPlan, {}, models);
      const includeTools = req.body?.includeTools !== false;
      const baselineTools = includeTools
        ? plan.tools.filter((t) => t.enabled !== false).map((t) => t.name)
        : [];

      const initialUsage = readUsage(data.usage);
      const briefUsage = data.briefUsage ? readUsage(data.briefUsage) : initialUsage;
      const compareId = randomUUID();

      await taskRef.update({
        briefUsage,
        comparison: {
          compareId,
          status: 'running_baseline',
          includeTools,
          baselineModel: models.worker,
          baselineThinking: plan.worker.thinking,
          baselineTools,
          graderModel: models.decisionsEnabled ? models.decisionsModel : models.grader,
          graderSource: models.decisionsEnabled ? 'decisions' : 'neon',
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
        },
        updatedAt: FieldValue.serverTimestamp(),
      });

      const answers = Array.isArray(data.answers) ? (data.answers as ClarifyingAnswer[]) : [];

      // Kick off background baseline + blind grader and immediately return 202 (BLUEPRINT §6.8 & §13).
      void executeComparePipeline({
        uid,
        taskId,
        compareId,
        models,
        rawRequest,
        answers,
        brief,
        rubric,
        plan,
        includeTools,
        initialUsage: briefUsage,
        totalUsageBeforeCompare: initialUsage,
      }).catch((bgErr: unknown) => {
        console.error(`[compare] Unhandled background error for task=${taskId}:`, bgErr);
      });

      res.status(202).json({
        taskId,
        compareId,
        status: 'running_baseline',
        accepted: true,
        includeTools,
        model: models.worker,
        thinking: plan.worker.thinking,
        tools: baselineTools,
        graderModel: models.decisionsEnabled ? models.decisionsModel : models.grader,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start blind comparison';
      res.status(500).json({ error: message });
    }
  });

  router.post('/tasks/:id/compare/reveal', async (req: AuthenticatedRequest, res) => {
    const uid = req.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const taskId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!taskId) {
      res.status(400).json({ error: 'Task ID is required' });
      return;
    }

    try {
      const result = await revealComparison(uid, taskId);
      res.json({
        taskId,
        ...result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to reveal comparison';
      const statusCode =
        message === 'Task not found' || message.includes('not found')
          ? 404
          : message.includes('not ready') || message.includes('No comparison')
            ? 400
            : 500;
      res.status(statusCode).json({ error: message });
    }
  });

  return router;
}
