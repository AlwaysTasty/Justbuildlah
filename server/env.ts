export interface ModelConfig {
  planner: string;
  worker: string;
  verifier: string;
  grader: string;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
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
  };
}

export function getGeminiApiKey(): string {
  return requireEnv('GEMINI_API_KEY');
}
