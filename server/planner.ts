import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { getGeminiApiKey } from './env.js';
import type {
  BriefDetails,
  ClarifyingAnswer,
  ClarifyingQuestion,
  PlannerIntakeOutput,
  RubricItem,
} from './types.js';

const PLANNER_SYSTEM_INSTRUCTION = [
  "You are Brief's planner. Turn a vague request into a precise brief. Ask at most 3 clarifying questions, only ones whose answers change the deliverable. Never do the task yourself. Prefer criteria that code can check. Return JSON matching the schema.",
  '',
  'Available deterministic code check functions (set check.type to "code" and check.fn to one of these when applicable; otherwise set check.type to "llm" and check.fn to null):',
  '- exam_dates_match_ntumods',
  '- no_study_after_exam',
  '- hours_within_budget',
  '- all_modules_covered',
].join('\n');

const INTAKE_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['questions', 'brief', 'assessment_detected'],
  properties: {
    questions: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['q', 'why'],
        properties: {
          q: { type: 'string' },
          why: { type: 'string' },
        },
      },
    },
    brief: {
      type: 'object',
      additionalProperties: false,
      required: ['objective', 'deliverable', 'audience', 'constraints', 'rubric'],
      properties: {
        objective: { type: 'string' },
        deliverable: { type: 'string' },
        audience: { type: 'string' },
        constraints: {
          type: 'array',
          items: { type: 'string' },
        },
        rubric: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'criterion', 'weight', 'check'],
            properties: {
              id: { type: 'string' },
              criterion: { type: 'string' },
              weight: { type: 'number' },
              check: {
                type: 'object',
                additionalProperties: false,
                required: ['type', 'fn'],
                properties: {
                  type: { type: 'string', enum: ['code', 'llm'] },
                  fn: { type: ['string', 'null'] },
                },
              },
            },
          },
        },
      },
    },
    assessment_detected: { type: 'boolean' },
  },
};

export interface PlannerCallResult {
  output: PlannerIntakeOutput;
  thoughtSummary: string;
  tokensIn: number;
  tokensOut: number;
  rawText: string;
}

function normalizeRubric(raw: unknown): RubricItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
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
      const checkObj =
        rec.check && typeof rec.check === 'object' ? (rec.check as Record<string, unknown>) : {};
      const type = checkObj.type === 'code' ? 'code' : 'llm';
      const fn =
        type === 'code' && typeof checkObj.fn === 'string' && checkObj.fn.trim().length > 0
          ? checkObj.fn.trim()
          : null;
      return { id, criterion, weight, check: { type, fn } };
    })
    .filter((item): item is RubricItem => item !== null);
}

function normalizePlannerOutput(raw: unknown): PlannerIntakeOutput {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawQuestions = Array.isArray(obj.questions) ? obj.questions : [];
  const questions: ClarifyingQuestion[] = rawQuestions
    .slice(0, 3)
    .map((item): ClarifyingQuestion | null => {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, unknown>;
      const q = typeof rec.q === 'string' ? rec.q.trim() : '';
      const why = typeof rec.why === 'string' ? rec.why.trim() : '';
      if (!q) return null;
      return { q, why };
    })
    .filter((item): item is ClarifyingQuestion => item !== null);

  const rawBrief =
    obj.brief && typeof obj.brief === 'object' ? (obj.brief as Record<string, unknown>) : {};
  const constraints = Array.isArray(rawBrief.constraints)
    ? rawBrief.constraints
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim())
    : [];

  return {
    questions,
    brief: {
      objective: typeof rawBrief.objective === 'string' ? rawBrief.objective.trim() : '',
      deliverable: typeof rawBrief.deliverable === 'string' ? rawBrief.deliverable.trim() : '',
      audience: typeof rawBrief.audience === 'string' ? rawBrief.audience.trim() : '',
      constraints,
      rubric: normalizeRubric(rawBrief.rubric),
    },
    assessment_detected: Boolean(obj.assessment_detected),
  };
}

async function callPlanner(
  plannerModel: string,
  contents: string,
  extraInstruction?: string,
): Promise<PlannerCallResult> {
  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const systemInstruction = extraInstruction
    ? `${PLANNER_SYSTEM_INSTRUCTION}\n\n${extraInstruction}`
    : PLANNER_SYSTEM_INSTRUCTION;

  const response = await ai.models.generateContent({
    model: plannerModel,
    contents,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseJsonSchema: INTAKE_RESPONSE_JSON_SCHEMA,
      maxOutputTokens: 65536,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.HIGH,
        includeThoughts: true,
      },
    },
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const thoughtParts: string[] = [];
  const answerParts: string[] = [];

  for (const part of parts) {
    if (typeof part.text !== 'string') continue;
    if (part.thought) {
      if (part.text.trim()) thoughtParts.push(part.text.trim());
    } else {
      answerParts.push(part.text);
    }
  }

  const rawText = (response.text ?? answerParts.join('')).trim();
  if (!rawText) {
    throw new Error('Planner returned an empty response');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid JSON';
    throw new Error(`Planner returned invalid JSON: ${detail}`);
  }

  const output = normalizePlannerOutput(parsed);
  const thoughtSummary = thoughtParts.join('\n\n');
  const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
  const tokensOut =
    (response.usageMetadata?.candidatesTokenCount ?? 0) +
    (response.usageMetadata?.thoughtsTokenCount ?? 0);

  return {
    output,
    thoughtSummary,
    tokensIn,
    tokensOut,
    rawText,
  };
}

export async function runPlannerIntake(
  plannerModel: string,
  request: string,
): Promise<PlannerCallResult> {
  return callPlanner(plannerModel, `User request:\n${request}`);
}

export async function runPlannerAnswer(
  plannerModel: string,
  args: {
    request: string;
    questions: ClarifyingQuestion[];
    answers: ClarifyingAnswer[];
    currentBrief: BriefDetails;
    currentRubric: RubricItem[];
  },
): Promise<PlannerCallResult> {
  const prompt = [
    `Original user request:\n${args.request}`,
    '',
    'Previous draft brief:',
    JSON.stringify({ ...args.currentBrief, rubric: args.currentRubric }, null, 2),
    '',
    'Clarifying questions asked and user answers:',
    ...args.answers.map((item, idx) => `${idx + 1}. Q: ${item.q}\n   A: ${item.answer}`),
  ].join('\n');

  const extraInstruction =
    'Incorporate the user answers into a complete, concrete, testable brief and rubric. Return an empty questions array ([]) now that the user has answered.';

  return callPlanner(plannerModel, prompt, extraInstruction);
}
