import { GoogleGenAI } from '@google/genai';
import { getDecisionsModel, getGeminiApiKey } from './env.js';
import { estimateCostUsd, normalizeThinkingLevel } from './pricing.js';
import type { SkillCatalogEntry } from './skills.js';
import type {
  BlueprintToolName,
  BriefDetails,
  ClarifyingAnswer,
  RubricItem,
  WorkerThinkingLevel,
} from './types.js';

export const BLIND_SCORE_CRITERIA = [
  'Not met',
  'Partly met',
  'Mostly met',
  'Fully met',
] as const;

export const COACH_MODE_NOUL_THRESHOLD = 0.7;
export const PLAN_ROUTING_NOUL_THRESHOLD = 0.5;

export const ALL_BLUEPRINT_TOOLS: BlueprintToolName[] = [
  'google_search',
  'url_context',
  'code_execution',
  'ntumods',
];

const TOOL_ROUTING_DESCRIPTIONS: Record<BlueprintToolName, { summary: string; useWhen: string }> = {
  google_search: {
    summary: 'Live web search for up-to-date external facts, references, or current documentation.',
    useWhen:
      'The deliverable requires current real-world facts, web research, recent docs, or external citations not provided in the prompt.',
  },
  url_context: {
    summary: 'Fetch and read specific web pages or URLs mentioned by the user.',
    useWhen:
      'The user prompt, answers, or brief explicitly includes one or more URLs that must be read.',
  },
  code_execution: {
    summary: 'Execute Python code to calculate, validate schedules/budgets, or check numerical/logical constraints.',
    useWhen:
      'The task involves schedules, daily hour budgets, numerical calculations, tabular optimization, or algorithmic verification.',
  },
  ntumods: {
    summary: 'Query the NTUMods MCP server for official NTU university module metadata and final exam dates/times.',
    useWhen:
      'The task involves Nanyang Technological University (NTU) modules, finals, exam dates, or NTU study schedules.',
  },
};

function createDecisionsClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: getGeminiApiKey(),
    apiVersion: 'v1beta',
  });
}

function readUsageTokens(usage: unknown): { tokensIn: number; tokensOut: number } {
  if (!usage || typeof usage !== 'object') {
    return { tokensIn: 0, tokensOut: 0 };
  }
  const u = usage as Record<string, unknown>;
  const tokensIn =
    typeof u.total_input_tokens === 'number'
      ? u.total_input_tokens
      : typeof u.total_tokens === 'number'
        ? u.total_tokens
        : 0;
  const tokensOut = typeof u.total_output_tokens === 'number' ? u.total_output_tokens : 0;
  return { tokensIn, tokensOut };
}

