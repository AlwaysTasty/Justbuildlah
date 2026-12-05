import { useId, useState } from 'react';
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
        summary:
          typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined,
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

function plural(n: number, singular: string, pluralWord?: string): string {
  return `${n} ${n === 1 ? singular : (pluralWord ?? `${singular}s`)}`;
}

interface ExamPlanViewProps {
  outputText: string;
  compact?: boolean;
}

export function ExamPlanView({ outputText, compact = false }: ExamPlanViewProps) {
  const [viewMode, setViewMode] = useState<'schedule' | 'raw'>('schedule');
  const idPrefix = useId();
  const parsed = parseExamPrepPlanClient(outputText);

  if (!parsed) {
    return (
      <div className={compact ? 'compare-specimen-body' : 'deliverable-surface'}>
        {outputText}
      </div>
    );
  }

  const hoursByModule = new Map<string, number>();
  const dayGroups: Array<{ date: string; totalHours: number; blocks: ExamPlanBlock[] }> = [];
  const dayGroupMap = new Map<string, { date: string; totalHours: number; blocks: ExamPlanBlock[] }>();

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

    let group = dayGroupMap.get(block.date);
    if (!group) {
      group = { date: block.date, totalHours: 0, blocks: [] };
      dayGroupMap.set(block.date, group);
      dayGroups.push(group);
    }
    group.totalHours = Number((group.totalHours + hrs).toFixed(2));
    group.blocks.push(block);
  }

  const sortedExams = [...parsed.exams].sort((a, b) => a.date.localeCompare(b.date));

  const schedulePanelId = `${idPrefix}-schedule`;
  const rawPanelId = `${idPrefix}-raw`;

  const body = (
    <div className="exam-plan-view">
      <div className="exam-plan-toolbar">
        <div className="exam-plan-stats">
          <span className="exam-plan-stat-strong">{plural(sortedExams.length, 'exam')}</span>
          <span>{plural(dayGroups.length, 'day')}</span>
          <span>{totalHours}h planned</span>
          {typeof parsed.daily_hours_budget === 'number' && (
            <span>Cap {parsed.daily_hours_budget}h/day</span>
          )}
        </div>

        <div className="segmented-control" role="tablist" aria-label="Exam plan display format">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'schedule'}
            aria-controls={schedulePanelId}
            className="segmented-btn"
            onClick={() => setViewMode('schedule')}
          >
            Schedule
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'raw'}
            aria-controls={rawPanelId}
            className="segmented-btn"
            onClick={() => setViewMode('raw')}
          >
            Raw JSON
          </button>
        </div>
      </div>

      {viewMode === 'raw' ? (
        <div id={rawPanelId} role="tabpanel">
          <pre className="deliverable-surface exam-plan-raw">{outputText}</pre>
        </div>
      ) : (
        <div id={schedulePanelId} role="tabpanel" className="exam-plan-view">
          {parsed.summary && <p className="exam-plan-summary">{parsed.summary}</p>}

          {sortedExams.length > 0 && (
            <div>
              <h3 className="exam-plan-subhead">NTUMods exam dates</h3>
              <div className="exam-table-scroll">
                <table className="exam-plan-table">
                  <thead>
                    <tr>
                      <th scope="col">Module</th>
                      <th scope="col">Exam date</th>
                      <th scope="col">Time</th>
                      {!compact && <th scope="col">Title</th>}
                      <th scope="col" className="num-col">
                        Planned
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedExams.map((exam, idx) => {
                      const plannedHrs = hoursByModule.get(exam.module) ?? 0;
                      const timeRange =
                        exam.start_time && exam.end_time
                          ? `${exam.start_time} – ${exam.end_time}`
                          : (exam.start_time ?? '—');
                      return (
                        <tr key={`${exam.module}-${idx}`}>
                          <td className="mono-cell">
                            <span className="exam-module-code">{exam.module}</span>
                          </td>
                          <td className="mono-cell">{exam.date || '—'}</td>
                          <td className="mono-cell">{timeRange}</td>
                          {!compact && <td>{exam.name ?? '—'}</td>}
                          <td className="mono-cell num-col">{plannedHrs}h</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {dayGroups.length > 0 && (
            <div>
              <h3 className="exam-plan-subhead">Study schedule</h3>
              <div className="agenda-list">
                {dayGroups.map((group) => {
                  const overBudget =
                    typeof parsed.daily_hours_budget === 'number' &&
                    group.totalHours > parsed.daily_hours_budget + 1e-6;
                  return (
                    <div
                      key={group.date}
                      className={`agenda-day${compact ? ' agenda-day-compact' : ''}`}
                    >
                      <div className="agenda-date-col">
                        <span className="agenda-date">{group.date}</span>
                        <span
                          className={`agenda-day-total${overBudget ? ' exam-over-budget' : ''}`}
                        >
                          {group.totalHours}h total
                        </span>
                      </div>
                      <div className="agenda-blocks">
                        {group.blocks.map((block, idx) => (
                          <div key={`${group.date}-${block.module}-${idx}`} className="agenda-block">
                            <span className="exam-module-code">{block.module}</span>
                            <span className="agenda-block-hours">
                              {Number.isFinite(block.hours) ? `${block.hours}h` : '—'}
                            </span>
                            <span className="agenda-block-topic">{block.topic}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (compact) {
    return <div className="compare-specimen-body">{body}</div>;
  }

  return body;
}
