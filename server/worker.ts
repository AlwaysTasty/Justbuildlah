import { GoogleGenAI } from '@google/genai';
import { getGeminiApiKey } from './env.js';
import type { SkillDefinition } from './skills.js';
import {
  buildBuiltinGeminiTools,
  extractBuiltinToolCalls,
  runModelWithTools,
} from './tools.js';
import type {
  BlueprintToolName,
  RecordedThinkingLevel,
  ToolCallLog,
  WorkerThinkingLevel,
} from './types.js';

// Re-export helpers for backwards compatibility with any callers/tests
export { buildBuiltinGeminiTools as buildGeminiTools, extractBuiltinToolCalls as extractToolCalls };

export interface DirectWorkerArgs {
  model: string;
  thinking: WorkerThinkingLevel;
  skills: SkillDefinition[];
  enabledTools: BlueprintToolName[];
  workerPrompt: string;
  contextPackText: string;
  outputFormat: string;
}

export interface DirectWorkerResult {
  outputText: string;
  thoughtSummary: string;
  thinking: RecordedThinkingLevel;
  toolCalls: ToolCallLog[];
  tokensIn: number;
  tokensOut: number;
  candidatesTokens: number;
  thoughtsTokens: number;
  costUsd: number;
  latencyMs: number;
  combinedInput: string;
}

export function isExamPrepOutputFormat(outputFormat: string): boolean {
  const lower = outputFormat.trim().toLowerCase();
  return (
    lower.startsWith('json:exam') ||
    lower === 'json:plan' ||
    lower === 'json:study_plan' ||
    lower === 'exam_plan'
  );
}

const EXAM_PREP_JSON_CONTRACT = [
  '=== REQUIRED §11 EXAM-PREP PLAN JSON OUTPUT CONTRACT ===',
  'Return ONLY a single valid JSON object (no markdown fences, no commentary outside the JSON) matching this exact structure:',
  '{',
  '  "exams": [',
  '    { "module": "SC2001", "date": "2027-04-27", "name": "ALGORITHM DESIGN & ANALYSIS", "start_time": "9.00 am", "end_time": "11.00 am", "semester": "2026;2" }',
  '  ],',
  '  "plan": [',
  '    { "date": "2027-04-15", "module": "SC2001", "hours": 2, "topic": "Concrete active-recall & past-paper topic" }',
  '  ],',
  '  "daily_hours_budget": 4,',
  '  "summary": "Brief 2-4 sentence overview of strategy, pacing, and verifiable exam-date anchors."',
  '}',
  '',
  'Strict rules for this JSON:',
  '1. ALWAYS call NTUMods MCP tools (get_exam for EVERY module code, and get_module/list_exams if needed) before writing the JSON. Never guess or fabricate NTU exam dates.',
  '2. Format all dates in both `exams[].date` and `plan[].date` as ISO `YYYY-MM-DD` (converting NTUMods dates like "5 May 2027" -> "2027-05-05"). If NTUMods explicitly says a module has no final exam listed for the current semester, set its `exams[].date` to `"none"`.',
  '3. NEVER schedule any `plan[]` block for a module on a date strictly after that module\'s exam date.',
  '4. Sum `hours` across all `plan[]` blocks on every calendar `date` (you may verify with `code_execution` Python) and guarantee NO day exceeds the user\'s daily study-hour budget.',
  '5. Ensure EVERY requested module appears in `plan[]` with total hours >= the required minimum (at least 2 hours each unless a higher minimum is specified).',
  '6. Make every `plan[].topic` concrete, specific, and actionable so an independent verifier can quote exact strings verbatim from your JSON.',
].join('\n');

function buildWorkerSystemInstruction(skills: SkillDefinition[], outputFormat: string): string {
  const sections: string[] = [
    "You are Brief's execution worker. Produce the final deliverable directly and completely, following the confirmed brief, constraints, rubric, and injected skills below.",
    `Requested output format: ${outputFormat}.`,
    'Do not ask clarifying questions and do not invent unverified external facts. Include clear, concrete, verifiable statements so an independent verifier can quote exact evidence from your output.',
  ];

  if (isExamPrepOutputFormat(outputFormat)) {
    sections.push('', EXAM_PREP_JSON_CONTRACT);
  }

  if (skills.length > 0) {
    sections.push('', '=== INJECTED SKILLS ===');
    for (const skill of skills) {
      sections.push('', `--- SKILL: ${skill.name} ---`, skill.fullText);
    }
  }

  return sections.join('\n');
}

/**
 * Runs the direct worker in a fresh session on WORKER_MODEL at the planner's
 * chosen thinking level with built-in tools and NTUMods MCP via tools.ts.
 * Never receives raw conversation history.
 */
export async function runDirectWorker(args: DirectWorkerArgs): Promise<DirectWorkerResult> {
  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
  const systemInstruction = buildWorkerSystemInstruction(args.skills, args.outputFormat);
  const combinedInput = [
    '## Task Instructions',
    args.workerPrompt,
    '',
    args.contextPackText,
  ].join('\n');

  const isJsonFormat = args.outputFormat.trim().toLowerCase().startsWith('json');

  const result = await runModelWithTools({
    ai,
    model: args.model,
    thinking: args.thinking,
    enabledTools: args.enabledTools,
    prompt: combinedInput,
    systemInstruction,
    responseMimeType: isJsonFormat ? 'application/json' : undefined,
    logPrefix: 'worker',
  });

  if (!result.outputText) {
    throw new Error('Worker returned an empty deliverable');
  }

  return {
    outputText: result.outputText,
    thoughtSummary: result.thoughtSummary,
    thinking: result.thinking,
    toolCalls: result.toolCalls,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    candidatesTokens: result.candidatesTokens,
    thoughtsTokens: result.thoughtsTokens,
    costUsd: result.costUsd,
    latencyMs: result.latencyMs,
    combinedInput,
  };
}

export interface BaselineWorkerArgs {
  model: string;
  thinking: WorkerThinkingLevel;
  enabledTools: BlueprintToolName[];
  rawPrompt: string;
}

export interface BaselineWorkerResult {
  outputText: string;
  thoughtSummary: string;
  thinking: RecordedThinkingLevel;
  toolCalls: ToolCallLog[];
  tokensIn: number;
  tokensOut: number;
  candidatesTokens: number;
  thoughtsTokens: number;
  costUsd: number;
  latencyMs: number;
}

/**
 * Runs the M4/M5 baseline in a fresh session using ONLY the user's ORIGINAL raw
 * prompt on the same WORKER_MODEL, thinking level, and tools (including NTUMods
 * MCP when includeTools=true) — with no brief, no skills, no system instruction,
 * and no verify loop.
 */
export async function runBaselineWorker(args: BaselineWorkerArgs): Promise<BaselineWorkerResult> {
  const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });

  const result = await runModelWithTools({
    ai,
    model: args.model,
    thinking: args.thinking,
    enabledTools: args.enabledTools,
    prompt: args.rawPrompt,
    logPrefix: 'baseline',
  });

  if (!result.outputText) {
    throw new Error('Baseline worker returned an empty output');
  }

  return {
    outputText: result.outputText,
    thoughtSummary: result.thoughtSummary,
    thinking: result.thinking,
    toolCalls: result.toolCalls,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    candidatesTokens: result.candidatesTokens,
    thoughtsTokens: result.thoughtsTokens,
    costUsd: result.costUsd,
    latencyMs: result.latencyMs,
  };
}
