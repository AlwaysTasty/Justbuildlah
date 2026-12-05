import { fetchNtuModsExams, normalizeDateToIso, type NtuModsExamRecord } from './tools.js';
import type {
  BriefDetails,
  ClarifyingAnswer,
  CodeCheckResult,
  ExamPlanBlock,
  ExamPlanExam,
  ExamPrepPlanJson,
  RubricItem,
  VerifierScore,
} from './types.js';

export type KnownCodeCheckFn =
  | 'exam_dates_match_ntumods'
  | 'no_study_after_exam'
  | 'hours_within_budget'
  | 'all_modules_covered'
  | 'quotes_exist';

export const DETERMINISTIC_PLAN_CHECK_FNS = new Set<string>([
  'exam_dates_match_ntumods',
  'no_study_after_exam',
  'hours_within_budget',
  'all_modules_covered',
]);

export interface CheckOutcome {
  pass: boolean;
  detail: string;
}

export interface ExamTaskConstraints {
  modules: string[];
  hoursPerDay: number | null;
  minHoursPerModule: number;
}

function normalizeForQuoteMatch(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface QuoteCheckOutcome {
  pass: boolean;
  mode: 'exact' | 'normalized' | 'missing';
  detail: string;
}

/**
 * Deterministic check verifying that a verifier's cited evidence quote actually
 * appears verbatim (or with whitespace/smart-quote normalization) in the worker output.
 */
export function quotes_exist(output: string, evidence: string): QuoteCheckOutcome {
  const trimmedQuote = evidence.trim();
  if (!trimmedQuote) {
    return {
      pass: false,
      mode: 'missing',
      detail: 'Evidence quote is empty',
    };
  }

  if (output.includes(trimmedQuote)) {
    return {
      pass: true,
      mode: 'exact',
      detail: 'Exact verbatim substring match found in output',
    };
  }

  const normOutput = normalizeForQuoteMatch(output);
  const normQuote = normalizeForQuoteMatch(trimmedQuote);
  if (normQuote.length > 0 && normOutput.includes(normQuote)) {
    return {
      pass: true,
      mode: 'normalized',
      detail: 'Verbatim match found in output (whitespace/punctuation normalized)',
    };
  }

  return {
    pass: false,
    mode: 'missing',
    detail: 'Cited evidence quote was not found in the worker output',
  };
}

/**
 * Runs quotes_exist on every verifier score. Per BLUEPRINT §11, a missing quote
 * forces that criterion to fail regardless of the verifier's initial judgment.
 */
export function applyQuotesExistChecks(
  output: string,
  scores: VerifierScore[],
): {
  scores: VerifierScore[];
  codeChecks: CodeCheckResult[];
  allQuotesValid: boolean;
} {
  const codeChecks: CodeCheckResult[] = [];
  let allQuotesValid = true;

  const checkedScores = scores.map((score) => {
    const verifierPass = score.pass;
    const outcome = quotes_exist(output, score.evidence);

    codeChecks.push({
      id: score.id,
      fn: 'quotes_exist',
      pass: outcome.pass,
      detail: outcome.detail,
    });

    if (!outcome.pass) {
      allQuotesValid = false;
      const missingNote =
        'Evidence quote check (quotes_exist) failed: cited quote was not found verbatim in output.';
      const combinedFix = score.fix
        ? `${score.fix} (${missingNote})`
        : `Ensure this criterion is explicitly stated in the deliverable so it can be quoted verbatim. (${missingNote})`;

      return {
        ...score,
        pass: false,
        verifierPass,
        quoteValid: false,
        checkType: 'llm' as const,
        checkFn: null,
        fix: combinedFix,
      };
    }

    return {
      ...score,
      pass: verifierPass,
      verifierPass,
      quoteValid: true,
      checkType: 'llm' as const,
      checkFn: null,
    };
  });

  return {
    scores: checkedScores,
    codeChecks,
    allQuotesValid,
  };
}

/**
 * Parses the §11 flagship exam-prep plan JSON from raw worker output text:
 * {"plan":[{"date":"YYYY-MM-DD","module":"XX1234","hours":2,"topic":"..."}],"exams":[...]}
 * Tolerates markdown ```json fences or surrounding prose if the model added any.
 */
export function parseExamPrepPlan(outputText: string): ExamPrepPlanJson | null {
  const trimmed = outputText.trim();
  if (!trimmed) return null;

  const candidates: string[] = [trimmed];

  // Fenced JSON blocks
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }

  // Outermost {...} block
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const raw of candidates) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const normalized = normalizeParsedExamPlan(parsed);
      if (normalized) return normalized;
    } catch {
      // Try next candidate
    }
  }

  return null;
}

