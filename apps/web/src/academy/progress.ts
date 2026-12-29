/**
 * Academy progress, stored per account in localStorage (`jc.academy:<userId>`)
 * and synced to the server (see sync.ts), so a shared device never shows
 * another member's progress and a second device picks up where you left off.
 * The payload is versioned; `migrate` accepts anything (older versions,
 * garbage) and returns a valid current-version object. Progress is cosmetic:
 * it never touches the wallet, ledger or game statistics.
 * What the lessons do to it is in steps.ts: this file is in the first download (the lobby asks whether the tutorial is done).
 */
import { useSyncExternalStore } from 'react';

export const LESSON_IDS = ['cards', 'hands', 'holdem', 'actions', 'practice'] as const;
export type LessonId = (typeof LESSON_IDS)[number];
export const SCENARIO_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export type ScenarioId = (typeof SCENARIO_IDS)[number];

/** Concepts questions are tagged with; mistakes per topic drive the review quiz. */
export const TOPICS = ['suits', 'ranks', 'hand-names', 'hand-order', 'kicker', 'split', 'positions', 'actions', 'pots'] as const;
export type Topic = (typeof TOPICS)[number];

export interface LessonProgress {
  startedAt: number;
  completedAt: number | null;
  /** Furthest step reached (0-based). */
  step: number;
}

export interface ScenarioStats {
  /** Times the scenario was started. */
  tries: number;
  /** Off-script or wrong answers made while playing it. */
  misses: number;
}

export interface Progress {
  v: 2;
  /** Last local change (ms); the newer side wins scalar fields when merging devices. */
  updatedAt: number;
  /** Set by "start over"; anything recorded before it is discarded on merge. */
  resetAt: number;
  lessons: Partial<Record<LessonId, LessonProgress>>;
  last: { lesson: LessonId; step: number } | null;
  quiz: { correct: number; wrong: number };
  practice: Partial<Record<ScenarioId, number>>;
  scenarioStats: Partial<Record<ScenarioId, ScenarioStats>>;
  /** Unresolved mistakes per topic (correct review answers pay them back). */
  mistakes: Partial<Record<Topic, number>>;
  review: { sessions: number; best: number };
  /** Real-table hands seen since the coaching tips started (first-hands guide). */
  coach: { hands: number; off: boolean };
  /** The first-visit "new to hold'em?" chooser was answered or dismissed. */
  onboarded: boolean;
}

export const CURRENT_VERSION = 2;
export const emptyProgress = (): Progress => ({
  v: 2,
  updatedAt: 0,
  resetAt: 0,
  lessons: {},
  last: null,
  quiz: { correct: 0, wrong: 0 },
  practice: {},
  scenarioStats: {},
  mistakes: {},
  review: { sessions: 0, best: 0 },
  coach: { hands: 0, off: false },
  onboarded: false,
});

const nat = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
const obj = (x: unknown) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});
const isLesson = (x: unknown): x is LessonId => (LESSON_IDS as readonly unknown[]).includes(x);
const isScenario = (x: unknown): x is ScenarioId => (SCENARIO_IDS as readonly unknown[]).includes(x);
const isTopic = (x: unknown): x is Topic => (TOPICS as readonly unknown[]).includes(x);

/**
 * Step-wise upgrades: `UPGRADES[n]` turns a version-n payload into n+1. When the
 * shape changes, bump CURRENT_VERSION and add the step here; old saves are then
 * upgraded in order and sanitised, never thrown away.
 */
const UPGRADES: Record<number, (r: Record<string, unknown>) => Record<string, unknown>> = {
  // v1 → v2: sync timestamps, mistakes/review, scenario stats, first-hands coach. Existing data is kept.
  1: (r) => ({ ...r, v: 2, updatedAt: 0, resetAt: 0, scenarioStats: {}, mistakes: {}, review: { sessions: 0, best: 0 }, coach: { hands: 0, off: false } }),
};

