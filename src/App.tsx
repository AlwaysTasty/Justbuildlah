import { useEffect, useState } from 'react';
import { onAuthStateChanged, signInAnonymously, type User } from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  type DocumentData,
  type Timestamp,
} from 'firebase/firestore';
import { confirmBrief, createTask, submitAnswers } from './api';
import { BriefCard } from './components/BriefCard';
import { ClarifyPanel } from './components/ClarifyPanel';
import { IntakePanel } from './components/IntakePanel';
import { StageStepper } from './components/StageStepper';
import { TraceRail } from './components/TraceRail';
import { auth, db } from './firebase';
import type {
  BriefDetails,
  ClarifyingAnswer,
  ClarifyingQuestion,
  PipelineStage,
  RubricItem,
  TaskRecord,
  TaskStatus,
  ThoughtRecord,
} from './types';

function timestampToMs(value: unknown): number {
  if (value && typeof value === 'object' && 'toMillis' in value) {
    return (value as Timestamp).toMillis();
  }
  return 0;
}

function mapTaskDoc(id: string, data: DocumentData): TaskRecord {
  const rawBrief = (data.brief ?? {}) as Record<string, unknown>;
  const brief: BriefDetails = {
    objective: typeof rawBrief.objective === 'string' ? rawBrief.objective : '',
    deliverable: typeof rawBrief.deliverable === 'string' ? rawBrief.deliverable : '',
    audience: typeof rawBrief.audience === 'string' ? rawBrief.audience : '',
    constraints: Array.isArray(rawBrief.constraints)
      ? rawBrief.constraints.filter((c): c is string => typeof c === 'string')
      : [],
  };

  const rubric: RubricItem[] = Array.isArray(data.rubric)
    ? data.rubric.map((item: Record<string, unknown>, idx: number) => {
        const checkObj = (item.check ?? {}) as Record<string, unknown>;
        return {
          id: typeof item.id === 'string' ? item.id : `r${idx + 1}`,
          criterion: typeof item.criterion === 'string' ? item.criterion : '',
          weight: typeof item.weight === 'number' ? item.weight : 1,
          check: {
            type: checkObj.type === 'code' ? 'code' : 'llm',
            fn: typeof checkObj.fn === 'string' ? checkObj.fn : null,
          },
        };
      })
    : [];

  const questions: ClarifyingQuestion[] = Array.isArray(data.questions)
    ? data.questions.map((item: Record<string, unknown>) => ({
        q: typeof item.q === 'string' ? item.q : '',
        why: typeof item.why === 'string' ? item.why : '',
      }))
    : [];

  const answers: ClarifyingAnswer[] = Array.isArray(data.answers)
    ? data.answers.map((item: Record<string, unknown>) => ({
        q: typeof item.q === 'string' ? item.q : '',
        answer: typeof item.answer === 'string' ? item.answer : '',
      }))
    : [];

  const rawUsage = (data.usage ?? {}) as Record<string, unknown>;

  return {
    id,
    title: typeof data.title === 'string' ? data.title : 'Untitled brief',
    request: typeof data.request === 'string' ? data.request : '',
    status: (typeof data.status === 'string' ? data.status : 'intake') as TaskStatus,
    clarifyCompleted: Boolean(data.clarifyCompleted),
    questions,
    answers,
    brief,
    rubric,
    assessmentDetected: Boolean(data.assessmentDetected),
    plan: data.plan ?? null,
    usage: {
      tokensIn: typeof rawUsage.tokensIn === 'number' ? rawUsage.tokensIn : 0,
      tokensOut: typeof rawUsage.tokensOut === 'number' ? rawUsage.tokensOut : 0,
    },
    createdAtMs: timestampToMs(data.createdAt),
  };
}

