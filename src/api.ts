import type { User } from 'firebase/auth';
import type {
  BriefDetails,
  ClarifyingAnswer,
  CompareRevealInfo,
  ExecutionPlan,
  RubricItem,
  WorkerThinkingLevel,
} from './types';

async function apiRequest<T>(user: User, path: string, body?: unknown): Promise<T> {
  const token = await user.getIdToken();
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : `Request failed with status ${res.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export interface CreateTaskResponse {
  taskId: string;
  status: string;
  clarifyCompleted: boolean;
}

export function createTask(user: User, request: string): Promise<CreateTaskResponse> {
  return apiRequest<CreateTaskResponse>(user, '/api/tasks', { request });
}

export function submitAnswers(
  user: User,
  taskId: string,
  answers: ClarifyingAnswer[],
): Promise<{ taskId: string; status: string }> {
  return apiRequest(user, `/api/tasks/${encodeURIComponent(taskId)}/answer`, { answers });
}

export function confirmBrief(
  user: User,
  taskId: string,
  brief: BriefDetails,
  rubric: RubricItem[],
): Promise<{ taskId: string; status: 'planned'; plan: ExecutionPlan }> {
  return apiRequest(user, `/api/tasks/${encodeURIComponent(taskId)}/confirm`, { brief, rubric });
}

export interface StartRunOptions {
  enabledSkills: string[];
  enabledTools: string[];
  thinking: WorkerThinkingLevel;
}

export function startTaskRun(
  user: User,
  taskId: string,
  options: StartRunOptions,
): Promise<{ taskId: string; status: 'running'; accepted: boolean }> {
  return apiRequest(user, `/api/tasks/${encodeURIComponent(taskId)}/run`, options);
}

export interface StartCompareResponse {
  taskId: string;
  compareId: string;
  status: 'running_baseline';
  accepted: boolean;
  includeTools: boolean;
  model: string;
  thinking: string;
  graderModel: string;
}

export function startTaskCompare(
  user: User,
  taskId: string,
  options: { includeTools: boolean },
): Promise<StartCompareResponse> {
  return apiRequest<StartCompareResponse>(
    user,
    `/api/tasks/${encodeURIComponent(taskId)}/compare`,
    options,
  );
}

export function revealTaskCompare(
  user: User,
  taskId: string,
): Promise<{ taskId: string; compareId: string; revealed: CompareRevealInfo }> {
  return apiRequest(user, `/api/tasks/${encodeURIComponent(taskId)}/compare/reveal`, {});
}
