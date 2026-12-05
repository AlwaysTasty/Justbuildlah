# Brief: blueprint v2

*Working name. JustBuildLah! with Gemini 4, Prompt Builders track, solo (Kiryn), Sat 5 Dec 2026.*

v2 adds the corrections from Gemini's review (5 Dec, 8:02). The main ones were spot-checked against the docs: the model IDs and thinking levels, the paid-tier rule, the NTUMods MCP URL, and the Managed Agents call shape. Anything still unchecked is marked **[CHECK AT Mx]**, meaning check it when you reach that milestone.

## What changed from v1

1. The planner, verifier and grader now default to **Neon**. Carbon becomes an optional "Deep Verify" toggle.
2. The highest thinking level is **`xhigh`**, not `extra_high`. **Carbon has no `xhigh`.**
3. **Neon and Carbon need the paid API tier.** This is the biggest new risk: you must confirm at 10:35 that the $50 credits put you on it (see §8).
4. The worker can run as a **Managed Agent** (`antigravity-preview-09-2026`). Direct Hydrogen is the fallback.
5. The **flagship demo** is now "help me prep for finals". It uses real NTU exam dates from the NTUMods MCP server, checked in code. NTUMods already has AY2026 Sem 2 exams: 401 of them, from Apr–May 2027.
6. The rubric now has **code checks** alongside AI-judged ones, so the scorecard doesn't rest only on the AI's opinion.
7. The UI is a **step-by-step pipeline, not a chat log**. `/run` returns 202, and progress streams through Firestore.
8. Several fixes: the Firestore rules, the Secret Manager permission, the Node server timeout, no service-account key file, `maxOutputTokens` at 65,536 or more, and thought signatures.
9. Voice input (M6) is only attempted after the video is recorded.

---

## 1. One-liner

**Brief turns a lazy prompt into a confirmed brief, runs it with the right model, skills and tools, checks the result against the brief's rubric, and shows you the better prompt so you learn to write it yourself.**

## 2. The problem

Most students pay for AI and type "do this" or "help me solve". They get generic output, waste follow-up turns, and end up with long chats that degrade. Experts plan, clarify, pick tools and verify, but nobody types all of that every time.

## 3. What it is (and isn't)

- **It is** a pipeline with four roles: planner, worker, verifier and blind grader. It also has a visible brief, a rubric checklist that can be tested, a registry of skills, tools and checks, fresh-context worker runs, and an honest comparison against the raw prompt.
- **It isn't** a chatbot. There are no chat bubbles. Every screen is a stage card, a trace or a scorecard.
- **Demo tasks:** the flagship is **"help me prep for finals"** (NTUMods + code). The backup is "scope my side project". **Don't use resume vetting**, since job screeners are on the avoid list. Avoid homework examples.
- **Integrity guardrail:** if the planner detects a graded assessment, it switches to *coach mode*. It gives guidance and feedback on the student's own draft, and no final submission.

## 4. How it maps to the judging criteria

| Criterion | What Brief shows |
|---|---|
| Use of Gemini & Google services | Neon plans and verifies. Hydrogen, or a Managed Agent, does the work. Tools: Search grounding, code execution, URL context, and the NTUMods MCP server. Hosting and storage: Cloud Run, Firestore, Cloud Storage, Firebase Auth. Optional: Live API voice. |
| Technical merit | The rubric is a contract checked in code: exam dates must match NTUMods, no study blocks after an exam, hours stay within budget. AI-judged criteria need evidence quotes, which are checked against the output. A separate grader scores blind and in random order. Context packs keep long tasks from degrading. Thought signatures are handled correctly. |
| Execution | One task runs end to end on the live Cloud Run URL. |
| Wow factor | Side by side: the raw prompt **makes up exam dates**, while Brief uses the real ones and passes every code check. Then reveal the prompt Brief wrote. |

## 5. Rules compliance checklist

