import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  decideIntakeCoachMode,
  decidePlanRouting,
  COACH_MODE_NOUL_THRESHOLD,
  type PlanRoutingDecisionResult,
} from './decisions.js';
import { getGeminiApiKey, type ModelConfig } from './env.js';
import { estimateCostUsd, normalizeThinkingLevel } from './pricing.js';
import type { SkillCatalogEntry } from './skills.js';
import type {
  BlueprintToolName,
  BriefDetails,
  ClarifyingAnswer,
  ClarifyingQuestion,
  CoachModeDecision,
  ExecutionPlan,
  PlannerIntakeOutput,
  PlanSkillSelection,
  PlanToolSelection,
  RubricItem,
} from './types.js';

const PLANNER_SYSTEM_INSTRUCTION = [
  "You are Brief's planner. Turn a vague request into a precise brief. Ask at most 3 clarifying questions, only ones whose answers change the deliverable. Never do the task yourself. Prefer criteria that code can check. Return JSON matching the schema.",
  '',
  'Available deterministic code check functions (set check.type to "code" and check.fn to one of these when applicable; otherwise set check.type to "llm" and check.fn to null):',
  '- exam_dates_match_ntumods (checks every module exam date against live NTUMods MCP)',
  '- no_study_after_exam (checks no study block for a module is scheduled after its exam date)',
  '- hours_within_budget (checks no calendar day exceeds the user daily study-hour budget)',
  '- all_modules_covered (checks every target module receives at least the minimum study hours)',
  '',
  'For NTU exam-prep / finals study schedule requests: ask for the student\'s NTU module codes (e.g. SC2001, SC2006, MH1810) and daily study-hour budget if not yet provided, and include relevant deterministic code checks above alongside 1-2 testable `llm` quality criteria.',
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
  coachModeDecision?: CoachModeDecision;
  decisionsTokensIn?: number;
  decisionsTokensOut?: number;
  decisionsCostUsd?: number;
  decisionsTraceSummary?: string;
  decisionsFallbackError?: string | null;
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
  options?: { decisionsEnabled?: boolean },
): Promise<PlannerCallResult> {
  let coachDecision: CoachModeDecision | undefined;
  let decisionsTokensIn = 0;
  let decisionsTokensOut = 0;
  let decisionsCostUsd = 0;
  let decisionsTraceSummary: string | undefined;
  let decisionsFallbackError: string | null = null;
  let extraInstruction: string | undefined;

  if (options?.decisionsEnabled) {
    try {
      const dec = await decideIntakeCoachMode(request);
      decisionsTokensIn = dec.tokensIn;
      decisionsTokensOut = dec.tokensOut;
      decisionsCostUsd = dec.costUsd;
      coachDecision = {
        source: 'decisions',
        model: dec.model,
        isGraded: dec.isGraded,
        noul: dec.noul,
        confidence: dec.confidence,
        threshold: dec.threshold,
        error: null,
      };
      decisionsTraceSummary = `Decisions (${dec.model}) is_graded noul=${(dec.noul * 100).toFixed(1)}% (conf ${(dec.confidence * 100).toFixed(1)}%, threshold ${(dec.threshold * 100).toFixed(0)}%) -> coach mode ${dec.isGraded ? 'ENABLED' : 'off'} (${dec.latencyMs}ms, ${dec.tokensIn} tok).`;
      if (dec.isGraded) {
        extraInstruction =
          'Integrity guardrail (Coach Mode active via Decisions is_graded >= 0.7): treat this as a graded assessment. Set assessment_detected to true and draft the brief and rubric strictly for coaching, guidance, study structure, and feedback on the student\'s own draft—never producing a final submission.';
      }
    } catch (err) {
      decisionsFallbackError = err instanceof Error ? err.message : String(err);
      console.warn('[decisions] Intake is_graded failed, falling back to Neon:', decisionsFallbackError);
      decisionsTraceSummary = `Decisions API error on Intake is_graded — fell back to Neon (${plannerModel}): ${decisionsFallbackError}`;
    }
  }

  const plannerRes = await callPlanner(plannerModel, `User request:\n${request}`, extraInstruction);

  if (coachDecision && coachDecision.source === 'decisions') {
    plannerRes.output.assessment_detected = coachDecision.isGraded;
  } else {
    coachDecision = {
      source: decisionsFallbackError ? 'neon-fallback' : 'neon',
      model: plannerModel,
      isGraded: plannerRes.output.assessment_detected,
      threshold: COACH_MODE_NOUL_THRESHOLD,
      error: decisionsFallbackError,
    };
  }

  return {
    ...plannerRes,
    coachModeDecision: coachDecision,
    decisionsTokensIn,
    decisionsTokensOut,
    decisionsCostUsd,
    decisionsTraceSummary,
    decisionsFallbackError,
  };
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

const VALID_TOOLS = new Set<BlueprintToolName>([
  'google_search',
  'url_context',
  'code_execution',
  'ntumods',
]);

const PLAN_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['skills', 'tools', 'worker', 'worker_prompt', 'output_format', 'est_tokens'],
  properties: {
    skills: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'reason'],
        properties: {
          name: { type: 'string' },
          reason: { type: 'string' },
        },
      },
    },
    tools: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'reason'],
        properties: {
          name: {
            type: 'string',
            enum: ['google_search', 'url_context', 'code_execution', 'ntumods'],
          },
          reason: { type: 'string' },
        },
      },
    },
    worker: {
      type: 'object',
      additionalProperties: false,
      required: ['runtime', 'model', 'thinking', 'reason'],
      properties: {
        runtime: { type: 'string', enum: ['managed', 'direct'] },
        model: { type: 'string' },
        thinking: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] },
        reason: { type: 'string' },
      },
    },
    worker_prompt: { type: 'string' },
    output_format: { type: 'string' },
    est_tokens: { type: 'number' },
  },
};

