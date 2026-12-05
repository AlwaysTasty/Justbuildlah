import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { applyQuotesExistChecks, type RunRubricCodeChecksResult } from './checks.js';
import { getGeminiApiKey } from './env.js';
import { estimateCostUsd } from './pricing.js';
import type {
  BriefDetails,
  CodeCheckResult,
  RubricItem,
  VerifierScore,
} from './types.js';

const SCORE_ROW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'pass', 'evidence', 'fix'],
  properties: {
    id: { type: 'string' },
    pass: { type: 'boolean' },
    evidence: { type: 'string' },
    fix: { type: ['string', 'null'] },
  },
};

const BLIND_GRADER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scoresA', 'scoresB', 'winner', 'rationale', 'winner_request', 'rationale_request'],
  properties: {
    scoresA: {
      type: 'array',
      items: SCORE_ROW_SCHEMA,
    },
    scoresB: {
      type: 'array',
      items: SCORE_ROW_SCHEMA,
    },
    winner: {
      type: 'string',
      enum: ['A', 'B', 'tie'],
    },
    rationale: {
      type: 'string',
    },
    winner_request: {
      type: 'string',
      enum: ['A', 'B', 'tie'],
    },
    rationale_request: {
      type: 'string',
    },
  },
};

export interface BlindGraderArgs {
  graderModel: string;
  rawRequest: string;
  brief: BriefDetails;
  rubric: RubricItem[];
  outputA: string;
  outputB: string;
  codeChecksA?: RunRubricCodeChecksResult;
  codeChecksB?: RunRubricCodeChecksResult;
}

export interface BlindGraderSlotResult {
  scores: VerifierScore[];
  codeChecks: CodeCheckResult[];
  passedCount: number;
  totalCount: number;
  weightedPct: number;
  validQuoteCount: number;
}

export interface BlindGraderResult {
  slotA: BlindGraderSlotResult;
  slotB: BlindGraderSlotResult;
  winner: 'A' | 'B' | 'tie';
  rationale: string;
  winner_request: 'A' | 'B' | 'tie';
  rationale_request: string;
  thoughtSummary: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  rawText: string;
}

function normalizeScoresList(rawScores: unknown, rubric: RubricItem[], label: 'A' | 'B'): VerifierScore[] {
  const list = Array.isArray(rawScores) ? rawScores : [];
  const parsedById = new Map<string, VerifierScore>();

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;
    const pass = Boolean(rec.pass);
    const evidence = typeof rec.evidence === 'string' ? rec.evidence.trim() : '';
    const fix =
      typeof rec.fix === 'string' && rec.fix.trim().length > 0 ? rec.fix.trim() : null;
    parsedById.set(id, { id, pass, evidence, fix });
  }

  const scores: VerifierScore[] = rubric.map((item) => {
    const found = parsedById.get(item.id);
    if (found) return found;
    return {
      id: item.id,
      pass: false,
      evidence: '',
      fix: `Grader omitted criterion ${item.id} for Output ${label}.`,
    };
  });

  if (scores.length === 0) {
    for (const score of parsedById.values()) {
      scores.push(score);
    }
  }

  return scores;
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

function computeWeightedStats(scores: VerifierScore[], rubric: RubricItem[]): {
  passedCount: number;
  totalCount: number;
  weightedPct: number;
} {
  const weightById = new Map(rubric.map((r) => [r.id, r.weight]));
  const totalCount = scores.length;
  const passedCount = scores.filter((s) => s.pass).length;
  const totalWeight = scores.reduce((sum, s) => sum + (weightById.get(s.id) ?? 1), 0);
  const passedWeight = scores.reduce(
    (sum, s) => sum + (s.pass ? (weightById.get(s.id) ?? 1) : 0),
    0,
  );
  const weightedPct = totalWeight > 0 ? Math.round((passedWeight / totalWeight) * 100) : 0;
  return { passedCount, totalCount, weightedPct };
}

/**
 * Runs the M4/M5 blind grader in a brand-new session on GRADER_MODEL.
 * Receives ONLY the original user request, brief/rubric, pre-run deterministic code checks
 * for Output A and Output B, and outputs "A" and "B" in randomized order, explicitly instructed
 * to ignore length. Deterministic code checks remain authoritative for `code` criteria, while
 * `quotes_exist` checks run separately on every `llm` criterion for both outputs.
 */
