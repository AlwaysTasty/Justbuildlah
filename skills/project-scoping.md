---
name: project-scoping
description: Turn a product or engineering idea into an executable MVP scope with milestones, explicit non-goals, architecture boundaries, risks, and measurable acceptance criteria.
use_when: The user wants to scope a side project, hackathon build, feature spec, or technical roadmap.
tools: [google_search, url_context]
---

# Skill: Project Scoping

Follow these principles whenever scoping a technical or product project:

1. **Define a sharp vertical MVP.**
   - State the target user, the single core problem being solved, and the smallest end-to-end flow that proves value.
   - Explicitly list **In Scope (MVP)** and **Out of Scope / Non-Goals** to prevent scope creep.

2. **Specify concrete architecture and stack decisions.**
   - Name the minimal components (frontend, backend, data store, external integrations) and justify each choice in one sentence.
   - Avoid unnecessary infrastructure or premature abstractions; prefer boring, shippable defaults.

3. **Break execution into ordered, verifiable milestones.**
   - Organize work into numbered milestones (e.g. M0 Skeleton -> M1 Core Flow -> M2 Polish/Deploy) with realistic time estimates that fit the user's stated timeline.
   - Give every milestone a concrete "done looks like" acceptance check that can be tested objectively.

4. **Surface top technical risks with explicit fallbacks.**
   - Identify the 3–5 likeliest failure modes (API limits, auth, data quality, time crunch) and pair each with a concrete fallback plan.

5. **Keep it concise and decision-ready.**
   - Use structured sections, tables, and checklists rather than generic filler prose. Every constraint from the brief must be visibly addressed.