function normalizeParsedExamPlan(parsed: unknown): ExamPrepPlanJson | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  if (!Array.isArray(obj.plan) && !Array.isArray(obj.exams)) {
    return null;
  }

  const rawPlan = Array.isArray(obj.plan) ? obj.plan : [];
  const rawExams = Array.isArray(obj.exams) ? obj.exams : [];

  const plan: ExamPlanBlock[] = rawPlan
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
    .map((row) => {
      const date = typeof row.date === 'string' ? row.date.trim() : '';
      const modRaw =
        typeof row.module === 'string'
          ? row.module
          : typeof row.code === 'string'
            ? row.code
            : typeof row.course === 'string'
              ? row.course
              : '';
      const module = modRaw.trim().toUpperCase();
      const hours =
        typeof row.hours === 'number'
          ? row.hours
          : typeof row.hours === 'string'
            ? Number(row.hours)
            : Number.NaN;
      const topic =
        typeof row.topic === 'string'
          ? row.topic.trim()
          : typeof row.activity === 'string'
            ? row.activity.trim()
            : typeof row.focus === 'string'
              ? row.focus.trim()
              : '';
      return { date, module, hours, topic };
    })
    .filter((row) => row.date.length > 0 || row.module.length > 0 || row.topic.length > 0);

  const exams: ExamPlanExam[] = rawExams
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
    .map((row) => {
      const modRaw =
        typeof row.module === 'string'
          ? row.module
          : typeof row.code === 'string'
            ? row.code
            : typeof row.key === 'string'
              ? row.key
              : '';
      const module = modRaw.trim().toUpperCase();
      const date =
        typeof row.date === 'string'
          ? row.date.trim()
          : row.date === null
            ? 'none'
            : '';
      const name = typeof row.name === 'string' ? row.name.trim() : undefined;
      const start_time =
        typeof row.start_time === 'string'
          ? row.start_time.trim()
          : typeof row.startTime === 'string'
            ? row.startTime.trim()
            : undefined;
      const end_time =
        typeof row.end_time === 'string'
          ? row.end_time.trim()
          : typeof row.endTime === 'string'
            ? row.endTime.trim()
            : undefined;
      const semester = typeof row.semester === 'string' ? row.semester.trim() : undefined;
      return {
        module,
        date,
        ...(name ? { name } : {}),
        ...(start_time ? { start_time } : {}),
        ...(end_time ? { end_time } : {}),
        ...(semester ? { semester } : {}),
      };
    })
    .filter((row) => row.module.length > 0);

  const summary = typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined;
  const daily_hours_budget =
    typeof obj.daily_hours_budget === 'number' && Number.isFinite(obj.daily_hours_budget)
      ? obj.daily_hours_budget
      : undefined;

  return {
    plan,
    exams,
    ...(summary ? { summary } : {}),
    ...(daily_hours_budget !== undefined ? { daily_hours_budget } : {}),
  };
}

/**
 * Extracts NTU module codes (e.g., SC2001, MH1810, AB1201, CZ3005), daily study-hour budget,
 * and minimum hours per module from the brief, clarifying answers, raw request, and rubric.
 */