export interface PlannerPlanResult {
  plan: ExecutionPlan;
  thoughtSummary: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  rawText: string;
  decisionsTokensIn: number;
  decisionsTokensOut: number;
  decisionsCostUsd: number;
  decisionsTraceSummary?: string;
  decisionsFallbackError?: string | null;
}

function normalizeExecutionPlan(
  raw: unknown,
  models: ModelConfig,
  skillCatalog: SkillCatalogEntry[],
  brief: BriefDetails,
  rubric: RubricItem[],
  routingDecision: PlanRoutingDecisionResult | null,
  routingFallbackError: string | null,
): ExecutionPlan {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const validSkillNames = new Set(skillCatalog.map((s) => s.name));

  // Collect planner-written reasons keyed by skill/tool name.
  const plannerSkillReasons = new Map<string, string>();
  const plannerSkillsList: PlanSkillSelection[] = [];
  const seenPlannerSkills = new Set<string>();
  if (Array.isArray(obj.skills)) {
    for (const item of obj.skills) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const reason = typeof rec.reason === 'string' ? rec.reason.trim() : '';
      if (!name || !validSkillNames.has(name) || seenPlannerSkills.has(name)) continue;
      seenPlannerSkills.add(name);
      if (reason) plannerSkillReasons.set(name, reason);
      plannerSkillsList.push({
        name,
        reason: reason || 'Selected by planner for this brief.',
        enabled: true,
        decisionSource: routingFallbackError ? 'neon-fallback' : 'neon',
      });
    }
  }

  const plannerToolReasons = new Map<BlueprintToolName, string>();
  const plannerToolsList: PlanToolSelection[] = [];
  const seenPlannerTools = new Set<BlueprintToolName>();
  if (Array.isArray(obj.tools)) {
    for (const item of obj.tools) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const rawName = typeof rec.name === 'string' ? rec.name.trim() : '';
      const reason = typeof rec.reason === 'string' ? rec.reason.trim() : '';
      if (!VALID_TOOLS.has(rawName as BlueprintToolName)) continue;
      const name = rawName as BlueprintToolName;
      if (seenPlannerTools.has(name)) continue;
      seenPlannerTools.add(name);
      if (reason) plannerToolReasons.set(name, reason);
      plannerToolsList.push({
        name,
        reason: reason || 'Recommended by planner.',
        enabled: true,
        decisionSource: routingFallbackError ? 'neon-fallback' : 'neon',
      });
    }
  }

  let skills: PlanSkillSelection[];
  let tools: PlanToolSelection[];

  if (routingDecision) {
    skills = [...routingDecision.skills]
      .sort((a, b) => Number(b.selected) - Number(a.selected) || b.noul - a.noul)
      .map((item) => {
        const plannerReason = plannerSkillReasons.get(item.name);
        const pct = Math.round(item.noul * 100);
        const confPct = Math.round(item.confidence * 100);
        return {
          name: item.name,
          enabled: item.selected,
          confidence: item.confidence,
          noul: item.noul,
          decisionSource: 'decisions' as const,
          reason:
            plannerReason ||
            (item.selected
              ? `Routed by Decisions API (P(use)=${pct}%, confidence ${confPct}%).`
              : `Not selected by Decisions API (P(use)=${pct}%, confidence ${confPct}%).`),
        };
      });

    tools = [...routingDecision.tools]
      .sort((a, b) => Number(b.selected) - Number(a.selected) || b.noul - a.noul)
      .map((item) => {
        const plannerReason = plannerToolReasons.get(item.name);
        const pct = Math.round(item.noul * 100);
        const confPct = Math.round(item.confidence * 100);
        return {
          name: item.name,
          enabled: item.selected,
          confidence: item.confidence,
          noul: item.noul,
          decisionSource: 'decisions' as const,
          reason:
            plannerReason ||
            (item.selected
              ? `Routed by Decisions API (P(use)=${pct}%, confidence ${confPct}%).`
              : `Not selected by Decisions API (P(use)=${pct}%, confidence ${confPct}%).`),
        };
      });
  } else {
    skills = plannerSkillsList.slice(0, 3);
    tools = plannerToolsList;
  }

  const rawWorker =
    obj.worker && typeof obj.worker === 'object' ? (obj.worker as Record<string, unknown>) : {};
  const thinking = routingDecision
    ? routingDecision.thinking
    : normalizeThinkingLevel(rawWorker.thinking);
  const workerReason =
    typeof rawWorker.reason === 'string' && rawWorker.reason.trim().length > 0
      ? rawWorker.reason.trim()
      : `Selected ${thinking} thinking on ${models.worker} (${models.workerRuntime} runtime) for this brief.`;

  const workerPrompt =
    typeof obj.worker_prompt === 'string' && obj.worker_prompt.trim().length > 0
      ? obj.worker_prompt.trim()
      : `Produce the requested deliverable (${brief.deliverable}) to achieve: ${brief.objective}`;

  const isExamPrepBrief =
    skills.some((s) => s.name === 'exam-prep-planning' && s.enabled !== false) ||
    rubric.some(
      (r) =>
        r.check.type === 'code' &&
        (r.check.fn === 'exam_dates_match_ntumods' ||
          r.check.fn === 'no_study_after_exam' ||
          r.check.fn === 'hours_within_budget' ||
          r.check.fn === 'all_modules_covered'),
    );

  // Ensure exam-prep tasks always have ntumods enabled and §11 JSON output format.
  if (isExamPrepBrief) {
    const existingNtu = tools.find((t) => t.name === 'ntumods');
    if (existingNtu) {
      if (existingNtu.enabled === false) {
        existingNtu.enabled = true;
        existingNtu.reason = `${existingNtu.reason} Auto-enabled for exam-prep rubric verification.`;
      }
    } else {
      tools.unshift({
        name: 'ntumods',
        reason: 'Fetch real NTU exam dates and module metadata from the NTUMods MCP server.',
        enabled: true,
        decisionSource: routingFallbackError ? 'neon-fallback' : 'neon',
      });
    }
  }

  let outputFormat =
    typeof obj.output_format === 'string' && obj.output_format.trim().length > 0
      ? obj.output_format.trim()
      : 'markdown';

  if (isExamPrepBrief && !outputFormat.toLowerCase().startsWith('json:')) {
    outputFormat = 'json:exam_plan';
  }

  const estTokens =
    typeof obj.est_tokens === 'number' && Number.isFinite(obj.est_tokens) && obj.est_tokens > 0
      ? Math.round(obj.est_tokens)
      : 2500;

  return {
    skills,
    tools,
    worker: {
      runtime: models.workerRuntime,
      model: models.worker,
      thinking,
      reason: workerReason,
      ...(routingDecision
        ? {
            thinkingConfidence: routingDecision.thinkingConfidence,
            thinkingProbabilities: routingDecision.thinkingProbabilities,
            decisionSource: 'decisions' as const,
          }
        : {
            decisionSource: routingFallbackError ? ('neon-fallback' as const) : ('neon' as const),
          }),
    },
    worker_prompt: workerPrompt,
    output_format: outputFormat,
    est_tokens: estTokens,
    routingSource: routingDecision
      ? 'decisions'
      : routingFallbackError
        ? 'neon-fallback'
        : 'neon',
    routingModel: routingDecision ? routingDecision.model : models.planner,
    routingFallbackError,
  };
}

