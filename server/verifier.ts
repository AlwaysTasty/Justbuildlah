import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { getGeminiApiKey } from './env.js';
import { estimateCostUsd } from './pricing.js';
import type {
  BriefDetails,
  CodeCheckResult,
  RubricItem,
  VerifierOutput,
  VerifierScore,
} from './types.js';

const VERIFIER_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scores', 'overall'],
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'pass', 'evidence', 'fix'],
        properties: {
          id: { type: 'string' },
          pass: { type: 'boolean' },
          evidence: { type: 'string' },
          fix: { type: ['string', 'null'] },
        },
      },
    },
    overall: {
      type: 'string',
      enum: ['pass', 'revise'],
    },
  },
};

export interface VerifierCallResult {
  output: VerifierOutput;
  thoughtSummary: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  rawText: string;
}

function normalizeVerifierOutput(raw: unknown, rubric: RubricItem[]): VerifierOutput {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawScores = Array.isArray(obj.scores) ? obj.scores : [];

  const parsedById = new Map<string, VerifierScore>();
  for (const entry of rawScores) {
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

  // Ensure every rubric criterion has an explicit score row.
  const scores: VerifierScore[] = rubric.map((item) => {
    const found = parsedById.get(item.id);
    if (found) return found;
    return {
      id: item.id,
      pass: false,
      evidence: '',
      fix: `Verifier omitted criterion ${item.id}; address "${item.criterion}" explicitly.`,
    };
  });

  // Include any extra IDs if rubric was empty.
  if (scores.length === 0) {
    for (const score of parsedById.values()) {
      scores.push(score);
    }
  }

  const allPassed = scores.length > 0 && scores.every((s) => s.pass);
  const rawOverall = obj.overall === 'pass' ? 'pass' : 'revise';
  const overall: 'pass' | 'revise' = rawOverall === 'pass' && allPassed ? 'pass' : 'revise';

  return { scores, overall };
}

/**
 * Runs the independent verifier in a brand-new session on VERIFIER_MODEL.
 * Sees ONLY the brief, rubric, worker output, and any pre-run deterministic code-check results.
 * Criteria already decided by deterministic code checks are excluded from LLM scoring so code
 * checks remain authoritative while the verifier scores every remaining `llm` criterion.
 */
export async function runVerifier(args: {
  verifierModel: string;
  brief: BriefDetails;
  rubric: RubricItem[];
  workerOutput: string;
  codeCheckResults: CodeCheckResult[];
}): Promise<VerifierCallResult> {
  const handledByCodeIds = new Set(args.codeCheckResults.map((c) => c.id));
  const llmRubric = args.rubric.filter((item) => !handledByCodeIds.has(item.id));

  // If every criterion in the rubric was already decided deterministically by code checks,
  // skip the LLM verifier call and return immediately.
  if (llmRubric.length === 0) {
    const allCodePassed =
      args.codeCheckResults.length > 0 && args.codeCheckResults.every((c) => c.pass);
    return {
      output: {
        scores: [],
        overall: allCodePassed ? 'pass' : 'revise',
      },
      thoughtSummary: 'All rubric criteria were verified deterministically by code checks.',
      tokensIn: 0,
      tokensOut: 0,
      costUsd: 0,
      latencyMs: 0,
      rawText: JSON.stringify({
        scores: [],
        overall: allCodePassed ? 'pass' : 'revise',
      }),
    };
  }

  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const startedAt = Date.now();

  const systemInstruction = [
    "You are Brief's independent verifier running in a fresh session. Evaluate the worker's output strictly against the brief and every LLM rubric criterion listed below.",
    '',
    'Strict evidence rules:',
    '- Return one score object per LLM rubric criterion listed in "Rubric Criteria to Score" using its exact id.',
    '- Pre-run deterministic code checks have already run and are shown for context; do NOT re-score criteria that were already handled by code checks.',
    '- For every criterion you score, `evidence` MUST be a short, exact verbatim substring copied directly from the worker output (10 to 220 characters) that supports your pass/fail verdict. Never paraphrase, never add ellipses inside the quote, and never fabricate text.',
    '- A deterministic server check (quotes_exist) will verify that every evidence string appears verbatim in the worker output; any missing quote automatically fails that criterion.',
    '- If pass is false, provide a concrete, targeted `fix` instruction describing what the next worker attempt must change. If pass is true, set `fix` to null.',
    '- Set `overall` to "pass" ONLY if every criterion you scored passes AND every pre-run code check passed; otherwise set `overall` to "revise".',
    '- Return JSON matching the schema and nothing else.',
  ].join('\n');

  const prompt = [
    '### Confirmed Brief',
    JSON.stringify(args.brief, null, 2),
    '',
    '### Rubric Criteria to Score (LLM criteria)',
    JSON.stringify(llmRubric, null, 2),
    '',
    '### Pre-Run Deterministic Code Check Results (already verified in code)',
    args.codeCheckResults.length > 0
      ? JSON.stringify(args.codeCheckResults, null, 2)
      : 'None (no deterministic plan code checks in this rubric; evaluate every criterion above using exact verbatim evidence from the output).',
    '',
    '### Worker Output (exact text to quote from)',
    '<<<OUTPUT_START>>>',
    args.workerOutput,
    '<<<OUTPUT_END>>>',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: args.verifierModel,
    contents: prompt,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseJsonSchema: VERIFIER_RESPONSE_JSON_SCHEMA,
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
    throw new Error('Verifier returned an empty response');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid JSON';
    throw new Error(`Verifier returned invalid JSON: ${detail}`);
  }

  const output = normalizeVerifierOutput(parsed, llmRubric);
  const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
  const tokensOut =
    (response.usageMetadata?.candidatesTokenCount ?? 0) +
    (response.usageMetadata?.thoughtsTokenCount ?? 0);
  const costUsd = estimateCostUsd(args.verifierModel, tokensIn, tokensOut);

  return {
    output,
    thoughtSummary: thoughtParts.join('\n\n'),
    tokensIn,
    tokensOut,
    costUsd,
    latencyMs,
    rawText,
  };
}
