import {
  GoogleGenAI,
  ThinkingLevel,
  mcpToTool,
  type CallableTool,
  type Candidate,
  type Content,
  type FunctionCall,
  type GenerateContentConfig,
  type GenerateContentResponse,
  type Part,
  type Tool,
  type ToolListUnion,
} from '@google/genai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { estimateCostUsd, mapThinkingLevel } from './pricing.js';
import type {
  BlueprintToolName,
  RecordedThinkingLevel,
  ToolCallLog,
  WorkerThinkingLevel,
} from './types.js';

export const NTUMODS_MCP_URL = process.env.NTUMODS_MCP_URL?.trim() || 'https://ntumods.com/mcp';

const MAX_TOOL_CODE_CHARS = 4_000;
const MAX_TOOL_RESULT_CHARS = 1_000;

export interface NtuModsExamRecord {
  code: string;
  found: boolean;
  semester: string | null;
  rawDate: string | null;
  isoDate: string | null;
  startTime: string | null;
  endTime: string | null;
  name: string | null;
  reason?: string;
}

export interface ToolRunArgs {
  ai: GoogleGenAI;
  model: string;
  thinking: WorkerThinkingLevel;
  enabledTools: BlueprintToolName[];
  prompt: string;
  systemInstruction?: string;
  responseMimeType?: string;
  logPrefix?: string;
}

export interface ToolRunResult {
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
  splitFallbackUsed: boolean;
}