export async function runPlannerPlan(
  models: ModelConfig,
  args: {
    request: string;
    brief: BriefDetails;
    rubric: RubricItem[];
    answers: ClarifyingAnswer[];
    assessmentDetected: boolean;
    skillCatalog: SkillCatalogEntry[];
  },
): Promise<PlannerPlanResult> {
  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const startedAt = Date.now();

  let routingDecision: PlanRoutingDecisionResult | null = null;
  let routingFallbackError: string | null = null;
  let decisionsTraceSummary: string | undefined;

  if (models.decisionsEnabled) {
    try {
      routingDecision = await decidePlanRouting({
        request: args.request,
        brief: args.brief,
        rubric: args.rubric,
        answers: args.answers,
        assessmentDetected: args.assessmentDetected,
        skillCatalog: args.skillCatalog,
      });

      const skillLines = routingDecision.skills
        .map((s) => `${s.name}:${s.selected ? 'on' : 'off'}(p=${Math.round(s.noul * 100)}%,conf=${Math.round(s.confidence * 100)}%)`)
        .join(', ');
      const toolLines = routingDecision.tools
        .map((t) => `${t.name}:${t.selected ? 'on' : 'off'}(p=${Math.round(t.noul * 100)}%,conf=${Math.round(t.confidence * 100)}%)`)
        .join(', ');
      decisionsTraceSummary = `Decisions (${routingDecision.model}) Plan routing (${routingDecision.latencyMs}ms, ${routingDecision.tokensIn} tok): thinking=${routingDecision.thinking} (${Math.round(routingDecision.thinkingConfidence * 100)}% conf) | skills=[${skillLines}] | tools=[${toolLines}]`;
    } catch (err) {
      routingFallbackError = err instanceof Error ? err.message : String(err);
      console.warn('[decisions] Plan routing failed, falling back to Neon:', routingFallbackError);
      decisionsTraceSummary = `Decisions API error on Plan routing — fell back to Neon (${models.planner}): ${routingFallbackError}`;
    }
  }

  const routingGuidance = routingDecision
    ? [
        '',
        'Decisions API Routing (AUTHORITATIVE — keep these exact routing choices and write a matching worker_prompt and concise reasons):',
        `- worker.thinking: "${routingDecision.thinking}" (confidence ${Math.round(routingDecision.thinkingConfidence * 100)}%)`,
        `- Selected skills: ${routingDecision.skills.filter((s) => s.selected).map((s) => s.name).join(', ') || 'none'}`,
        `- Selected tools: ${routingDecision.tools.filter((t) => t.selected).map((t) => t.name).join(', ') || 'none'}`,
      ]
    : [];

  const systemInstruction = [
    "You are Brief's execution planner. Given a confirmed brief, rubric, and catalog of available skills and tools, produce a concrete execution plan JSON matching the schema.",
    '',
    'Rules:',
    '- Pick up to 3 skills from the provided skill catalog (use exact skill names only) and explain why each was chosen.',
    '- Recommend only relevant tools from [google_search, url_context, code_execution, ntumods] with a brief reason each; return [] if no external tools are required.',
    `- Set worker.runtime to "${models.workerRuntime}" and worker.model to "${models.worker}".`,
    '- Choose worker.thinking from ["low", "medium", "high", "xhigh"] based on task complexity and justify your choice.',
    '- Write a crisp, self-contained worker_prompt that turns the brief, constraints, and rubric into clear execution instructions. If assessment_detected is true, instruct the worker to act in coach mode (guidance/feedback/study structure only, never writing a graded submission).',
    '- Set output_format to "markdown" or "json:<schema name>". For exam-prep / finals study plan tasks, ALWAYS select the "exam-prep-planning" skill, include "ntumods" and "code_execution" tools, set output_format to "json:exam_plan", and instruct the worker to return the §11 JSON object {"exams":[{"module":"XX1234","date":"YYYY-MM-DD","name":"...","start_time":"...","end_time":"..."}],"plan":[{"date":"YYYY-MM-DD","module":"XX1234","hours":2,"topic":"..."}],"daily_hours_budget":N,"summary":"..."} anchored to live NTUMods exam dates.',
    '- Estimate total tokens (est_tokens) honestly as a positive integer.',
    '- Never do the final deliverable yourself; return ONLY the plan JSON.',
    ...routingGuidance,
  ].join('\n');

  const prompt = [
    `Original user request:\n${args.request}`,
    '',
    args.answers.length > 0
      ? `Clarifying Q&A:\n${args.answers.map((a, i) => `${i + 1}. Q: ${a.q}\n   A: ${a.answer}`).join('\n')}`
      : 'Clarifying Q&A: none',
    '',
    'Confirmed brief and rubric:',
    JSON.stringify({ ...args.brief, rubric: args.rubric }, null, 2),
    '',
    `Assessment detected: ${args.assessmentDetected ? 'true (coach mode required)' : 'false'}`,
    '',
    'Available skills (name and description only):',
    JSON.stringify(args.skillCatalog, null, 2),
    '',
    'Available tool names: google_search, url_context, code_execution, ntumods',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: models.planner,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseJsonSchema: PLAN_RESPONSE_JSON_SCHEMA,
      maxOutputTokens: 65536,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.HIGH,
        includeThoughts: true,
      },
    },
  });

  const latencyMs = Date.now() - startedAt;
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
    throw new Error('Planner returned an empty plan response');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid JSON';
    throw new Error(`Planner returned invalid plan JSON: ${detail}`);
  }

  const plan = normalizeExecutionPlan(
    parsed,
    models,
    args.skillCatalog,
    args.brief,
    args.rubric,
    routingDecision,
    routingFallbackError,
  );
  const thoughtSummary = thoughtParts.join('\n\n');
  const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
  const tokensOut =
    (response.usageMetadata?.candidatesTokenCount ?? 0) +
    (response.usageMetadata?.thoughtsTokenCount ?? 0);
  const costUsd = estimateCostUsd(models.planner, tokensIn, tokensOut);

  return {
    plan,
    thoughtSummary,
    tokensIn,
    tokensOut,
    costUsd,
    latencyMs,
    rawText,
    decisionsTokensIn: routingDecision?.tokensIn ?? 0,
    decisionsTokensOut: routingDecision?.tokensOut ?? 0,
    decisionsCostUsd: routingDecision?.costUsd ?? 0,
    decisionsTraceSummary,
    decisionsFallbackError: routingFallbackError,
  };
}