export function extractExamTaskConstraints(args: {
  brief: BriefDetails;
  rubric: RubricItem[];
  answers?: ClarifyingAnswer[];
  rawRequest?: string;
}): ExamTaskConstraints {
  const textCorpus = [
    ...(args.answers ?? []).map((a) => `${a.q}: ${a.answer}`),
    args.brief.objective,
    args.brief.deliverable,
    ...args.brief.constraints,
    args.rawRequest ?? '',
    ...args.rubric.map((r) => r.criterion),
  ].join('\n');

  // 1. Extract NTU module codes: 2-3 letters followed by 4 digits and optional 1 letter (e.g. SC2001, MH1810, AB1201, CS2040S)
  // Avoid false positives like AY2026 or ISO years.
  const moduleRegex = /\b([A-Za-z]{2,3}\d{4}[A-Za-z]?)\b/g;
  const ignorePrefixes = new Set(['AY', 'FY', 'YR', 'CY', 'SY', 'SEM']);
  const modulesSet = new Set<string>();
  let modMatch: RegExpExecArray | null;
  while ((modMatch = moduleRegex.exec(textCorpus)) !== null) {
    const code = modMatch[1].toUpperCase();
    const prefix = code.replace(/\d.*/, '');
    if (ignorePrefixes.has(prefix)) continue;
    modulesSet.add(code);
  }

  // 2. Extract daily study-hour budget
  let hoursPerDay: number | null = null;

  // Prefer explicit answer to a question about daily hours
  for (const ans of args.answers ?? []) {
    if (/\b(hour|hrs?|daily|per\s*day|a\s*day|budget|cap)\b/i.test(ans.q)) {
      const numMatch = ans.answer.match(/(\d+(?:\.\d+)?)/);
      if (numMatch) {
        const parsed = Number(numMatch[1]);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 24) {
          hoursPerDay = parsed;
          break;
        }
      }
    }
  }

  if (hoursPerDay === null) {
    const budgetPatterns = [
      /(?:max(?:imum)?|up\s*to|cap(?:ped)?\s*at|budget(?:\s*of)?|limit(?:\s*of)?|no\s*more\s*than|<=|≤)?\s*(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s*(?:per\s*day|\/\s*day|a\s*day|daily)/i,
      /daily\s*(?:study\s*)?(?:hour\s*)?(?:budget|cap|limit|max)\s*(?:of|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)?/i,
      /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s*(?:each|every)\s*day/i,
    ];
    for (const pattern of budgetPatterns) {
      const m = textCorpus.match(pattern);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 24) {
          hoursPerDay = parsed;
          break;
        }
      }
    }
  }

  // 3. Extract minimum hours per module (default 2h)
  let minHoursPerModule = 2;
  const minHoursMatch = textCorpus.match(
    /(?:at\s*least|minimum(?:\s*of)?|min\.?)\s*(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s*(?:per|for\s*each|for\s*every)\s*(?:module|course|subject)/i,
  );
  if (minHoursMatch) {
    const parsed = Number(minHoursMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 100) {
      minHoursPerModule = parsed;
    }
  }

  return {
    modules: Array.from(modulesSet),
    hoursPerDay,
    minHoursPerModule,
  };
}

function isNoExamMarker(value: string): boolean {
  const lower = value.trim().toLowerCase();
  return (
    lower === 'none' ||
    lower === 'no exam' ||
    lower === 'no final exam' ||
    lower === 'n/a' ||
    lower === 'na' ||
    lower === 'null' ||
    lower === 'tbd' ||
    lower.includes('no exam')
  );
}

/**
 * BLUEPRINT §9: exam_dates_match_ntumods(plan, modules)
 * Re-fetches each module's exam from NTUMods MCP (or uses a pre-fetched snapshot)
 * and compares every claimed exam date against official NTUMods records.
 */
