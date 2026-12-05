# Brief

**Brief turns a lazy prompt into a confirmed brief, runs it with the right model, skills, and tools, checks the result against the brief's rubric, and shows you the better prompt so you learn to write it yourself.**

Built for **JustBuildLah! with Gemini 4** (Prompt Builders track). Brief is a step-by-step pipeline UI—not a chat log—with deterministic code checks, evidence-quoted LLM verification, fresh-context worker runs, and a blind side-by-side comparison against the raw prompt.

## Links

- **Live App (Cloud Run):** `<!-- TODO: Add live Cloud Run URL -->`
- **Demo Video (≤ 3 min):** `<!-- TODO: Add demo video URL -->`

---

## Pipeline Stages

1. **Intake** — Enter a raw, underspecified request (e.g. *"help me prep for finals"* or *"scope my side project"*).
2. **Clarify** — The planner asks at most 3 targeted questions, each with a *why*. If a graded assessment is detected, Brief switches to *coach mode*.
3. **Brief** — An editable contract showing the objective, deliverable, audience, constraints, and a testable **rubric** (`code` checks + `llm` criteria). Nothing executes until you click **Confirm**.
4. **Plan** — Selects relevant skills (`skills/*.md`), tools (`ntumods`, `code_execution`, `google_search`, `url_context`), checks, worker runtime, model, and thinking level—each with a rationale.
5. **Run** — A fresh worker receives only a compact **context pack** (never raw chat history) and streams live tool calls, thought summaries, and checklist progress via Firestore.
6. **Verify** — Deterministic code checks run first (e.g. verifying NTU exam dates against NTUMods, no study blocks after an exam, daily hour budget, and module coverage). A fresh-session verifier then scores `llm` criteria with verbatim quotes verified by `quotes_exist`. Failures trigger up to 2 targeted revisions.
7. **Deliver** — Displays the final deliverable, verification scorecard, and **"Your prompt vs. Brief's prompt"** diff.
8. **Compare** — Runs a baseline with your raw prompt on the same model, thinking level, and tools, runs code checks and a blind A/B grader in random order, then lets you **Reveal** which output was which alongside honest token, latency, and USD cost metrics.

---

## Architecture

```text
Browser (React 19 + Vite 6 + Firebase JS SDK)
  ├─ Anonymous sign-in → live Firestore reads on users/{uid}/** (onSnapshot)
  └─ Calls /api/* with Firebase ID token
        │
Cloud Run service "brief" (Node 22 + TypeScript + Express; serves API + built SPA)
  ├─ @google/genai → Gemini 4 API (GEMINI_API_KEY via Secret Manager)
  ├─ Orchestrator: planner → worker → code checks → verifier → (revise ≤2) → blind grader
  ├─ Registries: skills/*.md, tools (Google Search, URL Context, Code Execution, NTUMods MCP), checks
  ├─ NTUMods MCP (https://ntumods.com/mcp, streamable HTTP, no API key) via @modelcontextprotocol/sdk
  ├─ firebase-admin (Cloud Run built-in credentials, no service-account JSON) → Firestore
  └─ POST /api/tasks/:id/run & /compare return 202; background work streams progress to Firestore
```

### Models & Roles

All model IDs are configured via environment variables:

| Role | Default Model | Thinking | Purpose |
|---|---|---|---|
| Planner | `gemini-4-neon` | `high` | Clarifying questions, brief, plan, context packs (JSON) |
| Worker (direct) | `gemini-4-hydrogen` | `low`–`xhigh` | Fresh-context execution with skills + tools |
| Verifier | `gemini-4-neon` (new session) | `high` | Evidence-quoted `llm` rubric scoring |
| Blind Grader | `gemini-4-neon` (new session) | `high` | Randomized blind A/B scoring against raw-prompt baseline |

### Skills Library (`skills/`)

- `exam-prep-planning` — Exam-date-anchored study schedules using live NTUMods MCP + Python budget checks
- `project-scoping` — Vertical MVP scoping, architecture boundaries, milestones, and risk fallbacks
- `structured-writing` — Audience-tailored memos, proposals, and reports with clear hierarchy
- `research-with-citations` — Grounded web/URL synthesis with inline citations and confidence boundaries
- `code-scaffold` — Minimal, runnable code scaffolds with typed boundaries and verification steps
- `rubric-self-check` — Pre-delivery audit ensuring every constraint and rubric item is explicitly verifiable

---

## Local Development Setup

### Prerequisites

- **Node.js `>=22.0.0`**
- A **Gemini API key**
- A **Firebase project** with Anonymous Authentication and Cloud Firestore enabled (and Application Default Credentials via `gcloud auth application-default login` for `firebase-admin` locally)

### 1. Configure Environment Variables

Create a `.env` file in the repository root (`.env` is gitignored):

```env
GEMINI_API_KEY=your_gemini_api_key
FIREBASE_PROJECT_ID=your_firebase_project_id

PLANNER_MODEL=gemini-4-neon
WORKER_MODEL=gemini-4-hydrogen
VERIFIER_MODEL=gemini-4-neon
GRADER_MODEL=gemini-4-neon

# Optional
WORKER_RUNTIME=direct
DECISIONS_ENABLED=true
```

Ensure `src/firebaseConfig.ts` contains your Firebase project's public web config, and deploy `firestore.rules` so clients can only read their own `users/{uid}/**` documents (all writes happen server-side via `firebase-admin`).

### 2. Install & Run Locally

```bash
npm install
```

Run client and server in watch mode (two terminals):

```bash
npm run dev:server
npm run dev:client
```

Or typecheck, build, and run the production server locally:

```bash
npm run typecheck
npm run build
npm start
```

---

## Cloud Run Deployment

### Prerequisites

1. Authenticate `gcloud` and select your GCP project (`brief-a0a78` by default in `deploy.ps1`).
2. Store your Gemini API key in Secret Manager as `gemini-key` (`latest`) and grant the Cloud Run runtime service account `roles/secretmanager.secretAccessor`.
3. Populate `.env` with `PLANNER_MODEL`, `WORKER_MODEL`, `VERIFIER_MODEL`, and `GRADER_MODEL` (plus optional `DECISIONS_ENABLED`).

### Deploy with PowerShell (`deploy.ps1`)

```powershell
./deploy.ps1
```

`deploy.ps1` reads the model IDs from `.env` and runs:

```bash
gcloud run deploy brief \
  --source . \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --min-instances 1 \
  --timeout 3600 \
  --no-cpu-throttling \
  --set-secrets GEMINI_API_KEY=gemini-key:latest \
  --set-env-vars "PLANNER_MODEL=...,WORKER_MODEL=...,VERIFIER_MODEL=...,GRADER_MODEL=...,WORKER_RUNTIME=direct,DECISIONS_ENABLED=true,FIREBASE_PROJECT_ID=brief-a0a78"
```

`--no-cpu-throttling` keeps CPU allocated after `/run` and `/compare` return `202 Accepted` so background runs complete reliably and stream updates to Firestore.

---

## License

MIT — see [LICENSE](LICENSE).
