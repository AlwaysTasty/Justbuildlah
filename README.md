# Brief

M0 skeleton: Node 22 + TypeScript + Express + React + Vite + Firebase Auth + `@google/genai`, targeting Cloud Run.

## Local Setup

1. Copy `.env.example` to `.env` and fill in `GEMINI_API_KEY` and model IDs.
2. Fill in your Firebase project's public web config in `src/firebaseConfig.ts`.
3. Install dependencies and build:
   ```bash
   npm install
   npm run build
   npm start
   ```
