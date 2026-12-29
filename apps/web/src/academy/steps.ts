/** What the Academy does with its progress (progress.ts): the merge of two copies, and what each lesson, answer and review changes. */
import { emptyProgress, isDone, LESSON_IDS, SCENARIO_IDS, type LessonId, type Progress, type ScenarioId, type Topic } from './progress';

// ------------------------------------------------------------------ merge (two devices / local + server)

const minSet = (a: number | null | undefined, b: number | null | undefined) => (a == null ? (b ?? null) : b == null ? a : Math.min(a, b));

/**
 * Combines two copies of the same account's progress. Achievements are unioned
 * (completion keeps the earliest time, steps and counters the larger value);
 * the newer copy decides "last position", settings and open mistakes. A reset
 * on one side discards everything the other side recorded before it.
 */
export function merge(a: Progress, b: Progress): Progress {
  const resetAt = Math.max(a.resetAt, b.resetAt);
  const alive = (p: Progress) => p.updatedAt >= resetAt;
  if (!alive(a)) return b.updatedAt >= resetAt ? { ...b, resetAt } : { ...emptyProgress(), resetAt, updatedAt: resetAt, onboarded: a.onboarded || b.onboarded };
  if (!alive(b)) return { ...a, resetAt };
  const newer = a.updatedAt >= b.updatedAt ? a : b;
  const out: Progress = { ...newer, resetAt, updatedAt: Math.max(a.updatedAt, b.updatedAt), lessons: {}, practice: {}, scenarioStats: {} };
  for (const id of LESSON_IDS) {
    const x = a.lessons[id];
    const y = b.lessons[id];
    if (!x && !y) continue;
    out.lessons[id] = {
      startedAt: minSet(x?.startedAt || null, y?.startedAt || null) ?? 0,
      completedAt: minSet(x?.completedAt, y?.completedAt),
      step: Math.max(x?.step ?? 0, y?.step ?? 0),
    };
  }
  for (const id of SCENARIO_IDS) {
    const at = minSet(a.practice[id], b.practice[id]);
    if (at !== null) out.practice[id] = at;
    const sa = a.scenarioStats[id];
    const sb = b.scenarioStats[id];
    if (sa || sb) out.scenarioStats[id] = { tries: Math.max(sa?.tries ?? 0, sb?.tries ?? 0), misses: Math.max(sa?.misses ?? 0, sb?.misses ?? 0) };
  }
  out.quiz = { correct: Math.max(a.quiz.correct, b.quiz.correct), wrong: Math.max(a.quiz.wrong, b.quiz.wrong) };
  out.review = { sessions: Math.max(a.review.sessions, b.review.sessions), best: Math.max(a.review.best, b.review.best) };
  out.coach = { hands: Math.max(a.coach.hands, b.coach.hands), off: newer.coach.off };
  out.onboarded = a.onboarded || b.onboarded;
  return out;
}

export function sameProgress(a: Progress, b: Progress): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ------------------------------------------------------------------ pure updates

export function startLesson(p: Progress, id: LessonId, step: number, now: number): Progress {
  const cur = p.lessons[id];
  return {
    ...p,
    onboarded: true,
    lessons: { ...p.lessons, [id]: { startedAt: cur?.startedAt || now, completedAt: cur?.completedAt ?? null, step: Math.max(cur?.step ?? 0, step) } },
    last: { lesson: id, step },
  };
}

export function completeLesson(p: Progress, id: LessonId, now: number): Progress {
  const cur = p.lessons[id];
  return { ...p, onboarded: true, lessons: { ...p.lessons, [id]: { startedAt: cur?.startedAt || now, completedAt: cur?.completedAt ?? now, step: cur?.step ?? 0 } } };
}

/** Counts an answer; a wrong one adds an open mistake on its topic, a right one pays one back. */
export function recordAnswer(p: Progress, correct: boolean, topic?: Topic): Progress {
  const mistakes = { ...p.mistakes };
  if (topic) {
    const n = (mistakes[topic] ?? 0) + (correct ? -1 : 1);
    if (n > 0) mistakes[topic] = n;
    else delete mistakes[topic];
  }
  return { ...p, mistakes, quiz: { correct: p.quiz.correct + (correct ? 1 : 0), wrong: p.quiz.wrong + (correct ? 0 : 1) } };
}

export function startScenario(p: Progress, id: ScenarioId): Progress {
  const s = p.scenarioStats[id] ?? { tries: 0, misses: 0 };
  return { ...p, onboarded: true, scenarioStats: { ...p.scenarioStats, [id]: { ...s, tries: s.tries + 1 } } };
}

export function missScenario(p: Progress, id: ScenarioId, topic: Topic): Progress {
  const s = p.scenarioStats[id] ?? { tries: 0, misses: 0 };
  return recordAnswer({ ...p, scenarioStats: { ...p.scenarioStats, [id]: { ...s, misses: s.misses + 1 } } }, false, topic);
}

export function completeScenario(p: Progress, id: ScenarioId, now: number): Progress {
  const next: Progress = { ...p, onboarded: true, practice: { ...p.practice, [id]: p.practice[id] ?? now } };
  return SCENARIO_IDS.every((s) => next.practice[s]) ? completeLesson(next, 'practice', now) : next;
}

export function finishReview(p: Progress, score: number): Progress {
  return { ...p, review: { sessions: p.review.sessions + 1, best: Math.max(p.review.best, score) } };
}

export function lessonsDone(p: Progress): number {
  return LESSON_IDS.filter((id) => isDone(p, id)).length;
}

/** 0–100: lessons count fully, practice counts per scenario. */
export function percent(p: Progress): number {
  const theory = LESSON_IDS.filter((id) => id !== 'practice' && isDone(p, id)).length;
  const practice = SCENARIO_IDS.filter((s) => p.practice[s]).length / SCENARIO_IDS.length;
  return Math.round(((theory + practice) / LESSON_IDS.length) * 100);
}

/** Where "continue" should go: the last lesson if unfinished, else the first unfinished one. */
export function nextLesson(p: Progress): LessonId | null {
  if (p.last && !isDone(p, p.last.lesson)) return p.last.lesson;
  return LESSON_IDS.find((id) => !isDone(p, id)) ?? null;
}

/** Topics with open mistakes, most-missed first. */
export function weakTopics(p: Progress): { topic: Topic; count: number }[] {
  return (Object.entries(p.mistakes) as [Topic, number][]).filter(([, n]) => n > 0).map(([topic, count]) => ({ topic, count })).sort((x, y) => y.count - x.count);
}
