---
name: exam-prep-planning
description: Build realistic, exam-date-anchored study schedules with daily hour budgets, spaced revision, and practice-paper blocks.
use_when: The user wants to prepare for upcoming exams, finals, midterms, or structured multi-module study plans.
tools: [ntumods, code_execution]
---

# Skill: Exam Prep Planning

Follow these principles whenever creating a study or exam preparation plan:

1. **Fetch real exam dates via NTUMods MCP first.**
   - Call `get_exam` for EVERY requested NTU module code (and `get_module` / `list_exams` if helpful). Never guess, estimate, or fabricate university exam dates.
   - Convert NTUMods dates (e.g. `"5 May 2027"`) to ISO `YYYY-MM-DD` (e.g. `"2027-05-05"`). If NTUMods explicitly reports that a module has no final exam listed for the current semester, record `"date": "none"` in `exams[]`.
   - Never schedule any study block for a module on a date strictly after its exam date.
   - Front-load foundational topics early and shift toward timed past papers and active recall in the final 3–4 days before each exam.

2. **Respect daily time budgets strictly (verify in Python if code_execution is enabled).**
   - Sum scheduled `hours` for every calendar `date` and verify that no day exceeds the user's daily study-hour cap.
   - Keep individual blocks focused (1–2.5 hours each) with realistic pacing.

3. **Guarantee balanced module coverage.**
   - Allocate explicit total hours per module proportional to difficulty, syllabus breadth, and exam proximity.
   - Ensure every requested module meets at least the minimum required study hours (default >= 2 hours each).

4. **Make every study block concrete and actionable.**
   - Avoid vague labels like `"Review Chapter 1–5"`. Specify the exact activity (e.g., `"Active recall drill on dynamic programming recurrences + 2 timed past-year questions"`).
   - Include review/catch-up buffer slots so the schedule is realistic.

5. **Match the §11 JSON output structure cleanly.**
   - When `output_format` is `json:exam_plan` (or any `json:*`), return ONLY a valid JSON object matching:
     `{"exams":[{"module":"SC2001","date":"2027-04-27","name":"ALGORITHM DESIGN & ANALYSIS","start_time":"9.00 am","end_time":"11.00 am","semester":"2026;2"}],"plan":[{"date":"2027-04-15","module":"SC2001","hours":2,"topic":"..."}],"daily_hours_budget":4,"summary":"..."}`
   - Do not wrap the JSON in extra prose or markdown fences when JSON output is requested.