export async function exam_dates_match_ntumods(
  plan: ExamPrepPlanJson | null,
  modules: string[],
  prefetchedExams?: Map<string, NtuModsExamRecord>,
): Promise<CheckOutcome> {
  const planModules = plan
    ? Array.from(
        new Set([
          ...plan.exams.map((e) => e.module.toUpperCase()),
          ...plan.plan.map((b) => b.module.toUpperCase()),
        ]),
      )
    : [];

  const targetModules = Array.from(
    new Set(
      (modules.length > 0 ? modules : planModules)
        .map((m) => m.trim().toUpperCase())
        .filter((m) => m.length > 0),
    ),
  );

  if (targetModules.length === 0) {
    return {
      pass: false,
      detail: 'No NTU module codes found in brief or plan to verify against NTUMods.',
    };
  }

  let officialExams: Map<string, NtuModsExamRecord>;
  try {
    officialExams = prefetchedExams ?? (await fetchNtuModsExams(targetModules));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      pass: false,
      detail: `Failed to reach NTUMods MCP server for exam verification: ${msg}`,
    };
  }

  if (!plan) {
    const refSummary = targetModules
      .map((code) => {
        const rec = officialExams.get(code);
        return rec?.found && rec.isoDate ? `${code}=${rec.isoDate}` : `${code}=no exam listed`;
      })
      .join(', ');
    return {
      pass: false,
      detail: `Output is not valid §11 plan JSON with exams[] & plan[]. Official NTUMods dates: ${refSummary}.`,
    };
  }

  if (plan.exams.length === 0) {
    return {
      pass: false,
      detail: 'Plan JSON contains an empty exams[] array; every target module must list its NTUMods exam date.',
    };
  }

  const planExamByMod = new Map<string, ExamPlanExam>();
  for (const exam of plan.exams) {
    planExamByMod.set(exam.module.toUpperCase(), exam);
  }

  const mismatches: string[] = [];
  const matched: string[] = [];

  for (const code of targetModules) {
    const official = officialExams.get(code);
    const claimed = planExamByMod.get(code);

    if (!official) {
      mismatches.push(`${code}: missing official NTUMods lookup result`);
      continue;
    }

    if (official.found && official.isoDate) {
      if (!claimed) {
        mismatches.push(`${code}: missing from exams[] (NTUMods official: ${official.isoDate})`);
        continue;
      }
      const claimedIso = normalizeDateToIso(claimed.date);
      if (!claimedIso) {
        mismatches.push(
          `${code}: unparseable exam date "${claimed.date}" (NTUMods official: ${official.isoDate})`,
        );
      } else if (claimedIso !== official.isoDate) {
        mismatches.push(
          `${code}: claimed ${claimedIso}, NTUMods official is ${official.isoDate} (${official.rawDate ?? ''})`,
        );
      } else {
        matched.push(`${code}=${official.isoDate} ✓`);
      }
    } else {
      // NTUMods has no final exam listed for this module in current semester
      if (!claimed) {
        matched.push(`${code}=no exam listed ✓`);
      } else if (isNoExamMarker(claimed.date) || !claimed.date) {
        matched.push(`${code}=no exam listed ✓`);
      } else {
        const inventedIso = normalizeDateToIso(claimed.date);
        mismatches.push(
          `${code}: claimed exam date "${inventedIso ?? claimed.date}", but NTUMods lists no exam (${official.reason ?? 'not listed'})`,
        );
      }
    }
  }

  if (mismatches.length > 0) {
    return {
      pass: false,
      detail: `Exam date mismatch(es) vs NTUMods: ${mismatches.join('; ')}.`,
    };
  }

  return {
    pass: true,
    detail: `All ${matched.length} module exam date(s) match live NTUMods MCP: ${matched.join(', ')}.`,
  };
}

/**
 * BLUEPRINT §9: no_study_after_exam(plan)
 * Verifies no study block for a module is scheduled strictly after that module's exam date.
 * Checks against both plan.exams[] and official NTUMods exam dates (if provided).
 */
export function no_study_after_exam(
  plan: ExamPrepPlanJson | null,
  officialExams?: Map<string, NtuModsExamRecord>,
): CheckOutcome {
  if (!plan || plan.plan.length === 0) {
    return {
      pass: false,
      detail: 'Output is not valid §11 plan JSON with study blocks in plan[]; cannot verify exam-date ordering.',
    };
  }

  const examDateByModule = new Map<string, string>();

  // Load plan-declared exam dates first
  for (const exam of plan.exams) {
    const iso = normalizeDateToIso(exam.date);
    if (iso) {
      examDateByModule.set(exam.module.toUpperCase(), iso);
    }
  }

  // Prefer official NTUMods exam date when available so a wrong later exam date cannot mask violations
  if (officialExams) {
    for (const [code, rec] of officialExams.entries()) {
      if (rec.found && rec.isoDate) {
        const existing = examDateByModule.get(code);
        // Use the earlier date if both exist, or official date directly
        examDateByModule.set(code, existing && existing < rec.isoDate ? existing : rec.isoDate);
      }
    }
  }

  const violations: string[] = [];
  let checkedCount = 0;

  for (const block of plan.plan) {
    const code = block.module.toUpperCase();
    const blockIso = normalizeDateToIso(block.date);
    if (!blockIso) {
      violations.push(`${code}: invalid study block date "${block.date}"`);
      continue;
    }
    checkedCount += 1;
    const examIso = examDateByModule.get(code);
    if (examIso && blockIso > examIso) {
      violations.push(`${code} scheduled on ${blockIso} (after exam ${examIso})`);
    }
  }

  if (violations.length > 0) {
    return {
      pass: false,
      detail: `${violations.length} study block(s) scheduled after exam: ${violations.slice(0, 6).join('; ')}${violations.length > 6 ? ` (+${violations.length - 6} more)` : ''}.`,
    };
  }

  return {
    pass: true,
    detail: `Checked ${checkedCount} study block(s) across ${examDateByModule.size} exam-dated module(s); 0 scheduled after exam.`,
  };
}