function truncateToolText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}… [truncated]`;
}

/**
 * Normalizes dates like "5 May 2027", "27 April 2027", "2027-05-05", "2027/05/05",
 * or "May 5, 2027" into canonical ISO YYYY-MM-DD (UTC-safe, no timezone drift).
 */
export function normalizeDateToIso(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;

  // 1. YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = cleaned.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (isValidCalendarDate(year, month, day)) {
      return formatIsoDate(year, month, day);
    }
  }

  const monthMap: Record<string, number> = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    august: 8,
    sep: 9,
    sept: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
  };

  // 2. "5 May 2027" or "27 April 2027" (NTUMods native format)
  const dmyMatch = cleaned.match(/\b(\d{1,2})\s+([A-Za-z]+),?\s+(\d{4})\b/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = monthMap[dmyMatch[2].toLowerCase()];
    const year = Number(dmyMatch[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return formatIsoDate(year, month, day);
    }
  }

  // 3. "May 5, 2027" or "April 27 2027"
  const mdyMatch = cleaned.match(/\b([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (mdyMatch) {
    const month = monthMap[mdyMatch[1].toLowerCase()];
    const day = Number(mdyMatch[2]);
    const year = Number(mdyMatch[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return formatIsoDate(year, month, day);
    }
  }

  return null;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Maps built-in Gemini tools (google_search, url_context, code_execution).
 * NTUMods MCP is wired separately via StreamableHTTPClientTransport + mcpToTool.
 */
export function buildBuiltinGeminiTools(enabledTools: BlueprintToolName[]): Tool[] {
  const tools: Tool[] = [];
  const seen = new Set<BlueprintToolName>();

  for (const toolName of enabledTools) {
    if (seen.has(toolName)) continue;
    seen.add(toolName);

    switch (toolName) {
      case 'google_search':
        tools.push({ googleSearch: {} });
        break;
      case 'url_context':
        tools.push({ urlContext: {} });
        break;
      case 'code_execution':
        tools.push({ codeExecution: {} });
        break;
      case 'ntumods':
        // Handled via MCP Client + StreamableHTTPClientTransport + mcpToTool.
        break;
    }
  }

  return tools;
}

function formatCodeExecutionResult(outcome: string | undefined, output: string | undefined): string {
  const cleanOutcome = (outcome ?? '').replace(/^OUTCOME_/, '') || 'COMPLETED';
  const cleanOutput = typeof output === 'string' ? truncateToolText(output, MAX_TOOL_RESULT_CHARS) : '';
  return cleanOutput ? `[${cleanOutcome}] ${cleanOutput}` : `[${cleanOutcome}]`;
}

function extractCodeExecutionFromParts(parts: Part[]): ToolCallLog[] {
  const toolCalls: ToolCallLog[] = [];
  const pendingById = new Map<string, ToolCallLog>();
  const unpairedCodeCalls: ToolCallLog[] = [];

  for (const part of parts) {
    if (part.executableCode) {
      const language = part.executableCode.language ?? 'PYTHON';
      const code = truncateToolText(part.executableCode.code ?? '', MAX_TOOL_CODE_CHARS);
      const entry: ToolCallLog = {
        name: 'code_execution',
        args: { language, code },
        resultSummary: 'Executed (no output captured)',
        latencyMs: 0,
      };
      toolCalls.push(entry);
      if (part.executableCode.id) {
        pendingById.set(part.executableCode.id, entry);
      }
      unpairedCodeCalls.push(entry);
    }

    if (part.codeExecutionResult) {
      const resultSummary = formatCodeExecutionResult(
        part.codeExecutionResult.outcome,
        part.codeExecutionResult.output,
      );
      const matchById = part.codeExecutionResult.id
        ? pendingById.get(part.codeExecutionResult.id)
        : undefined;

      if (matchById) {
        matchById.resultSummary = resultSummary;
        pendingById.delete(part.codeExecutionResult.id!);
        const idx = unpairedCodeCalls.indexOf(matchById);
        if (idx >= 0) unpairedCodeCalls.splice(idx, 1);
      } else if (unpairedCodeCalls.length > 0) {
        const paired = unpairedCodeCalls.shift()!;
        paired.resultSummary = resultSummary;
      } else {
        toolCalls.push({
          name: 'code_execution',
          args: { outcome: part.codeExecutionResult.outcome ?? 'OUTCOME_UNSPECIFIED' },
          resultSummary,
          latencyMs: 0,
        });
      }
    }
  }

  return toolCalls;
}

/**
 * Extracts built-in tool calls (google_search, url_context, code_execution) from
 * a Gemini candidate and any prior AFC model turns.
 */
export function extractBuiltinToolCalls(
  candidate: Candidate | undefined,
  afcHistory?: Content[],
): ToolCallLog[] {
  const toolCalls: ToolCallLog[] = [];

  // 1. Code execution parts from earlier automatic-function-calling model turns
  if (Array.isArray(afcHistory) && afcHistory.length > 0) {
    for (const turn of afcHistory) {
      if (turn.role !== 'model' || !Array.isArray(turn.parts)) continue;
      toolCalls.push(...extractCodeExecutionFromParts(turn.parts));
    }
  }

  if (!candidate) return toolCalls;

  // 2. Google Search grounding queries
  const grounding = candidate.groundingMetadata;
  const webSources = (grounding?.groundingChunks ?? [])
    .map((chunk) => chunk.web?.title?.trim() || chunk.web?.uri?.trim() || '')
    .filter((label) => label.length > 0);
  const searchResultSummary =
    webSources.length > 0
      ? `${webSources.length} grounding source(s): ${webSources.slice(0, 3).join(', ')}${webSources.length > 3 ? ` (+${webSources.length - 3} more)` : ''}`
      : 'Grounded web search executed';

  const webSearchQueries = grounding?.webSearchQueries ?? [];
  for (const rawQuery of webSearchQueries) {
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    if (!query) continue;
    toolCalls.push({
      name: 'google_search',
      args: { query },
      resultSummary: truncateToolText(searchResultSummary, MAX_TOOL_RESULT_CHARS),
      latencyMs: 0,
    });
  }

  // 3. URL Context retrievals
  const urlMetadata = candidate.urlContextMetadata?.urlMetadata ?? [];
  for (const entry of urlMetadata) {
    const url = entry.retrievedUrl?.trim() ?? '';
    if (!url) continue;
    const status = (entry.urlRetrievalStatus ?? 'RETRIEVED').replace(/^URL_RETRIEVAL_STATUS_/, '');
    toolCalls.push({
      name: 'url_context',
      args: { url },
      resultSummary: status,
      latencyMs: 0,
    });
  }

  // 4. Final candidate code execution parts
  const parts = candidate.content?.parts ?? [];
  toolCalls.push(...extractCodeExecutionFromParts(parts));

  return toolCalls;
}

function summarizeMcpCallPart(part: Part | undefined): string {
  const response = part?.functionResponse?.response;
  if (!response || typeof response !== 'object') {
    return 'Completed';
  }
  const rec = response as Record<string, unknown>;
  const target = rec.error && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : rec;
  const content = Array.isArray(target.content) ? target.content : [];
  const textBlocks = content
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => (typeof item.text === 'string' ? item.text.trim() : ''))
    .filter((t) => t.length > 0);

  if (textBlocks.length > 0) {
    const prefix = rec.error || target.isError === true ? '[MCP error] ' : '';
    return truncateToolText(`${prefix}${textBlocks.join(' ')}`, MAX_TOOL_RESULT_CHARS);
  }

  try {
    return truncateToolText(JSON.stringify(response), MAX_TOOL_RESULT_CHARS);
  } catch {
    return 'Completed';
  }
}

export interface OpenNtuModsSession {
  client: Client;
  close: () => Promise<void>;
}

/**
 * Connects to the NTUMods remote MCP server over Streamable HTTP (no API key needed).
 */
export async function openNtuModsMcpClient(): Promise<OpenNtuModsSession> {
  const transport = new StreamableHTTPClientTransport(new URL(NTUMODS_MCP_URL));
  const client = new Client({ name: 'brief-mcp-client', version: '0.1.0' });
  await client.connect(transport);

  return {
    client,
    close: async () => {
      await client.close().catch(() => undefined);
    },
  };
}

/**
 * Wraps @google/genai's mcpToTool(client) so every automatic function call made by
 * Gemini is recorded with exact name, args, resultSummary, and latencyMs.
 */
export function createLoggedNtuModsTool(
  client: Client,
  toolCallSink: ToolCallLog[],
): CallableTool {
  const baseTool = mcpToTool(client);

  return {
    tool: () => baseTool.tool(),
    callTool: async (functionCalls: FunctionCall[]): Promise<Part[]> => {
      const responseParts: Part[] = [];
      for (const fc of functionCalls) {
        const callStart = Date.now();
        const toolName = fc.name ? `ntumods.${fc.name}` : 'ntumods.tool';
        try {
          const singleParts = await baseTool.callTool([fc]);
          const callLatencyMs = Date.now() - callStart;
          toolCallSink.push({
            name: toolName,
            args: fc.args ?? {},
            resultSummary: summarizeMcpCallPart(singleParts[0]),
            latencyMs: callLatencyMs,
          });
          responseParts.push(...singleParts);
        } catch (err) {
          const callLatencyMs = Date.now() - callStart;
          const errMsg = err instanceof Error ? err.message : String(err);
          toolCallSink.push({
            name: toolName,
            args: fc.args ?? {},
            resultSummary: truncateToolText(`ERROR: ${errMsg}`, MAX_TOOL_RESULT_CHARS),
            latencyMs: callLatencyMs,
          });
          throw err;
        }
      }
      return responseParts;
    },
  };
}

function extractMcpText(result: unknown): { text: string; isError: boolean } {
  const obj = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  const isError = Boolean(obj.isError);
  const content = Array.isArray(obj.content) ? obj.content : [];
  const text = content
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => (typeof c.text === 'string' ? c.text : ''))
    .filter((t) => t.length > 0)
    .join('\n')
    .trim();
  return { text, isError };
}

/**
 * Deterministically fetches official exam records for a set of NTU module codes
 * directly from https://ntumods.com/mcp via get_exam. Used by checks.ts.
 */
export async function fetchNtuModsExams(
  moduleCodes: string[],
): Promise<Map<string, NtuModsExamRecord>> {
  const uniqueCodes = Array.from(
    new Set(
      moduleCodes
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z0-9]{2,12}$/.test(c)),
    ),
  );

  const results = new Map<string, NtuModsExamRecord>();
  if (uniqueCodes.length === 0) return results;

  const session = await openNtuModsMcpClient();
  try {
    await Promise.all(
      uniqueCodes.map(async (code) => {
        try {
          const raw = await session.client.callTool({
            name: 'get_exam',
            arguments: { code },
          });
          const { text, isError } = extractMcpText(raw);
          if (isError || !text) {
            results.set(code, {
              code,
              found: false,
              semester: null,
              rawDate: null,
              isoDate: null,
              startTime: null,
              endTime: null,
              name: null,
              reason: text || `No exam record found for ${code}`,
            });
            return;
          }

          const parsed = JSON.parse(text) as Record<string, unknown>;
          const rawDate = typeof parsed.date === 'string' ? parsed.date.trim() : null;
          const isoDate = normalizeDateToIso(rawDate);
          results.set(code, {
            code,
            found: Boolean(isoDate),
            semester: typeof parsed.semester === 'string' ? parsed.semester : null,
            rawDate,
            isoDate,
            startTime: typeof parsed.start_time === 'string' ? parsed.start_time : null,
            endTime: typeof parsed.end_time === 'string' ? parsed.end_time : null,
            name: typeof parsed.name === 'string' ? parsed.name : null,
            reason: isoDate ? undefined : `Unparseable exam date from NTUMods: ${rawDate ?? 'empty'}`,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          results.set(code, {
            code,
            found: false,
            semester: null,
            rawDate: null,
            isoDate: null,
            startTime: null,
            endTime: null,
            name: null,
            reason: `NTUMods lookup error: ${msg}`,
          });
        }
      }),
    );
  } finally {
    await session.close();
  }

  return results;
}

interface SingleChatExecutionResult {
  outputText: string;
  thoughtSummary: string;
  thinking: RecordedThinkingLevel;
  builtinToolCalls: ToolCallLog[];
  tokensIn: number;
  tokensOut: number;
  candidatesTokens: number;
  thoughtsTokens: number;
  latencyMs: number;
}

function collectThoughtsAndAnswer(response: GenerateContentResponse): {
  thoughtSummary: string;
  outputText: string;
} {
  const thoughtParts: string[] = [];
  const answerParts: string[] = [];

  // Include thoughts from earlier AFC turns if any
  const afcHistory = response.automaticFunctionCallingHistory ?? [];
  for (const turn of afcHistory) {
    if (turn.role !== 'model' || !Array.isArray(turn.parts)) continue;
    for (const part of turn.parts) {
      if (part.thought && typeof part.text === 'string' && part.text.trim()) {
        thoughtParts.push(part.text.trim());
      }
    }
  }

  const candidateParts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of candidateParts) {
    if (typeof part.text !== 'string') continue;
    if (part.thought) {
      if (part.text.trim()) thoughtParts.push(part.text.trim());
    } else {
      answerParts.push(part.text);
    }
  }

  const outputText = (answerParts.join('') || response.text || '').trim();
  return {
    thoughtSummary: thoughtParts.join('\n\n'),
    outputText,
  };
}

/**
 * Executes a single SDK Chat request (preserving thought signatures across any
 * automatic function calling turns) with xhigh -> HIGH single-retry fallback.
 */
async function executeSdkChatCall(args: {
  ai: GoogleGenAI;
  model: string;
  thinking: WorkerThinkingLevel;
  prompt: string;
  systemInstruction?: string;
  tools: ToolListUnion;
  includeServerSideToolInvocations: boolean;
  responseMimeType?: string;
  logPrefix: string;
}): Promise<SingleChatExecutionResult> {
  const startedAt = Date.now();
  let recordedThinking: RecordedThinkingLevel = args.thinking;

  const sendWithThinking = async (thinkingLevel: ThinkingLevel): Promise<GenerateContentResponse> => {
    const config: GenerateContentConfig = {
      maxOutputTokens: 65536,
      thinkingConfig: {
        thinkingLevel,
        includeThoughts: true,
      },
      ...(args.systemInstruction ? { systemInstruction: args.systemInstruction } : {}),
      ...(args.responseMimeType ? { responseMimeType: args.responseMimeType } : {}),
      ...(args.tools.length > 0 ? { tools: args.tools } : {}),
      ...(args.includeServerSideToolInvocations
        ? { toolConfig: { includeServerSideToolInvocations: true } }
        : {}),
    };

    // Using SDK chat ensures automatic function calling keeps thoughtSignature intact across turns.
    const chat = args.ai.chats.create({
      model: args.model,
      config,
    });
    return chat.sendMessage({ message: args.prompt });
  };

  let response: GenerateContentResponse;
  try {
    response = await sendWithThinking(mapThinkingLevel(args.thinking));
  } catch (err) {
    if (args.thinking !== 'xhigh') {
      throw err;
    }
    console.warn(
      `[${args.logPrefix}] chat.sendMessage failed with thinking="xhigh" on model=${args.model}; retrying once with ThinkingLevel.HIGH:`,
      err instanceof Error ? err.message : err,
    );
    recordedThinking = 'high (fallback)';
    response = await sendWithThinking(ThinkingLevel.HIGH);
  }

  const latencyMs = Date.now() - startedAt;
  const candidate = response.candidates?.[0];
  const { thoughtSummary, outputText } = collectThoughtsAndAnswer(response);
  const builtinToolCalls = extractBuiltinToolCalls(candidate, response.automaticFunctionCallingHistory);

  const tokensIn = response.usageMetadata?.promptTokenCount ?? 0;
  const candidatesTokens = response.usageMetadata?.candidatesTokenCount ?? 0;
  const thoughtsTokens = response.usageMetadata?.thoughtsTokenCount ?? 0;
  const tokensOut = candidatesTokens + thoughtsTokens;

  return {
    outputText,
    thoughtSummary,
    thinking: recordedThinking,
    builtinToolCalls,
    tokensIn,
    tokensOut,
    candidatesTokens,
    thoughtsTokens,
    latencyMs,
  };
}

/**
 * Runs a worker or baseline call with the requested tools:
 * - Built-in Gemini tools (google_search, url_context, code_execution)
 * - Remote NTUMods MCP server (https://ntumods.com/mcp) via mcpToTool
 *
 * Uses the SDK Chat + automatic function calling so thought signatures are preserved.
 * If mixing built-in tools and MCP tools in one request throws an error, automatically
 * splits the work into Request 1 (MCP-only gather) + Request 2 (built-in-only synthesis).
 */
export async function runModelWithTools(args: ToolRunArgs): Promise<ToolRunResult> {
  const logPrefix = args.logPrefix ?? 'tools';
  const builtinTools = buildBuiltinGeminiTools(args.enabledTools);
  const useNtuMods = args.enabledTools.includes('ntumods');

  const mcpCalls: ToolCallLog[] = [];
  let mcpSession: OpenNtuModsSession | null = null;
  let loggedMcpTool: CallableTool | null = null;

  if (useNtuMods) {
    try {
      mcpSession = await openNtuModsMcpClient();
      loggedMcpTool = createLoggedNtuModsTool(mcpSession.client, mcpCalls);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[${logPrefix}] Failed to connect to NTUMods MCP (${NTUMODS_MCP_URL}): ${msg}`);
      mcpCalls.push({
        name: 'ntumods.connect',
        args: { url: NTUMODS_MCP_URL },
        resultSummary: `Connection failed: ${truncateToolText(msg, 300)}`,
        latencyMs: 0,
      });
    }
  }

  try {
    const hasMixedTools = Boolean(loggedMcpTool && builtinTools.length > 0);
    const combinedTools: ToolListUnion = [
      ...(loggedMcpTool ? [loggedMcpTool] : []),
      ...builtinTools,
    ];

    try {
      const single = await executeSdkChatCall({
        ai: args.ai,
        model: args.model,
        thinking: args.thinking,
        prompt: args.prompt,
        systemInstruction: args.systemInstruction,
        tools: combinedTools,
        includeServerSideToolInvocations: hasMixedTools,
        responseMimeType: args.responseMimeType,
        logPrefix,
      });

      const allToolCalls = [...mcpCalls, ...single.builtinToolCalls];
      const costUsd = estimateCostUsd(args.model, single.tokensIn, single.tokensOut);

      return {
        outputText: single.outputText,
        thoughtSummary: single.thoughtSummary,
        thinking: single.thinking,
        toolCalls: allToolCalls,
        tokensIn: single.tokensIn,
        tokensOut: single.tokensOut,
        candidatesTokens: single.candidatesTokens,
        thoughtsTokens: single.thoughtsTokens,
        costUsd,
        latencyMs: single.latencyMs,
        splitFallbackUsed: false,
      };
    } catch (primaryErr) {
      // If mixing built-in and MCP tools in one request failed, split into two requests (BLUEPRINT §9).
      if (hasMixedTools && loggedMcpTool) {
        console.warn(
          `[${logPrefix}] Combined MCP + built-in tools call failed; splitting into MCP gather + built-in synthesis:`,
          primaryErr instanceof Error ? primaryErr.message : primaryErr,
        );

        const mcpStartIndex = mcpCalls.length;
        const gatherPrompt = [
          'Use the NTUMods MCP tools (get_exam, get_module, list_exams, list_semesters) to look up ALL module details and official exam dates/times needed for the task below.',
          'Do not write the full final deliverable yet — return a concise, factual JSON or structured summary of every NTUMods record you retrieved.',
          '',
          args.prompt,
        ].join('\n');

        const mcpRes = await executeSdkChatCall({
          ai: args.ai,
          model: args.model,
          thinking: args.thinking,
          prompt: gatherPrompt,
          systemInstruction:
            'You are a factual tool-gathering step. Call NTUMods MCP tools to fetch verified module and exam data. Never invent dates.',
          tools: [loggedMcpTool],
          includeServerSideToolInvocations: false,
          logPrefix: `${logPrefix}-mcp`,
        });

        const freshMcpCalls = mcpCalls.slice(mcpStartIndex);
        const mcpAuditLines = freshMcpCalls.map(
          (c) => `- ${c.name}(${JSON.stringify(c.args)}) => ${c.resultSummary}`,
        );

        const synthesisPrompt = [
          args.prompt,
          '',
          '## Verified NTUMods MCP Lookup Results (retrieved in Step 1)',
          mcpRes.outputText || '(No narrative summary returned)',
          ...(mcpAuditLines.length > 0 ? ['', 'Raw MCP tool calls:', ...mcpAuditLines] : []),
        ].join('\n');

        let synthRes: SingleChatExecutionResult;
        try {
          synthRes = await executeSdkChatCall({
            ai: args.ai,
            model: args.model,
            thinking: args.thinking,
            prompt: synthesisPrompt,
            systemInstruction: args.systemInstruction,
            tools: builtinTools,
            includeServerSideToolInvocations: false,
            responseMimeType: args.responseMimeType,
            logPrefix: `${logPrefix}-builtin`,
          });
        } catch (synthErr) {
          if (!args.responseMimeType) throw synthErr;
          console.warn(
            `[${logPrefix}] Built-in synthesis with responseMimeType="${args.responseMimeType}" failed; retrying without MIME lock:`,
            synthErr instanceof Error ? synthErr.message : synthErr,
          );
          synthRes = await executeSdkChatCall({
            ai: args.ai,
            model: args.model,
            thinking: args.thinking,
            prompt: synthesisPrompt,
            systemInstruction: args.systemInstruction,
            tools: builtinTools,
            includeServerSideToolInvocations: false,
            logPrefix: `${logPrefix}-builtin-plain`,
          });
        }

        const totalTokensIn = mcpRes.tokensIn + synthRes.tokensIn;
        const totalCandidatesTokens = mcpRes.candidatesTokens + synthRes.candidatesTokens;
        const totalThoughtsTokens = mcpRes.thoughtsTokens + synthRes.thoughtsTokens;
        const totalTokensOut = totalCandidatesTokens + totalThoughtsTokens;
        const totalLatencyMs = mcpRes.latencyMs + synthRes.latencyMs;
        const combinedThoughts = [mcpRes.thoughtSummary, synthRes.thoughtSummary]
          .filter((t) => t.trim().length > 0)
          .join('\n\n');
        const recordedThinking: RecordedThinkingLevel =
          mcpRes.thinking === 'high (fallback)' || synthRes.thinking === 'high (fallback)'
            ? 'high (fallback)'
            : synthRes.thinking;

        return {
          outputText: synthRes.outputText,
          thoughtSummary: combinedThoughts,
          thinking: recordedThinking,
          toolCalls: [...mcpCalls, ...mcpRes.builtinToolCalls, ...synthRes.builtinToolCalls],
          tokensIn: totalTokensIn,
          tokensOut: totalTokensOut,
          candidatesTokens: totalCandidatesTokens,
          thoughtsTokens: totalThoughtsTokens,
          costUsd: estimateCostUsd(args.model, totalTokensIn, totalTokensOut),
          latencyMs: totalLatencyMs,
          splitFallbackUsed: true,
        };
      }

      // If non-mixed call failed specifically while responseMimeType was set with tools, retry without MIME lock.
      if (args.responseMimeType && combinedTools.length > 0) {
        console.warn(
          `[${logPrefix}] Call with responseMimeType="${args.responseMimeType}" and tools failed; retrying without MIME lock:`,
          primaryErr instanceof Error ? primaryErr.message : primaryErr,
        );
        const retry = await executeSdkChatCall({
          ai: args.ai,
          model: args.model,
          thinking: args.thinking,
          prompt: args.prompt,
          systemInstruction: args.systemInstruction,
          tools: combinedTools,
          includeServerSideToolInvocations: hasMixedTools,
          logPrefix: `${logPrefix}-plain`,
        });

        const allToolCalls = [...mcpCalls, ...retry.builtinToolCalls];
        return {
          outputText: retry.outputText,
          thoughtSummary: retry.thoughtSummary,
          thinking: retry.thinking,
          toolCalls: allToolCalls,
          tokensIn: retry.tokensIn,
          tokensOut: retry.tokensOut,
          candidatesTokens: retry.candidatesTokens,
          thoughtsTokens: retry.thoughtsTokens,
          costUsd: estimateCostUsd(args.model, retry.tokensIn, retry.tokensOut),
          latencyMs: retry.latencyMs,
          splitFallbackUsed: false,
        };
      }

      throw primaryErr;
    }
  } finally {
    if (mcpSession) {
      await mcpSession.close();
    }
  }
}
