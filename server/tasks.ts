import { Router } from 'express';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import type { AuthenticatedRequest } from './auth.js';
import type { ModelConfig } from './env.js';
import { runPlannerAnswer, runPlannerIntake } from './planner.js';
import type { BriefDetails, ClarifyingAnswer, ClarifyingQuestion, RubricItem } from './types.js';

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
  const cleaned = input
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
  return cleaned;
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
      const result = await runPlannerIntake(models.planner, rawRequest);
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
        plan: null,
        usage: {
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
        },
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      const messagesCol = taskRef.collection('messages');
      await Promise.all([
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
      ]);

      if (result.thoughtSummary) {
        await taskRef.collection('thoughts').add({
          runId: 'intake',
          stage: 'intake',
          summary: result.thoughtSummary,
          createdAt: FieldValue.serverTimestamp(),
        });
      }

      res.status(201).json({
        taskId: taskRef.id,
        title,
        status: 'clarify',
        clarifyCompleted,
        questions,
        brief,
        rubric,
        assessment_detected,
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
      const brief: BriefDetails = {
        objective: plannerBrief.objective,
        deliverable: plannerBrief.deliverable,
        audience: plannerBrief.audience,
        constraints: plannerBrief.constraints,
      };
      const rubric = plannerBrief.rubric;
      const title = deriveTitle(brief.objective, originalRequest);

      const prevUsage =
        data.usage && typeof data.usage === 'object'
          ? (data.usage as { tokensIn?: number; tokensOut?: number })
          : {};
      const nextUsage = {
        tokensIn: (prevUsage.tokensIn ?? 0) + result.tokensIn,
        tokensOut: (prevUsage.tokensOut ?? 0) + result.tokensOut,
      };

      await taskRef.update({
        title,
        status: 'clarify',
        clarifyCompleted: true,
        answers,
        brief,
        rubric,
        assessmentDetected: assessment_detected,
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
      ]);

      if (result.thoughtSummary) {
        await taskRef.collection('thoughts').add({
          runId: 'clarify',
          stage: 'clarify',
          summary: result.thoughtSummary,
          createdAt: FieldValue.serverTimestamp(),
        });
      }

      res.json({
        taskId,
        title,
        status: 'clarify',
        clarifyCompleted: true,
        brief,
        rubric,
        assessment_detected,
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
      const title = deriveTitle(nextBrief.objective, originalRequest);

      await taskRef.update({
        title,
        status: 'confirmed',
        clarifyCompleted: true,
        brief: nextBrief,
        rubric: nextRubric,
        plan: null,
        updatedAt: FieldValue.serverTimestamp(),
      });

      res.json({
        taskId,
        title,
        status: 'confirmed',
        brief: nextBrief,
        rubric: nextRubric,
        plan: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to confirm brief';
      res.status(500).json({ error: message });
    }
  });

  return router;
}
