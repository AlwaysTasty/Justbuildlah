export type WorkerRuntime = 'direct' | 'managed';

export interface ModelConfig {
  planner: string;
  worker: string;
  verifier: string;
  grader: string;
  workerRuntime: WorkerRuntime;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function getWorkerRuntime(): WorkerRuntime {
  const raw = (process.env.WORKER_RUNTIME ?? 'direct').trim().toLowerCase();
  if (raw === 'direct' || raw === 'managed') {
    return raw;
  }
  throw new Error(`Invalid WORKER_RUNTIME "${raw}". Expected "direct" or "managed".`);
}

/**
 * Reads all model IDs exclusively from environment variables.
 * Never falls back to hardcoded model names.
 */
export function loadModelConfig(): ModelConfig {
  return {
    planner: requireEnv('PLANNER_MODEL'),
    worker: requireEnv('WORKER_MODEL'),
    verifier: requireEnv('VERIFIER_MODEL'),
    grader: requireEnv('GRADER_MODEL'),
    workerRuntime: getWorkerRuntime(),
  };
}

export function getGeminiApiKey(): string {
  return requireEnv('GEMINI_API_KEY');
}

export function getFirebaseProjectId(): string {
  return requireEnv('FIREBASE_PROJECT_ID');
}
