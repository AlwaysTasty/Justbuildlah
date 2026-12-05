import { ThinkingLevel } from '@google/genai';
import type { WorkerThinkingLevel } from './types.js';

interface ModelRate {
  inputPerMillion: number;
  outputPerMillion: number;
}

/**
 * Pricing per 1M tokens from BLUEPRINT §8:
 * - Neon:     $3.00 in / $15.00 out
 * - Hydrogen: $1.50 in / $7.50 out
 * - Carbon:   $4.00 in / $20.00 out
 */
export function getModelRate(modelId: string): ModelRate {
  const lower = modelId.toLowerCase();
  if (lower.includes('carbon')) {
    return { inputPerMillion: 4.0, outputPerMillion: 20.0 };
  }
  if (lower.includes('neon')) {
    return { inputPerMillion: 3.0, outputPerMillion: 15.0 };
  }
  return { inputPerMillion: 1.5, outputPerMillion: 7.5 };
}

export function estimateCostUsd(modelId: string, tokensIn: number, tokensOut: number): number {
  const rate = getModelRate(modelId);
  const inCost = (Math.max(0, tokensIn) / 1_000_000) * rate.inputPerMillion;
  const outCost = (Math.max(0, tokensOut) / 1_000_000) * rate.outputPerMillion;
  return Number((inCost + outCost).toFixed(6));
}

export function mapThinkingLevel(level: WorkerThinkingLevel): ThinkingLevel {
  switch (level) {
    case 'low':
      return ThinkingLevel.LOW;
    case 'medium':
      return ThinkingLevel.MEDIUM;
    case 'high':
      return ThinkingLevel.HIGH;
    case 'xhigh':
      // Gemini 4 supports XHIGH even though @google/genai's enum stops at HIGH.
      return 'XHIGH' as ThinkingLevel;
  }
}

export function normalizeThinkingLevel(raw: unknown): WorkerThinkingLevel {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'low' || lower === 'medium' || lower === 'high' || lower === 'xhigh') {
      return lower;
    }
  }
  return 'medium';
}