/**
 * BLUEPRINT §9: hours_within_budget(plan, hoursPerDay)
 * Verifies every study block has positive hours and no calendar day exceeds the user's daily cap.
 */
export function hours_within_budget(
  plan: ExamPrepPlanJson | null,
  hoursPerDay: number | null,
): CheckOutcome {
  if (!plan || plan.plan.length === 0) {
    return {
      pass: false,
      detail: 'Output is not valid §11 plan JSON with study blocks in plan[]; cannot verify daily study hours.',
    };
  }

  const budget =
    hoursPerDay !== null && Number.isFinite(hoursPerDay) && hoursPerDay > 0
      ? hoursPerDay
      : plan.daily_hours_budget && Number.isFinite(plan.daily_hours_budget) && plan.daily_hours_budget > 0
        ? plan.daily_hours_budget
        : null;

  if (budget === null) {
    return {
      pass: false,
      detail: 'Daily study-hour budget was not found in the brief/answers or plan JSON.',
    };
  }

  const totalsByDay = new Map<string, number>();
  const invalidBlocks: string[] = [];

  for (const block of plan.plan) {
    const day = normalizeDateToIso(block.date) ?? block.date.trim();
    if (!day) {
      invalidBlocks.push(`${block.module}: missing date`);
      continue;
    }
    if (!Number.isFinite(block.hours) || block.hours <= 0) {
      invalidBlocks.push(`${day} ${block.module}: invalid hours (${String(block.hours)})`);
      continue;
    }
    totalsByDay.set(day, Number(((totalsByDay.get(day) ?? 0) + block.hours).toFixed(4)));
  }

  if (invalidBlocks.length > 0) {
    return {
      pass: false,
      detail: `Invalid study block hours/dates: ${invalidBlocks.slice(0, 5).join('; ')}.`,
    };
  }

  const overloaded: string[] = [];
  let maxDayHours = 0;
  let maxDayLabel = '';

  for (const [day, total] of totalsByDay.entries()) {
    if (total > maxDayHours) {
      maxDayHours = total;
      maxDayLabel = day;
    }
    if (total > budget + 1e-6) {
      overloaded.push(`${day}: ${total}h > ${budget}h`);
    }
  }

  if (overloaded.length > 0) {
    return {
      pass: false,
      detail: `${overloaded.length} day(s) exceed the ${budget}h/day budget: ${overloaded.slice(0, 6).join('; ')}${overloaded.length > 6 ? ` (+${overloaded.length - 6} more)` : ''}.`,
    };
  }

  return {
    pass: true,
    detail: `All ${totalsByDay.size} study day(s) stay within ${budget}h/day budget (peak: ${maxDayHours}h on ${maxDayLabel}).`,
  };
}

/**
 * BLUEPRINT §9: all_modules_covered(plan, modules, minHoursPerModule = 2)
 * Verifies every requested module receives at least N hours of scheduled study time.
 */
export function all_modules_covered(
  plan: ExamPrepPlanJson | null,
  modules: string[],
  minHoursPerModule = 2,
): CheckOutcome {
  if (!plan || plan.plan.length === 0) {
    return {
      pass: false,
      detail: 'Output is not valid §11 plan JSON with study blocks in plan[]; cannot verify module coverage.',
    };
  }

  const targetModules = Array.from(
    new Set(
      (modules.length > 0 ? modules : plan.exams.map((e) => e.module))
        .map((m) => m.trim().toUpperCase())
        .filter((m) => m.length > 0),
    ),
  );

  if (targetModules.length === 0) {
    return {
      pass: false,
      detail: 'No target modules found to verify study coverage.',
    };
  }

  const hoursByModule = new Map<string, number>();
  for (const block of plan.plan) {
    const code = block.module.toUpperCase();
    const hrs = Number.isFinite(block.hours) && block.hours > 0 ? block.hours : 0;
    hoursByModule.set(code, Number(((hoursByModule.get(code) ?? 0) + hrs).toFixed(4)));
  }

  const undercovered: string[] = [];
  const breakdown: string[] = [];

  for (const code of targetModules) {
    const total = hoursByModule.get(code) ?? 0;
    breakdown.push(`${code}: ${total}h`);
    if (total + 1e-6 < minHoursPerModule) {
      undercovered.push(`${code} has ${total}h (need >= ${minHoursPerModule}h)`);
    }
  }

  if (undercovered.length > 0) {
    return {
      pass: false,
      detail: `Undercovered module(s): ${undercovered.join('; ')}. Totals: ${breakdown.join(', ')}.`,
    };
  }

  return {
    pass: true,
    detail: `All ${targetModules.length} module(s) meet >= ${minHoursPerModule}h minimum: ${breakdown.join(', ')}.`,
  };
}

