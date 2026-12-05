---
name: rubric-self-check
description: Audit a draft deliverable against every rubric criterion and constraint before finalizing, ensuring explicit verifiable wording and zero unaddressed requirements.
use_when: Any task with a strict verification rubric, multiple constraints, or high-stakes acceptance criteria that an independent verifier will score with exact quotes.
tools: []
---

# Skill: Rubric Self-Check

Apply this quality gate before outputting your final deliverable:

1. **Trace every constraint and rubric item.**
   - Check each item in the brief's `constraints` and `rubric` one by one.
   - Ensure the deliverable contains clear, explicit, self-contained statements or structured data that directly satisfy every criterion—never leave compliance implicit.

2. **Make compliance quotable and auditable.**
   - An independent verifier will grade your output by extracting exact verbatim quotes as evidence.
   - Include explicit summary metrics, totals, dates, bounds, or checklists in plain text so each rubric criterion has clear, unambiguous textual evidence.

3. **Verify internal numerical and logical consistency.**
   - Double-check sums, budgets, counts, date ordering, and cross-references across sections.
   - Resolve contradictions before finishing.

4. **Honor revision feedback surgically.**
   - If the context pack includes verifier feedback from a prior attempt, fix every cited failure directly without regressing previously passing criteria.

5. **Do not emit meta-commentary about the rubric.**
   - Deliver the clean final artifact requested by the user (without filler like "I checked all rubric items"); let the content itself demonstrate full compliance.