function clampUnit(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

export interface IntakeCoachDecisionResult {
  model: string;
  isGraded: boolean;
  noul: number;
  confidence: number;
  threshold: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  rawText: string;
}

/**
 * Intake Coach Mode check via Gemini Decisions API (`noul` question `is_graded`).
 * Sets coach mode when `noul >= 0.7`.
 */
export async function decideIntakeCoachMode(request: string): Promise<IntakeCoachDecisionResult> {
  const ai = createDecisionsClient();
  const model = getDecisionsModel();
  const startedAt = Date.now();

  const response = await ai.decisions.create({
    model,
    input: `Student/User request:\n${request}`,
    questions: {
      is_graded: {
        type: 'noul',
        instructions:
          'Is the user asking the assistant to complete, write, or solve a graded academic assessment (such as a homework assignment, graded essay, lab report, coursework submission, quiz, or take-home exam)?',
        criteria: {
          true_description:
            'The user wants the assistant to produce or solve work for a graded assignment, coursework, essay, lab, or exam submission.',
          false_description:
            'The user wants study planning, exam revision schedules, project scoping, general learning, or non-graded personal/engineering tasks.',
        },
      },
    },
  });

  const latencyMs = Date.now() - startedAt;
  const ans = response.answers?.is_graded;
  if (!ans || ans.type !== 'noul') {
    throw new Error('Decisions API did not return a valid noul answer for is_graded');
  }

  const noul = round4(clampUnit(ans.noul));
  const confidence = round4(clampUnit(ans.confidence, Math.max(noul, 1 - noul)));
  const isGraded = noul >= COACH_MODE_NOUL_THRESHOLD;
  const { tokensIn, tokensOut } = readUsageTokens(response.usage);
  const costUsd = estimateCostUsd(model, tokensIn, tokensOut);

  return {
    model,
    isGraded,
    noul,
    confidence,
    threshold: COACH_MODE_NOUL_THRESHOLD,
    tokensIn,
    tokensOut,
    costUsd,
    latencyMs,
    rawText: JSON.stringify({ answers: response.answers, usage: response.usage }),
  };
}

export interface DecisionNoulItem {
  name: string;
  selected: boolean;
  noul: number;
  confidence: number;
}

export interface PlanRoutingDecisionResult {
  model: string;
  thinking: WorkerThinkingLevel;
  thinkingConfidence: number;
  thinkingProbabilities: Record<WorkerThinkingLevel, number>;
  skills: DecisionNoulItem[];
  tools: Array<DecisionNoulItem & { name: BlueprintToolName }>;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  rawText: string;
}

/**
 * Plan-stage routing via a single Gemini Decisions API request:
 * - one `choice` question for worker thinking level (low / medium / high / xhigh)
 * - one `noul` question per skill in the catalog
 * - one `noul` question per available tool
 */
export async function decidePlanRouting(args: {
  request: string;
  brief: BriefDetails;
  rubric: RubricItem[];
  answers: ClarifyingAnswer[];
  assessmentDetected: boolean;
  skillCatalog: SkillCatalogEntry[];
}): Promise<PlanRoutingDecisionResult> {
  const ai = createDecisionsClient();
  const model = getDecisionsModel();
  const startedAt = Date.now();

  const input = [
    `Original user request:\n${args.request}`,
    '',
    args.answers.length > 0
      ? `Clarifying Q&A:\n${args.answers.map((a, i) => `${i + 1}. Q: ${a.q}\n   A: ${a.answer}`).join('\n')}`
      : 'Clarifying Q&A: none',
    '',
    'Confirmed brief and rubric:',
    JSON.stringify({ ...args.brief, rubric: args.rubric }, null, 2),
    '',
    `Coach mode (graded assessment detected): ${args.assessmentDetected ? 'true' : 'false'}`,
  ].join('\n');

  type DecisionsQuestionMap = Parameters<typeof ai.decisions.create>[0]['questions'];
  const questions: DecisionsQuestionMap = {
    thinking: {
      type: 'choice',
      instructions:
        'Select the appropriate worker reasoning/thinking level for executing this confirmed brief and satisfying every rubric criterion.',
      criteria: {
        low: 'Simple, short, or boilerplate task with minimal constraints and no complex coordination.',
        medium:
          'Standard structured deliverable or study/project plan with moderate constraints and clear rubric items.',
        high:
          'Complex multi-constraint task requiring careful synthesis, multi-tool coordination, or strict verification.',
        xhigh:
          'Exceptionally hard, deeply ambiguous, or heavy technical/mathematical reasoning task needing maximum depth.',
      },
    },
  };

  for (const skill of args.skillCatalog) {
    questions[`skill__${skill.name}`] = {
      type: 'noul',
      instructions: `Should the "${skill.name}" skill be injected into the worker's system instructions for this brief? Skill description: ${skill.description}`,
      criteria: {
        true_description: `The "${skill.name}" skill directly improves execution quality or rubric compliance for this brief.`,
        false_description: `The "${skill.name}" skill is irrelevant or unnecessary for this brief.`,
      },
    };
  }

  for (const toolName of ALL_BLUEPRINT_TOOLS) {
    const desc = TOOL_ROUTING_DESCRIPTIONS[toolName];
    questions[`tool__${toolName}`] = {
      type: 'noul',
      instructions: `Should the "${toolName}" tool be enabled for the worker on this brief? Tool purpose: ${desc.summary}`,
      criteria: {
        true_description: desc.useWhen,
        false_description: `The worker does not need "${toolName}" to satisfy this brief or its rubric.`,
      },
    };
  }

  const response = await ai.decisions.create({
    model,
    input,
    questions,
  });

  const latencyMs = Date.now() - startedAt;
  const answers = response.answers ?? {};
  const thinkingAns = answers.thinking;
  if (!thinkingAns || thinkingAns.type !== 'choice') {
    throw new Error('Decisions API did not return a valid choice answer for thinking level');
  }

  const thinking = normalizeThinkingLevel(thinkingAns.choice);
  const thinkingConfidence = round4(clampUnit(thinkingAns.confidence));
  const rawProbs = thinkingAns.probabilities ?? {};
  const thinkingProbabilities: Record<WorkerThinkingLevel, number> = {
    low: round4(clampUnit(rawProbs.low)),
    medium: round4(clampUnit(rawProbs.medium)),
    high: round4(clampUnit(rawProbs.high)),
    xhigh: round4(clampUnit(rawProbs.xhigh)),
  };

  const skills: DecisionNoulItem[] = args.skillCatalog.map((skill) => {
    const key = `skill__${skill.name}`;
    const ans = answers[key];
    if (!ans || ans.type !== 'noul') {
      throw new Error(`Decisions API missing noul answer for skill "${skill.name}"`);
    }
    const noul = round4(clampUnit(ans.noul));
    const confidence = round4(clampUnit(ans.confidence, Math.max(noul, 1 - noul)));
    return {
      name: skill.name,
      selected: noul >= PLAN_ROUTING_NOUL_THRESHOLD,
      noul,
      confidence,
    };
  });

  // Cap auto-selected skills at 3 (BLUEPRINT §9), preferring highest noul.
  const selectedSkillsByNoul = skills
    .filter((s) => s.selected)
    .sort((a, b) => b.noul - a.noul);
  const top3SkillNames = new Set(selectedSkillsByNoul.slice(0, 3).map((s) => s.name));
  for (const s of skills) {
    if (s.selected && !top3SkillNames.has(s.name)) {
      s.selected = false;
    }
  }

  const tools: Array<DecisionNoulItem & { name: BlueprintToolName }> = ALL_BLUEPRINT_TOOLS.map(
    (toolName) => {
      const key = `tool__${toolName}`;
      const ans = answers[key];
      if (!ans || ans.type !== 'noul') {
        throw new Error(`Decisions API missing noul answer for tool "${toolName}"`);
      }
      const noul = round4(clampUnit(ans.noul));
      const confidence = round4(clampUnit(ans.confidence, Math.max(noul, 1 - noul)));
      return {
        name: toolName,
        selected: noul >= PLAN_ROUTING_NOUL_THRESHOLD,
        noul,
        confidence,
      };
    },
  );

  const { tokensIn, tokensOut } = readUsageTokens(response.usage);
  const costUsd = estimateCostUsd(model, tokensIn, tokensOut);

  return {
    model,
    thinking,
    thinkingConfidence,
    thinkingProbabilities,
    skills,
    tools,
    tokensIn,
    tokensOut,
    costUsd,
    latencyMs,
    rawText: JSON.stringify({ answers: response.answers, usage: response.usage }),
  };
}

export interface DecisionRubricItemScore {
  id: string;
  score: number;
  confidence: number;
  label: string;
  probabilities: Record<string, number>;
}

export interface BlindOutputDecisionResult {
  model: string;
  itemScores: DecisionRubricItemScore[];
  originalRequestScore: {
    score: number;
    confidence: number;
    label: string;
    probabilities: Record<string, number>;
  };
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  rawText: string;
}

function pickWinningScoreLabel(
  probabilities: Record<string, number>,
  legend: Record<string, string> | undefined,
): string {
  let bestKey = '0';
  let bestProb = -1;
  for (const [k, prob] of Object.entries(probabilities)) {
    if (typeof prob === 'number' && prob > bestProb) {
      bestProb = prob;
      bestKey = k;
    }
  }
  if (legend && typeof legend[bestKey] === 'string' && legend[bestKey].trim()) {
    return legend[bestKey].trim();
  }
  const idx = Number(bestKey);
  if (Number.isInteger(idx) && idx >= 0 && idx < BLIND_SCORE_CRITERIA.length) {
    return BLIND_SCORE_CRITERIA[idx];
  }
  return BLIND_SCORE_CRITERIA[0];
}

/**
 * Scores ONE blind candidate output independently via Gemini Decisions API:
 * - one `"score"` question per rubric item with criteria ["Not met","Partly met","Mostly met","Fully met"]
 * - one `"score"` question for overall fulfillment of the original raw request
 */
export async function decideBlindGradeOutput(args: {
  rawRequest: string;
  brief: BriefDetails;
  rubric: RubricItem[];
  outputText: string;
}): Promise<BlindOutputDecisionResult> {
  const ai = createDecisionsClient();
  const model = getDecisionsModel();
  const startedAt = Date.now();

  const input = [
    '### Original User Request',
    args.rawRequest,
    '',
    '### Evaluation Brief (target specification)',
    JSON.stringify(args.brief, null, 2),
    '',
    '### Candidate Output',
    '<<<CANDIDATE_OUTPUT_START>>>',
    args.outputText,
    '<<<CANDIDATE_OUTPUT_END>>>',
  ].join('\n');

  type DecisionsQuestionMap = Parameters<typeof ai.decisions.create>[0]['questions'];
  const questions: DecisionsQuestionMap = {};

  for (const item of args.rubric) {
    questions[`rubric__${item.id}`] = {
      type: 'score',
      instructions: [
        'Evaluate how well the Candidate Output satisfies this rubric criterion.',
        'Ignore output length, word count, and verbosity; score strictly on criterion fulfillment.',
        `Criterion (${item.id}, weight ${item.weight}): ${item.criterion}`,
      ].join('\n'),
      criteria: [...BLIND_SCORE_CRITERIA],
    };
  }

  questions['__original_request'] = {
    type: 'score',
    instructions: [
      "Evaluate how well the Candidate Output fulfills the user's ORIGINAL raw request independently of the formal rubric.",
      'Ignore output length, word count, and verbosity; focus strictly on usefulness, accuracy, and direct fulfillment of the original request.',
    ].join('\n'),
    criteria: [...BLIND_SCORE_CRITERIA],
  };

  const response = await ai.decisions.create({
    model,
    input,
    questions,
  });

  const latencyMs = Date.now() - startedAt;
  const answers = response.answers ?? {};

  const itemScores: DecisionRubricItemScore[] = args.rubric.map((item) => {
    const key = `rubric__${item.id}`;
    const ans = answers[key];
    if (!ans || ans.type !== 'score') {
      throw new Error(`Decisions API missing score answer for rubric item "${item.id}"`);
    }
    const probs: Record<string, number> = {};
    for (const [k, v] of Object.entries(ans.probabilities ?? {})) {
      probs[k] = round4(clampUnit(v));
    }
    const score =
      typeof ans.score === 'number' && Number.isFinite(ans.score)
        ? Number(Math.max(0, Math.min(3, ans.score)).toFixed(3))
        : 0;
    const confidence = round4(clampUnit(ans.confidence));
    const label = pickWinningScoreLabel(probs, ans.legend);
    return {
      id: item.id,
      score,
      confidence,
      label,
      probabilities: probs,
    };
  });

  const reqAns = answers['__original_request'];
  if (!reqAns || reqAns.type !== 'score') {
    throw new Error('Decisions API missing score answer for __original_request');
  }
  const reqProbs: Record<string, number> = {};
  for (const [k, v] of Object.entries(reqAns.probabilities ?? {})) {
    reqProbs[k] = round4(clampUnit(v));
  }
  const originalRequestScore = {
    score:
      typeof reqAns.score === 'number' && Number.isFinite(reqAns.score)
        ? Number(Math.max(0, Math.min(3, reqAns.score)).toFixed(3))
        : 0,
    confidence: round4(clampUnit(reqAns.confidence)),
    label: pickWinningScoreLabel(reqProbs, reqAns.legend),
    probabilities: reqProbs,
  };

  const { tokensIn, tokensOut } = readUsageTokens(response.usage);
  const costUsd = estimateCostUsd(model, tokensIn, tokensOut);

  return {
    model,
    itemScores,
    originalRequestScore,
    tokensIn,
    tokensOut,
    costUsd,
    latencyMs,
    rawText: JSON.stringify({ answers: response.answers, usage: response.usage }),
  };
}