function defaultStageForTask(task: TaskRecord): PipelineStage {
  if (task.status === 'confirmed') return 'brief';
  if (!task.clarifyCompleted && task.questions.length > 0) return 'clarify';
  return 'brief';
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeTask, setActiveTask] = useState<TaskRecord | null>(null);
  const [thoughts, setThoughts] = useState<ThoughtRecord[]>([]);
  const [viewStage, setViewStage] = useState<PipelineStage>('intake');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Anonymous Firebase sign-in
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      if (nextUser) {
        setUser(nextUser);
        setAuthError(null);
      } else {
        signInAnonymously(auth).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : 'Anonymous sign-in failed';
          setAuthError(message);
        });
      }
    });
    return unsubscribe;
  }, []);

  // Subscribe to the user's task list with onSnapshot (read-only)
  useEffect(() => {
    if (!user) return;
    const tasksQuery = query(
      collection(db, 'users', user.uid, 'tasks'),
      orderBy('createdAt', 'desc'),
    );
    const unsubscribe = onSnapshot(
      tasksQuery,
      (snapshot) => {
        const nextTasks = snapshot.docs.map((d) => mapTaskDoc(d.id, d.data()));
        setTasks(nextTasks);
      },
      (err) => {
        setError(`Firestore listener error: ${err.message}`);
      },
    );
    return unsubscribe;
  }, [user]);

  // Subscribe to the active task document and its thoughts subcollection with onSnapshot
  useEffect(() => {
    if (!user || !activeTaskId) {
      setActiveTask(null);
      setThoughts([]);
      return;
    }

    const taskRef = doc(db, 'users', user.uid, 'tasks', activeTaskId);
    const unsubTask = onSnapshot(
      taskRef,
      (snap) => {
        if (!snap.exists()) {
          setActiveTask(null);
          return;
        }
        setActiveTask(mapTaskDoc(snap.id, snap.data()));
      },
      (err) => {
        setError(`Failed to sync brief: ${err.message}`);
      },
    );

    const thoughtsQuery = query(
      collection(db, 'users', user.uid, 'tasks', activeTaskId, 'thoughts'),
      orderBy('createdAt', 'asc'),
    );
    const unsubThoughts = onSnapshot(
      thoughtsQuery,
      (snap) => {
        setThoughts(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              runId: typeof data.runId === 'string' ? data.runId : '',
              stage: typeof data.stage === 'string' ? data.stage : 'planner',
              summary: typeof data.summary === 'string' ? data.summary : '',
              createdAtMs: timestampToMs(data.createdAt),
            };
          }),
        );
      },
      () => {
        // Non-blocking: thoughts are optional
      },
    );

    return () => {
      unsubTask();
      unsubThoughts();
    };
  }, [user, activeTaskId]);

  function handleStartNew() {
    setActiveTaskId(null);
    setActiveTask(null);
    setThoughts([]);
    setViewStage('intake');
    setError(null);
  }

  function handleSelectTask(taskId: string) {
    const found = tasks.find((t) => t.id === taskId) ?? null;
    setActiveTaskId(taskId);
    setError(null);
    if (found) {
      setActiveTask(found);
      setViewStage(defaultStageForTask(found));
    }
  }

  async function handleIntakeSubmit(request: string) {
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const res = await createTask(user, request);
      setActiveTaskId(res.taskId);
      setViewStage(res.clarifyCompleted ? 'brief' : 'clarify');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to draft brief');
    } finally {
      setBusy(false);
    }
  }

  async function handleAnswersSubmit(answers: ClarifyingAnswer[]) {
    if (!user || !activeTaskId) return;
    setBusy(true);
    setError(null);
    try {
      await submitAnswers(user, activeTaskId, answers);
      setViewStage('brief');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update brief');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmBrief(brief: BriefDetails, rubric: RubricItem[]) {
    if (!user || !activeTaskId) return;
    setBusy(true);
    setError(null);
    try {
      await confirmBrief(user, activeTaskId, brief, rubric);
      setViewStage('brief');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to confirm brief');
    } finally {
      setBusy(false);
    }
  }

  const effectiveStage: PipelineStage = activeTask ? viewStage : 'intake';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-group">
            <h1 className="brand-name">Brief</h1>
            <span className="brand-tagline">Specify and verify before running</span>
          </div>
          <div className="topbar-actions">
            {activeTask && (
              <button type="button" className="btn btn-small" onClick={handleStartNew}>
                New brief
              </button>
            )}
            <span className="uid-chip" title="Anonymous Firebase UID">
              uid: {user ? user.uid : authError ? 'auth error' : 'signing in...'}
            </span>
          </div>
        </div>
      </header>

      <StageStepper
        activeStage={effectiveStage}
        task={activeTask}
        onSelectStage={(stage) => {
          setError(null);
          setViewStage(stage);
        }}
      />

      <main className="workspace-grid">
        <div>
          {authError && (
            <div className="banner banner-error" role="alert">
              Firebase sign-in failed: {authError}. Check src/firebaseConfig.ts and ensure Anonymous
              Authentication is enabled.
            </div>
          )}

          {error && (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          )}

          {effectiveStage === 'intake' && (
            <IntakePanel
              key={activeTask ? activeTask.id : 'new-intake'}
              initialRequest={activeTask?.request ?? ''}
              readOnly={Boolean(activeTask)}
              submitting={busy}
              onSubmit={handleIntakeSubmit}
              onStartNew={handleStartNew}
            />
          )}

          {effectiveStage === 'clarify' && activeTask && (
            <ClarifyPanel
              task={activeTask}
              submitting={busy}
              onSubmitAnswers={handleAnswersSubmit}
              onSkipToBrief={() => setViewStage('brief')}
            />
          )}

          {effectiveStage === 'brief' && activeTask && (
            <BriefCard
              task={activeTask}
              submitting={busy}
              onConfirm={handleConfirmBrief}
              onStartNew={handleStartNew}
            />
          )}

          {activeTaskId && !activeTask && (
            <section className="stage-sheet" aria-live="polite">
              <div className="progress-bar">
                <div className="progress-bar-fill" />
              </div>
              <p className="empty-note">Loading brief from Firestore...</p>
            </section>
          )}
        </div>

        <TraceRail
          task={activeTask}
          thoughts={thoughts}
          tasks={tasks}
          onSelectTask={handleSelectTask}
        />
      </main>
    </div>
  );
}
