import { useState } from 'react';
import type { ExamPlanBlock, ExamPlanExam, ExamPrepPlanJson } from '../types';

/**
 * Parses a §11 exam-prep plan JSON object from raw output text, tolerating
 * optional ```json fences if present. Returns null for non-JSON / prose outputs.
 */
export function parseExamPrepPlanClient(outputText: string): ExamPrepPlanJson | null {
  const trimmed = outputText.trim();
  if (!trimmed) return null;

  const candidates: string[] = [trimmed];
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const raw of candidates) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;
      if (!Array.isArray(obj.plan) || !Array.isArray(obj.exams)) continue;

      const plan: ExamPlanBlock[] = obj.plan
        .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
        .map((row) => ({
          date: typeof row.date === 'string' ? row.date.trim() : '',
          module: String(row.module ?? row.code ?? row.course ?? '').trim().toUpperCase(),
          hours: typeof row.hours === 'number' ? row.hours : Number(row.hours ?? 0),
          topic: String(row.topic ?? row.activity ?? row.focus ?? '').trim(),
        }))
        .filter((row) => row.date.length > 0 || row.module.length > 0 || row.topic.length > 0);

      const exams: ExamPlanExam[] = obj.exams
        .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
        .map((row) => ({
          module: String(row.module ?? row.code ?? row.key ?? '').trim().toUpperCase(),
          date: row.date === null ? 'none' : String(row.date ?? '').trim(),
          name: typeof row.name === 'string' ? row.name.trim() : undefined,
          start_time:
            typeof row.start_time === 'string'
              ? row.start_time.trim()
              : typeof row.startTime === 'string'
                ? row.startTime.trim()
                : undefined,
          end_time:
            typeof row.end_time === 'string'
              ? row.end_time.trim()
              : typeof row.endTime === 'string'
                ? row.endTime.trim()
                : undefined,
          semester: typeof row.semester === 'string' ? row.semester.trim() : undefined,
        }))
        .filter((row) => row.module.length > 0);

      if (plan.length === 0 && exams.length === 0) continue;

      return {
        plan,
        exams,
        summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined,
        daily_hours_budget:
          typeof obj.daily_hours_budget === 'number' && Number.isFinite(obj.daily_hours_budget)
            ? obj.daily_hours_budget
            : undefined,
      };
    } catch {
      // Try next candidate
    }
  }

  return null;
}

interface ExamPlanViewProps {
  outputText: string;
  compact?: boolean;
}