export interface RunRubricCodeChecksArgs {
  outputText: string;
  rubric: RubricItem[];
  brief: BriefDetails;
  answers?: ClarifyingAnswer[];
  rawRequest?: string;
  prefetchedExams?: Map<string, NtuModsExamRecord>;
}

export interface RunRubricCodeChecksResult {
  parsedPlan: ExamPrepPlanJson | null;
  constraints: ExamTaskConstraints;
  officialExams: Map<string, NtuModsExamRecord>;
  codeChecks: CodeCheckResult[];
  codeScores: VerifierScore[];
  allPassed: boolean;
}

/**
 * Runs every deterministic code check present in the rubric (exam_dates_match_ntumods,
 * no_study_after_exam, hours_within_budget, all_modules_covered) BEFORE the LLM verifier.
 * Produces both CodeCheckResult[] and authoritative VerifierScore[] rows for code criteria.
 */
export async function runRubricCodeChecks(
  args: RunRubricCodeChecksArgs,
): Promise<RunRubricCodeChecksResult> {
  const codeRubricItems = args.rubric.filter(
    (item) =>
      item.check.type === 'code' &&
      item.check.fn !== null &&
      DETERMINISTIC_PLAN_CHECK_FNS.has(item.check.fn),
  );

  const constraints = extractExamTaskConstraints({
    brief: args.brief,
    rubric: args.rubric,
    answers: args.answers,
    rawRequest: args.rawRequest,
  });

  const parsedPlan = parseExamPrepPlan(args.outputText);

  if (codeRubricItems.length === 0) {
    return {
      parsedPlan,
      constraints,
      officialExams: args.prefetchedExams ?? new Map(),
      codeChecks: [],
      codeScores: [],
      allPassed: true,
    };
  }

  const allModulesToFetch = Array.from(
    new Set([
      ...constraints.modules,
      ...(parsedPlan ? parsedPlan.exams.map((e) => e.module.toUpperCase()) : []),
      ...(parsedPlan ? parsedPlan.plan.map((b) => b.module.toUpperCase()) : []),
    ]),
  );

  const needsNtuMods = codeRubricItems.some(
    (item) =>
      item.check.fn === 'exam_dates_match_ntumods' || item.check.fn === 'no_study_after_exam',
  );

  let officialExams = args.prefetchedExams ?? new Map<string, NtuModsExamRecord>();
  if (needsNtuMods && !args.prefetchedExams && allModulesToFetch.length > 0) {
    try {
      officialExams = await fetchNtuModsExams(allModulesToFetch);
    } catch {
      // exam_dates_match_ntumods will surface the error explicitly
      officialExams = new Map();
    }
  }

  const codeChecks: CodeCheckResult[] = [];
  const codeScores: VerifierScore[] = [];

  for (const item of codeRubricItems) {
    const fn = item.check.fn!;
    let outcome: CheckOutcome;

    switch (fn) {
      case 'exam_dates_match_ntumods':
        outcome = await exam_dates_match_ntumods(parsedPlan, constraints.modules, officialExams);
        break;
      case 'no_study_after_exam':
        outcome = no_study_after_exam(parsedPlan, officialExams);
        break;
      case 'hours_within_budget':
        outcome = hours_within_budget(parsedPlan, constraints.hoursPerDay);
        break;
      case 'all_modules_covered':
        outcome = all_modules_covered(
          parsedPlan,
          constraints.modules,
          constraints.minHoursPerModule,
        );
        break;
      default:
        outcome = {
          pass: false,
          detail: `Unknown deterministic check function "${fn}".`,
        };
    }

    codeChecks.push({
      id: item.id,
      fn,
      pass: outcome.pass,
      detail: outcome.detail,
    });

    codeScores.push({
      id: item.id,
      pass: outcome.pass,
      evidence: `[code:${fn}] ${outcome.detail}`,
      fix: outcome.pass
        ? null
        : `Deterministic check ${fn} failed: ${outcome.detail} Fix the §11 plan JSON so ${fn} passes.`,
      checkType: 'code',
      checkFn: fn,
    });
  }

  return {
    parsedPlan,
    constraints,
    officialExams,
    codeChecks,
    codeScores,
    allPassed: codeChecks.every((c) => c.pass),
  };
}