export function migrate(raw: unknown): Progress {
  const out = emptyProgress();
  if (!raw || typeof raw !== 'object') return out;
  let r = raw as Record<string, unknown>;
  while (typeof r.v === 'number' && r.v < CURRENT_VERSION && UPGRADES[r.v]) r = UPGRADES[r.v]!(r);
  if (r.v !== CURRENT_VERSION) return out; // unknown or newer → start fresh rather than crash
  out.updatedAt = nat(r.updatedAt);
  out.resetAt = nat(r.resetAt);
  for (const [id, v] of Object.entries(obj(r.lessons))) {
    if (!isLesson(id) || !v || typeof v !== 'object') continue;
    const p = v as Record<string, unknown>;
    out.lessons[id] = { startedAt: nat(p.startedAt), completedAt: p.completedAt === null || p.completedAt === undefined ? null : nat(p.completedAt), step: nat(p.step) };
  }
  const last = r.last as Record<string, unknown> | null;
  if (last && isLesson(last.lesson)) out.last = { lesson: last.lesson, step: nat(last.step) };
  const quiz = obj(r.quiz);
  out.quiz = { correct: nat(quiz.correct), wrong: nat(quiz.wrong) };
  for (const [id, at] of Object.entries(obj(r.practice))) if (isScenario(id)) out.practice[id] = nat(at);
  for (const [id, v] of Object.entries(obj(r.scenarioStats))) if (isScenario(id)) out.scenarioStats[id] = { tries: nat(obj(v).tries), misses: nat(obj(v).misses) };
  for (const [k, n] of Object.entries(obj(r.mistakes))) if (isTopic(k) && nat(n) > 0) out.mistakes[k] = nat(n);
  const review = obj(r.review);
  out.review = { sessions: nat(review.sessions), best: nat(review.best) };
  const coach = obj(r.coach);
  out.coach = { hands: nat(coach.hands), off: coach.off === true };
  out.onboarded = r.onboarded === true;
  return out;
}

// ------------------------------------------------------------------ what is done (the lobby asks this)

export function isDone(p: Progress, id: LessonId): boolean {
  const c = p.lessons[id]?.completedAt;
  return c !== null && c !== undefined;
}

export const tutorialComplete = (p: Progress) => LESSON_IDS.every((id) => isDone(p, id));

// ------------------------------------------------------------------ store

export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export const storageKey = (userId: string) => `jc.academy:${userId}`;

export function load(kv: KV, userId: string): Progress {
  try {
    return migrate(JSON.parse(kv.getItem(storageKey(userId)) ?? 'null'));
  } catch {
    return emptyProgress();
  }
}

export function save(kv: KV, userId: string, p: Progress) {
  try {
    kv.setItem(storageKey(userId), JSON.stringify(p));
  } catch {
    /* storage full / blocked: progress stays in memory */
  }
}

const memory = new Map<string, Progress>();
const listeners = new Set<() => void>();
const changeHooks = new Set<(userId: string, p: Progress) => void>();
const kv = (): KV | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function getProgress(userId: string): Progress {
  let p = memory.get(userId);
  if (!p) {
    const s = kv();
    p = s ? load(s, userId) : emptyProgress();
    memory.set(userId, p);
  }
  return p;
}

function put(userId: string, next: Progress, notify: boolean) {
  memory.set(userId, next);
  const s = kv();
  if (s) save(s, userId, next);
  for (const l of listeners) l();
  if (notify) for (const h of changeHooks) h(userId, next);
}

/** Local change: stamps updatedAt and schedules a server push. */
export function updateProgress(userId: string, fn: (p: Progress) => Progress) {
  const cur = getProgress(userId);
  put(userId, { ...fn(cur), updatedAt: Math.max(Date.now(), cur.updatedAt + 1) }, true);
}

/** Replaces the stored copy without stamping (used by the sync after a merge). */
export function replaceProgress(userId: string, p: Progress) {
  put(userId, p, false);
}

export function onProgressChange(hook: (userId: string, p: Progress) => void) {
  changeHooks.add(hook);
  return () => changeHooks.delete(hook);
}

export function resetProgress(userId: string) {
  const now = Date.now();
  updateProgress(userId, (p) => ({ ...emptyProgress(), onboarded: p.onboarded, coach: p.coach, resetAt: now }));
}

const GUEST = 'guest';
export function useProgress(userId: string | null | undefined): Progress {
  const id = userId ?? GUEST;
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => getProgress(id),
  );
}