export function ExamPlanView({ outputText, compact = false }: ExamPlanViewProps) {
  const [viewMode, setViewMode] = useState<'table' | 'raw'>('table');
  const parsed = parseExamPrepPlanClient(outputText);

  if (!parsed) {
    return (
      <div className={compact ? 'compare-specimen-body' : 'deliverable-surface'}>
        {outputText}
      </div>
    );
  }

  // Compute per-module planned hours and per-day totals
  const hoursByModule = new Map<string, number>();
  const hoursByDate = new Map<string, number>();

  const sortedPlan = [...parsed.plan].sort((a, b) => {
    const dateCmp = a.date.localeCompare(b.date);
    if (dateCmp !== 0) return dateCmp;
    return a.module.localeCompare(b.module);
  });

  let totalHours = 0;
  for (const block of sortedPlan) {
    const hrs = Number.isFinite(block.hours) && block.hours > 0 ? block.hours : 0;
    totalHours = Number((totalHours + hrs).toFixed(2));
    hoursByModule.set(block.module, Number(((hoursByModule.get(block.module) ?? 0) + hrs).toFixed(2)));
    hoursByDate.set(block.date, Number(((hoursByDate.get(block.date) ?? 0) + hrs).toFixed(2)));
  }

  const sortedExams = [...parsed.exams].sort((a, b) => a.date.localeCompare(b.date));

  return (
    <div className={`exam-plan-view${compact ? ' exam-plan-view-compact' : ''}`}>
      <div className="exam-plan-toolbar">
        <div className="exam-plan-stats">
          <span className="plan-meta-pill">{sortedExams.length} exam(s)</span>
          <span className="plan-meta-pill">{sortedPlan.length} study block(s)</span>
          <span className="plan-meta-pill">{hoursByDate.size} day(s)</span>
          <span className="plan-meta-pill">{totalHours}h total</span>
          {typeof parsed.daily_hours_budget === 'number' && (
            <span className="plan-meta-pill">cap: {parsed.daily_hours_budget}h/day</span>
          )}
        </div>
        <div className="exam-plan-toggle" role="tablist" aria-label="Exam plan display format">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'table'}
            className={`btn btn-small${viewMode === 'table' ? ' btn-primary' : ''}`}
            onClick={() => setViewMode('table')}
          >
            Table view
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'raw'}
            className={`btn btn-small${viewMode === 'raw' ? ' btn-primary' : ''}`}
            onClick={() => setViewMode('raw')}
          >
            Raw JSON
          </button>
        </div>
      </div>

      {viewMode === 'raw' ? (
        <pre className={compact ? 'compare-specimen-body exam-plan-raw' : 'deliverable-surface exam-plan-raw'}>
          {outputText}
        </pre>
      ) : (
        <div className="exam-plan-tables-stack">
          {parsed.summary && <p className="exam-plan-summary">{parsed.summary}</p>}

          {sortedExams.length > 0 && (
            <div className="exam-plan-block">
              <div className="exam-plan-subhead">NTUMods exam dates</div>
              <div className="exam-table-scroll">
                <table className="exam-plan-table">
                  <thead>
                    <tr>
                      <th scope="col">Module</th>
                      <th scope="col">Exam date</th>
                      <th scope="col">Time</th>
                      <th scope="col">Title</th>
                      <th scope="col" className="num-col">Planned</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedExams.map((exam, idx) => {
                      const plannedHrs = hoursByModule.get(exam.module) ?? 0;
                      const timeRange =
                        exam.start_time && exam.end_time
                          ? `${exam.start_time} – ${exam.end_time}`
                          : exam.start_time ?? '—';
                      return (
                        <tr key={`${exam.module}-${idx}`}>
                          <td className="mono-cell">
                            <span className="rubric-id">{exam.module}</span>
                          </td>
                          <td className="mono-cell">{exam.date || '—'}</td>
                          <td className="mono-cell">{timeRange}</td>
                          <td>{exam.name ?? '—'}</td>
                          <td className="mono-cell num-col">{plannedHrs}h</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {sortedPlan.length > 0 && (
            <div className="exam-plan-block">
              <div className="exam-plan-subhead">Study schedule</div>
              <div className="exam-table-scroll exam-table-scroll-tall">
                <table className="exam-plan-table">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Module</th>
                      <th scope="col" className="num-col">Hours</th>
                      <th scope="col" className="num-col">Day total</th>
                      <th scope="col">Topic &amp; activity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedPlan.map((block, idx) => {
                      const prevDate = idx > 0 ? sortedPlan[idx - 1].date : null;
                      const isNewDay = block.date !== prevDate;
                      const dayTotal = hoursByDate.get(block.date) ?? 0;
                      const overBudget =
                        typeof parsed.daily_hours_budget === 'number' &&
                        dayTotal > parsed.daily_hours_budget + 1e-6;

                      return (
                        <tr
                          key={`${block.date}-${block.module}-${idx}`}
                          className={isNewDay && idx > 0 ? 'exam-day-divider' : undefined}
                        >
                          <td className="mono-cell">{isNewDay ? block.date : ''}</td>
                          <td className="mono-cell">
                            <span className="check-pill check-pill-code">{block.module}</span>
                          </td>
                          <td className="mono-cell num-col">
                            {Number.isFinite(block.hours) ? `${block.hours}h` : '—'}
                          </td>
                          <td className={`mono-cell num-col${overBudget ? ' exam-over-budget' : ''}`}>
                            {isNewDay ? `${dayTotal}h` : ''}
                          </td>
                          <td>{block.topic}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