- [ ] Built from scratch today. Gemini only inside the product.
- [ ] Deployed on Cloud Run, and the URL opens in a private browser (`--allow-unauthenticated`).
- [ ] Public GitHub repo with an MIT or Apache-2.0 licence. Confirm it counts as an approved licence.
- [ ] No secrets in the repo: `.env` is in `.gitignore`, the key lives in Secret Manager, and **no service-account JSON** (Cloud Run's built-in credentials are used instead).
- [ ] Demo inputs are your own or labelled samples. NTUMods data is public.
- [ ] Nothing runs until the user confirms the brief. That covers the review-before-change rule.
- [ ] Video is 3 minutes or less, and the first 10 seconds say who it's for and what they get.

## 6. User flow (step-by-step pipeline UI)

1. **Intake.** Type a request (voice is a stretch goal). Files can be attached.
2. **Clarify.** The planner asks at most 3 questions, each with a "why". For example: "Which modules are you taking?" and "How many hours a day can you study?"
3. **Brief.** An editable card with the objective, deliverable, audience, constraints and **rubric**. Each criterion is either `code` (checked by a function from the checks registry) or `llm` (checked by the verifier with an evidence quote). Press **Confirm**, and nothing runs before that.
4. **Plan.** Shows the chosen skills, tools and checks, plus the worker runtime (Managed Agent or direct), model and thinking level, and estimated cost. Each comes with a reason and a toggle.
5. **Run.** A fresh worker gets only the **context pack**. A live trace shows tool calls (NTUMods queries, code execution), thought summaries and checklist ticks.
6. **Verify.** Code checks run first, then the verifier scores the `llm` criteria. Any failures go back to a new worker run with targeted fixes, at most twice.
7. **Deliver.** Shows the output, downloadable files, the scorecard, and **"Your prompt vs. Brief's prompt"** with annotations.
8. **Compare.** A baseline runs the user's raw prompt on the **same model, thinking level and runtime, with the same tools available**, but no brief, skills or verify loop. Code checks and the blind grader score A and B in random order, then a **Reveal** button shows which was which, with tokens, $ and time shown honestly.
   - This compares "raw vague prompt vs. the Brief workflow". Brief will cost more, so show that openly.
   - Making the same tools available to the baseline is my call, because it makes the comparison fairer. A toggle can switch the baseline's tools off.

## 7. Architecture

```
Browser (React + Vite + Firebase JS SDK)
  ├─ anonymous sign-in → reads users/{uid}/... live (onSnapshot)
  ├─ calls /api/* with the Firebase ID token
  └─ (stretch) Live API voice via ephemeral token
        │
Cloud Run service "brief" (Node 22 + TypeScript + Express; also serves the built frontend)
  ├─ @google/genai → Gemini API (GEMINI_API_KEY from Secret Manager)
  ├─ orchestrator: planner → worker → checks → verifier → (revise ≤2) → grader
  ├─ registries: /skills/*.md, tools.ts, checks.ts
  ├─ worker runtimes: "direct" (generateContent on Hydrogen) | "managed" (Interactions API, Managed Agent)
  ├─ firebase-admin (initializeApp() with built-in credentials) → Firestore + Storage
  └─ /api/*/run returns 202; the work keeps going in the background and writes progress to Firestore
```

**Deploy** (from Antigravity's terminal):
```
gcloud run deploy brief --source . --region asia-southeast1 \
  --allow-unauthenticated --min-instances 1 --timeout 3600 \
  --no-cpu-throttling \
  --set-secrets GEMINI_API_KEY=gemini-key:latest
```

- **Give the Cloud Run service account** `roles/secretmanager.secretAccessor` on `gemini-key`.
- **Why `--no-cpu-throttling`:** it keeps CPU on after the 202 is returned, so the background run isn't starved. **[CHECK AT M2]**
- **Raise the Node server timeout** above 300 s (`server.setTimeout(0)` or `server.requestTimeout = 0`), as a safety net.
- **Don't use AI Studio Build for this.** It can't do anonymous auth, custom Cloud Run flags or custom MCP wiring cleanly. Use Antigravity plus `gcloud`.

## 8. Models and roles

| Role | Model ID | Thinking | Notes |
|---|---|---|---|
| Planner (clarify, brief, plan, context packs) | `gemini-4-neon` | `high` | JSON output |
| Verifier | `gemini-4-neon`, **new session** | `high` | Optional "Deep Verify": `gemini-4-carbon` at `high` (max; **no `xhigh`**) |
| Blind grader | `gemini-4-neon`, new session | `high` | Never sees which output is which |
| Worker (direct) | `gemini-4-hydrogen` | Planner picks: `low` / `medium` / `high` / `xhigh` | Handbook recommends Flash-tier |
| Worker (managed) | agent `antigravity-preview-09-2026` | n/a | Comes with code execution, files and browsing. MCP support: **[CHECK AT M5]** |
| Voice (stretch) | `gemini-4-live` | n/a | Ephemeral tokens. Reportedly fails with `AQ.*`-format keys, so test with your key first |

- **The paid-tier risk.** Neon and Carbon **need the paid API tier**; Hydrogen works on the free tier. At 10:35, claim the credits, link billing to the project that owns your API key, and send one test call to `gemini-4-neon`. If it fails, run **every role on `gemini-4-hydrogen`**, with planner, verifier and grader at `xhigh`. Keep the model IDs in env vars so switching is a config change.
- **Thinking settings.** Use `thinkingConfig: { thinkingLevel, includeThoughts: true }`. Set `maxOutputTokens: 65536`. JSON calls may produce no thought summary at all, so handle an empty summary without breaking.
- **Thought signatures.** With function calling, you must send back the full model response, including the `thoughtSignature` on the first `functionCall` part, or you get a 400 error. The simplest way is to use the SDK's chat object or its automatic function calling, which keeps signatures for you. If you build the request history by hand, copy the model's whole turn back unchanged.
- **Cost.** Per Gemini, one full run plus a revision plus the comparison costs about $0.30–0.50, so $50 covers 80+ runs. Pricing per 1M tokens (input / output): Neon $3/$15, Hydrogen $1.50/$7.50, Carbon $4/$20.

## 9. Skills, tools and checks registries

**Skills** are `skills/<name>.md` files with frontmatter: `name`, `description`, `use_when`, `tools`. The planner sees only names and descriptions and picks up to 3. The full text goes into the worker's system instruction, or into the Managed Agent's instructions.

Write these on the day:
- `exam-prep-planning`
- `project-scoping`
- `structured-writing`
- `research-with-citations`
- `code-scaffold`
- `rubric-self-check`

**Tools** are listed in `tools.ts`:
- **Built-in:** `google_search`, `url_context`, `code_execution`. Mixing these with function tools in one request is a preview feature, and so-called "validated mode" is the default. If it causes trouble, **don't put every tool in one request**: split the work into separate tool calls, or use the managed runtime.
- **MCP: NTUMods at `https://ntumods.com/mcp`.** It uses streamable HTTP and needs no key. It provides modules, class indexes and exams.
  - Direct runtime: use `@modelcontextprotocol/sdk` `Client` with `StreamableHTTPClientTransport`, then `mcpToTool(client)` from `@google/genai`. This is experimental and covers tools only.
  - Managed runtime: use its native remote MCP support. **[CHECK AT M5]**
- Every tool call is logged to `runs/{id}.toolCalls` so it shows up in the trace.

**Checks** live in `checks.ts`. These are pure functions that score the output, which the worker must return as JSON for the flagship task:
- `exam_dates_match_ntumods(plan, modules)`: re-fetches each exam from NTUMods and compares the dates.
- `no_study_after_exam(plan)`: no study block for a module after its exam.
- `hours_within_budget(plan, hoursPerDay)`: no day exceeds the user's study hours.
- `all_modules_covered(plan, modules)`: every module gets at least N hours.
- `quotes_exist(output, evidence[])`: a generic check for the `llm` criteria.

## 10. Context management (the fix for context rot)

- The full history stays in Firestore. **No worker ever sees the raw history.**
- The planner builds a context pack for each run. It contains the brief, the rubric, the chosen skills, file references, and a summary of earlier runs and verifier feedback of 300 tokens or fewer.
- The trace shows the saving, for example "Run 2 started fresh: 3.1k-token pack vs. 46k of history". The numbers come from `usageMetadata`.
- If the user changes the objective, the planner asks whether to start a new task or update the brief.

## 11. Prompts and output schemas (starting drafts)

**Planner: intake → brief.** System instruction:
> You are Brief's planner. Turn a vague request into a precise brief. Ask at most 3 clarifying questions, only ones whose answers change the deliverable. Never do the task yourself. Prefer criteria that code can check. Return JSON matching the schema.

```json
{"questions":[{"q":"string","why":"string"}],
 "brief":{"objective":"string","deliverable":"string","audience":"string","constraints":["string"],
          "rubric":[{"id":"r1","criterion":"string (testable)","weight":1,
                     "check":{"type":"code|llm","fn":"exam_dates_match_ntumods|...|null"}}]},
 "assessment_detected": false}
```

**Planner: plan.**
```json
{"skills":[{"name":"string","reason":"string"}],
 "tools":[{"name":"google_search|url_context|code_execution|ntumods","reason":"string"}],
 "worker":{"runtime":"managed|direct","model":"gemini-4-hydrogen","thinking":"low|medium|high|xhigh","reason":"string"},
 "worker_prompt":"string",
 "output_format":"markdown|json:<schema name>",
 "est_tokens":0}
```

**Worker.**
- System instruction: the chosen skills.
- Input: `worker_prompt` + context pack + attachments.
- The flagship task also returns `{"plan":[{"date":"YYYY-MM-DD","module":"XX1234","hours":2,"topic":"..."}],"exams":[...]}` so the code checks can run on it.

**Verifier** (new session; it sees only the brief, the rubric, the output and the code-check results):
```json
{"scores":[{"id":"r1","pass":true,"evidence":"exact quote","fix":"string|null"}],"overall":"pass|revise"}
```
The server runs `quotes_exist` on every piece of evidence. A missing quote makes that criterion fail.

**Blind grader.** It gets the rubric and outputs "A" and "B" in random order, and returns the same scorecard for each. It's told to ignore length. Code checks are run on both outputs separately.

## 12. Data (Firebase)

```
users/{uid}/tasks/{taskId}
  title, status (intake|clarify|confirmed|planned|running|verifying|done|failed), brief{}, rubric[], plan{}, createdAt
  messages/{id}   role (user|planner|worker|verifier|grader), text, model, thinking, tokensIn, tokensOut, createdAt
  thoughts/{id}   runId, stage, summary
  checklist/{id}  label, status (todo|doing|done|failed), evidence
  runs/{id}       variant (layer|baseline), attempt, runtime, prompt, contextPackTokens, model, thinking,
                  outputRef, tokens, costUsd, latencyMs, codeChecks[], scores[], toolCalls[]
  files/{id}      name, mime, size, storagePath, runId
Storage: users/{uid}/tasks/{taskId}/files/{fileName}
```

**Firestore rules:**
```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid}/{document=**} {
      allow read: if request.auth != null && request.auth.uid == uid;
      allow write: if false;
    }
  }
}
```
Storage rules follow the same pattern. Records are capped at 1 MiB, so large outputs go to Storage and are referenced with `outputRef`.

## 13. API

| Method | Path | Returns |
|---|---|---|
| POST | `/api/tasks` | `{taskId}` plus the clarifying questions |
| POST | `/api/tasks/:id/answer` | the updated brief |
| POST | `/api/tasks/:id/confirm` | the plan |
| POST | `/api/tasks/:id/run` | **202**; progress arrives through Firestore |
| POST | `/api/tasks/:id/compare` | **202**; baseline + grading through Firestore |
| GET | `/api/live-token` | ephemeral token (stretch) |

Every route checks the Firebase ID token with `admin.auth().verifyIdToken`.

## 14. Screen layout (no chat bubbles)

```
[1 Intake]─[2 Clarify]─[3 Brief]─[4 Plan]─[5 Run]─[6 Verify]─[7 Deliver]─[Compare]
┌ Stage panel ─────────────────────────────┬ Trace ───────────────────────────┐
│ Brief card: objective · deliverable       │ ▸ ntumods.list_exams("SC1003")   │
│ Rubric:  ☑ r1 dates match NTUMods  (code) │ ▸ code_execution: build schedule │
│          ☐ r2 no study after exam  (code) │ ▸ thought: "weighting by exam…"  │
│          ☐ r3 realistic daily load (llm)  │ Context pack: 3.1k tokens        │
│ [Edit] [Confirm]                           │ Cost so far: $0.07               │
└───────────────────────────────────────────┴──────────────────────────────────┘
Compare: [ Output A | Output B ] → code checks + blind scores → [Reveal]
```

## 15. Build order

- **M0** Skeleton: React + Express on Cloud Run, anonymous auth, one call to `gemini-4-hydrogen`. **Deploy right away.** Also test a `gemini-4-neon` call for paid tier.
- **M1** Intake → clarify → brief card → confirm, with planner JSON.
- **M2** Plan → **direct** Hydrogen worker → `llm` verifier + `quotes_exist` → revise loop. `/run` returns 202 and progress goes through Firestore.
- **M3** The step-by-step pipeline UI, live trace, thought summaries, context-pack display.
- **M4** Compare mode: baseline, blind grader, reveal, cost.
- **M5** Tools and checks:
  - Connect the NTUMods MCP server (via `mcpToTool`), code execution, and the `checks.ts` flagship checks.
  - Then try the **managed** worker runtime behind a flag. It's eligible for the $500 Managed Agents prize.
- **Record the video once M5 works.**
- **M6** (stretch) Voice with `gemini-4-live`.
- **M7** (stretch) Files to Storage, the prompt-diff panel, Deep Verify with Carbon.
- **The demo needs M0–M5.** If M5 slips, demo on "scope my side project" using only `llm` checks.

## 16. Demo script (3 minutes)

- **0:00–0:10** "Brief is for students who pay for AI but get generic answers. Type a lazy prompt; get a result that passes checks you agreed to." Show the green scorecard on screen.
- **0:10–0:35** Type "help me study for finals". Brief asks 2 questions: modules, and hours per day. Show the brief and rubric with 3 code checks. Confirm.
- **0:35–1:20** Plan: the `exam-prep-planning` skill, the NTUMods tool, code execution, Hydrogen at `medium`. The trace shows real NTUMods exam lookups. One check fails, the plan is revised, and then it passes.
- **1:20–2:20** Compare, blind A vs. B. A invents exam dates and fails 3 code checks. B passes all of them. Reveal which is which, and show the cost of each honestly.
- **2:20–2:50** "Your prompt vs. Brief's prompt": what made the difference.
- **2:50–3:00** "Gemini 4, Managed Agents, Cloud Run, Firebase. Brief: say less, get more."

## 17. Risks and fallbacks

| Risk | Fallback |
|---|---|
| Neon/Carbon not on the paid tier | Use Hydrogen at `xhigh` for every role (model IDs in env vars) |
| Mixing tools fails (preview) | Separate requests per tool type, or the managed runtime |
| `mcpToTool` breaks | Call NTUMods tools by hand through the MCP client and pass the results in as context |
| Managed Agent slow or erroring | `WORKER_RUNTIME=direct` |
| The baseline luckily gets dates right | Code checks still catch missing modules and overloaded days. Practise with 3 module sets and pick one |
| Grader favours longer answers | Tell it to ignore length, use random order, and lean on code checks |
| Background run starved after the 202 | `--no-cpu-throttling`. Otherwise keep the request open and stream progress |
| Voice issues | Skip it. It's a stretch goal |

## 18. Questions for the organisers in the morning

- Do the $50 credits make Gemini API keys **paid tier**, so Neon and Carbon are available?
- Is using Claude *outside* the product, for planning and review, OK?
- Is MIT or Apache-2.0 an approved licence? Does the URL need to stay live after 4 pm?