export async function runBlindGrader(args: BlindGraderArgs): Promise<BlindGraderResult> {
  const detChecksA = args.codeChecksA?.codeChecks ?? [];
  const detChecksB = args.codeChecksB?.codeChecks ?? [];
  const detScoresA = args.codeChecksA?.codeScores ?? [];
  const detScoresB = args.codeChecksB?.codeScores ?? [];

  const handledByCodeIds = new Set([
    ...detChecksA.map((c) => c.id),
    ...detChecksB.map((c) => c.id),
  ]);
  const llmRubric = args.rubric.filter((item) => !handledByCodeIds.has(item.id));

  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const startedAt = Date.now();

  const systemInstruction = [
    'You are an independent blind grader running in a brand-new session.',
    'You are given the user\'s original request, a brief/rubric, pre-run deterministic code-check results (if any), and two anonymous candidate outputs labelled "Output A" and "Output B" in randomized order.',
    'You do NOT know which system generated Output A or Output B.',
    '',
    'Fairness and anti-bias rules:',
    '- IGNORE output length, word count, formatting flourishes, and verbosity unless explicitly required by a rubric criterion.',
    '- Never reward a longer answer just for being longer, and never penalize a concise answer that satisfies a criterion.',
    '- Judge Output A and Output B independently against every LLM rubric criterion listed in "LLM Rubric Criteria to Score" (return empty arrays [] if that list is empty).',
    '- Pre-run deterministic code checks have already run on BOTH Output A and Output B; do NOT re-score criteria handled by code checks, though you may mention their outcomes in `rationale`.',
    '- Return one score object per LLM rubric criterion (using exact criterion ids) in both `scoresA` and `scoresB`.',
    '- For every score row, `evidence` MUST be a short, exact verbatim substring copied directly from THAT candidate output (10 to 220 characters) supporting your verdict, or an empty string "" if that candidate fails by complete omission. Never paraphrase or fabricate quotes.',
    '- A deterministic server check (quotes_exist) runs separately on Output A and Output B; any passing verdict whose quote is missing verbatim from that output will automatically be flipped to fail.',
    '- If pass is false, give a brief concrete `fix` note explaining what is missing or wrong; if pass is true, set `fix` to null.',
    '- Set `winner` to "A", "B", or "tie" strictly based on combined code-check and rubric satisfaction (ignoring length), with a 1-3 sentence neutral `rationale` referring ONLY to "Output A" and "Output B".',
    '- Separately, set `winner_request` ("A", "B", or "tie") and a concise 1-2 sentence `rationale_request` judging which output better fulfills the user\'s ORIGINAL raw request independently of the formal rubric (still ignoring length).',
    '- Return JSON matching the schema and nothing else.',
  ].join('\n');

  const prompt = [
    '### Original User Request',
    args.rawRequest,
    '',
    '### Evaluation Brief (target specification)',
    JSON.stringify(args.brief, null, 2),
    '',
    '### LLM Rubric Criteria to Score',
    llmRubric.length > 0 ? JSON.stringify(llmRubric, null, 2) : '[] (all rubric criteria were verified deterministically by code checks)',
    '',
    '### Pre-Run Deterministic Code Check Results for Output A',
    detChecksA.length > 0 ? JSON.stringify(detChecksA, null, 2) : 'None',
    '',
    '### Pre-Run Deterministic Code Check Results for Output B',
    detChecksB.length > 0 ? JSON.stringify(detChecksB, null, 2) : 'None',
    '',
    '### Candidate Output A (exact text to quote from for scoresA)',
    '<<<OUTPUT_A_START>>>',
    args.outputA,
    '<<<OUTPUT_A_END>>>',
    '',
    '### Candidate Output B (exact text to quote from for scoresB)',
    '<<<OUTPUT_B_START>>>',
    args.outputB,
    '<<<OUTPUT_B_END>>>',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: args.graderModel,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseJsonSchema: BLIND_GRADER_JSON_SCHEMA,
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
    throw new Error('Blind grader returned an empty response');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid JSON';
    throw new Error(`Blind grader returned invalid JSON: ${detail}`);
  }

  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const rawScoresA = llmRubric.length > 0 ? normalizeScoresList(obj.scoresA, llmRubric, 'A') : [];
  const rawScoresB = llmRubric.length > 0 ? normalizeScoresList(obj.scoresB, llmRubric, 'B') : [];

  function runSlotQuoteChecks(outputText: string, rawScores: VerifierScore[]) {
    if (rawScores.length === 0) {
      return { scores: [] as VerifierScore[], codeChecks: [] as CodeCheckResult[] };
    }
    const checked = applyQuotesExistChecks(outputText, rawScores);
    const cleanedScores = checked.scores.map((score, idx): VerifierScore => {
      const original = rawScores[idx];
      if (original && !original.pass && !original.evidence.trim()) {
        return {
          id: score.id,
          pass: false,
          evidence: '',
          fix: original.fix,
          verifierPass: false,
          checkType: 'llm',
          checkFn: null,
        };
      }
      return score;
    });
    const cleanedChecks = checked.codeChecks.map((chk, idx) => {
      const original = rawScores[idx];
      if (original && !original.pass && !original.evidence.trim()) {
        return {
          ...chk,
          pass: true,
          detail: 'Criterion failed by omission (no passing quote to verify)',
        };
      }
      return chk;
    });
    return { scores: cleanedScores, codeChecks: cleanedChecks };
  }

  const checkedLlmA = runSlotQuoteChecks(args.outputA, rawScoresA);
  const checkedLlmB = runSlotQuoteChecks(args.outputB, rawScoresB);

  const mergedScoresA = mergeScoresInRubricOrder(args.rubric, detScoresA, checkedLlmA.scores);
  const mergedScoresB = mergeScoresInRubricOrder(args.rubric, detScoresB, checkedLlmB.scores);

  const mergedChecksA: CodeCheckResult[] = [...detChecksA, ...checkedLlmA.codeChecks];
  const mergedChecksB: CodeCheckResult[] = [...detChecksB, ...checkedLlmB.codeChecks];

  const statsA = computeWeightedStats(mergedScoresA, args.rubric);
  const statsB = computeWeightedStats(mergedScoresB, args.rubric);

  const rawWinner =
    obj.winner === 'A' || obj.winner === 'B' || obj.winner === 'tie' ? obj.winner : 'tie';

  // Anchor rubric winner to deterministic post-code-check & post-quotes_exist weighted score when scores differ.
  let winner: 'A' | 'B' | 'tie';
  if (statsA.weightedPct > statsB.weightedPct) {
    winner = 'A';
  } else if (statsB.weightedPct > statsA.weightedPct) {
    winner = 'B';
  } else {
    winner = rawWinner;
  }

  const winner_request: 'A' | 'B' | 'tie' =
    obj.winner_request === 'A' || obj.winner_request === 'B' || obj.winner_request === 'tie'
      ? obj.winner_request
      : winner;

  const rationale =
    typeof obj.rationale === 'string' && obj.rationale.trim().length > 0
      ? obj.rationale.trim()
      : 'Both outputs were scored blindly against the rubric with deterministic code checks and quotes_exist verified on each output.';

  const rationale_request =
    typeof obj.rationale_request === 'string' && obj.rationale_request.trim().length > 0
      ? obj.rationale_request.trim()
      : rationale;

  const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
  const tokensOut =
    (response.usageMetadata?.candidatesTokenCount ?? 0) +
    (response.usageMetadata?.thoughtsTokenCount ?? 0);
  const costUsd = estimateCostUsd(args.graderModel, tokensIn, tokensOut);

  return {
    slotA: {
      scores: mergedScoresA,
      codeChecks: mergedChecksA,
      passedCount: statsA.passedCount,
      totalCount: statsA.totalCount,
      weightedPct: statsA.weightedPct,
      validQuoteCount: checkedLlmA.codeChecks.filter((c) => c.pass).length,
    },
    slotB: {
      scores: mergedScoresB,
      codeChecks: mergedChecksB,
      passedCount: statsB.passedCount,
      totalCount: statsB.totalCount,
      weightedPct: statsB.weightedPct,
      validQuoteCount: checkedLlmB.codeChecks.filter((c) => c.pass).length,
    },
    winner,
    rationale,
    winner_request,
    rationale_request,
    thoughtSummary: thoughtParts.join('\n\n'),
    tokensIn,
    tokensOut,
    costUsd,
    latencyMs,
    rawText,
  };
}
