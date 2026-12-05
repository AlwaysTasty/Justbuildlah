import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { getGeminiApiKey } from './env.js';
import { estimateCostUsd } from './pricing.js';
import type { BriefDetails, CodeCheckResult, RubricItem, VerifierScore } from './types.js';

export interface PriorAttemptContext {
  attempt: number;
  outputPreview: string;
  scores: VerifierScore[];
  codeChecks: CodeCheckResult[];
}

export interface ContextPackBuildResult {
  packText: string;
  earlierRunsSummary: string;
  summaryTokensIn: number;
  summaryTokensOut: number;
  summaryCostUsd: number;
  summaryThought: string;
  summaryLatencyMs: number;
}

function clampSummaryChars(text: string, maxChars = 1150): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 3).trimEnd()}...`;
}

/**
 * Summarizes prior run output and verifier feedback into <= 300 tokens using PLANNER_MODEL
 * so the fresh worker never sees raw history (BLUEPRINT §10).
 */
async function summarizeEarlierRuns(
  plannerModel: string,
  brief: BriefDetails,
  rubric: RubricItem[],
  priorAttempts: PriorAttemptContext[],
): Promise<{
  summary: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  thoughtSummary: string;
  latencyMs: number;
}> {
  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const startedAt = Date.now();

  const failingItems = priorAttempts.flatMap((entry) =>
    entry.scores
      .filter((s) => !s.pass)
      .map((s) => ({
        attempt: entry.attempt,
        id: s.id,
        quoteValid: s.quoteValid,
        evidence: s.evidence,
        fix: s.fix,
      })),
  );

  const prompt = [
    'Summarize the earlier worker attempt(s) and verifier feedback for a fresh worker run.',
    'Hard limit: 180 words (<= 300 tokens). Be concrete and surgical.',
    'Include:',
    '1. Which rubric criteria passed and must be preserved.',
    '2. Exact failures (including any missing quotes_exist issues) and the specific fixes required in the new attempt.',
    '',
    `Brief objective: ${brief.objective}`,
    `Deliverable: ${brief.deliverable}`,
    '',
    'Rubric:',
    JSON.stringify(rubric, null, 2),
    '',
    'Prior attempts, deterministic code checks, and verifier findings:',
    JSON.stringify(
      priorAttempts.map((p) => ({
        attempt: p.attempt,
        codeChecks: p.codeChecks,
        scores: p.scores,
        outputExcerpt: p.outputPreview.slice(0, 1800),
      })),
      null,
      2,
    ),
    '',
    'Failing criteria to fix:',
    JSON.stringify(failingItems, null, 2),
  ].join('\n');

  const response = await ai.models.generateContent({
    model: plannerModel,
    contents: prompt,
    config: {
      systemInstruction:
        "You are Brief's context-pack compressor. Produce a crisp, high-signal revision brief of 180 words or fewer (strictly under 300 tokens). Plain text bullets only.",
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

  const rawSummary = (response.text ?? answerParts.join('')).trim();
  const fallback = failingItems
    .map((f) => `- [${f.id}] Fix: ${f.fix ?? 'Address criterion explicitly with verifiable detail.'}`)
    .join('\n');

  const summary = clampSummaryChars(rawSummary || fallback || 'Revise to satisfy all rubric items.');
  const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
  const tokensOut =
    (response.usageMetadata?.candidatesTokenCount ?? 0) +
    (response.usageMetadata?.thoughtsTokenCount ?? 0);
  const costUsd = estimateCostUsd(plannerModel, tokensIn, tokensOut);

  return {
    summary,
    tokensIn,
    tokensOut,
    costUsd,
    thoughtSummary: thoughtParts.join('\n\n'),
    latencyMs,
  };
}

/**
 * Builds the §10 context pack containing only:
 * brief, rubric, chosen skills, file references, and a <= 300-token summary of earlier runs.
 * Raw conversation history is never included.
 */
export async function buildContextPack(args: {
  plannerModel: string;
  brief: BriefDetails;
  rubric: RubricItem[];
  chosenSkillNames: string[];
  fileRefs: string[];
  outputFormat: string;
  assessmentDetected: boolean;
  priorAttempts: PriorAttemptContext[];
}): Promise<ContextPackBuildResult> {
  let earlierRunsSummary = 'First attempt; no prior runs or verifier feedback yet.';
  let summaryTokensIn = 0;
  let summaryTokensOut = 0;
  let summaryCostUsd = 0;
  let summaryThought = '';
  let summaryLatencyMs = 0;

  if (args.priorAttempts.length > 0) {
    const compressed = await summarizeEarlierRuns(
      args.plannerModel,
      args.brief,
      args.rubric,
      args.priorAttempts,
    );
    earlierRunsSummary = compressed.summary;
    summaryTokensIn = compressed.tokensIn;
    summaryTokensOut = compressed.tokensOut;
    summaryCostUsd = compressed.costUsd;
    summaryThought = compressed.thoughtSummary;
    summaryLatencyMs = compressed.latencyMs;
  }

  const lines = [
    '## Context Pack',
    '',
    '### Confirmed Brief',
    `- Objective: ${args.brief.objective}`,
    `- Deliverable: ${args.brief.deliverable}`,
    `- Audience: ${args.brief.audience || 'User'}`,
    `- Output format: ${args.outputFormat}`,
    `- Guardrail: ${
      args.assessmentDetected
        ? 'COACH MODE — graded assessment detected; provide study structure, guidance, and feedback only, never a final graded submission.'
        : 'Standard execution mode.'
    }`,
    '- Constraints:',
    ...(args.brief.constraints.length > 0
      ? args.brief.constraints.map((c) => `  - ${c}`)
      : ['  - None specified']),
    '',
    '### Verification Rubric (every criterion will be checked independently)',
    ...args.rubric.map(
      (r) =>
        `- [${r.id}] (weight ${r.weight}, check: ${r.check.type}${r.check.fn ? `:${r.check.fn}` : ''}) ${r.criterion}`,
    ),
    '',
    `### Active Skills Injected in System Instruction`,
    args.chosenSkillNames.length > 0 ? args.chosenSkillNames.join(', ') : 'None',
    '',
    '### Attached File References',
    args.fileRefs.length > 0 ? args.fileRefs.join(', ') : 'None',
    '',
    '### Summary of Earlier Runs & Verifier Feedback (<= 300 tokens)',
    earlierRunsSummary,
  ];

  return {
    packText: lines.join('\n'),
    earlierRunsSummary,
    summaryTokensIn,
    summaryTokensOut,
    summaryCostUsd,
    summaryThought,
    summaryLatencyMs,
  };
}
