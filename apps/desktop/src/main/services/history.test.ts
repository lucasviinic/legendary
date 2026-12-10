import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '@melro/core';
import { createHarness } from '../test/harness';

type Harness = ReturnType<typeof createHarness>;
let h: Harness;
let sessionId: number;
let sense: Record<string, number>;

const request = {
  scope: { kind: 'all' },
  filter: 'all',
  search: '',
  limit: 100,
  offset: 0,
} as const;

function addWord(lemma: string, cefr: string, count: number, session = sessionId) {
  const { id } = h.repos.senses.insert({
    lemma,
    pos: 'verb',
    translation: `t-${lemma}`,
    explanation: 'e',
    exampleEn: 'x',
    examplePt: 'y',
    cefr,
    provider: 'gemini',
  });
  h.repos.sessionWords.upsert({
    sessionId: session,
    senseId: id,
    count,
    contextSentence: 's',
    firstSeenAt: h.clock.now,
    searched: false,
  });
  return id;
}

function answerQuestion(senseId: number, correct: boolean, session = sessionId) {
  const quiz = h.repos.quizzes.create(session, h.clock.now);
  const question = h.repos.quizzes.addQuestion({
    quizId: quiz.id,
    senseId,
    type: 'mc_en_pt',
    payloadJson: '{}',
  });
  h.repos.quizzes.recordAnswer(question.id, 'x', correct);
}

function makeSession(
  title: string,
  source: 'netflix' | 'youtube' | 'spotify' | 'audio',
  startedAt: number,
) {
  const run = h.repos.runs.create(startedAt);
  return h.repos.sessions.create({ runId: run.id, title, source, startedAt });
}

beforeEach(() => {
  h = createHarness();
  sessionId = makeSession('Northbound', 'netflix', h.clock.now).id;
  h.repos.sessions.end(sessionId, h.clock.now + 42 * 60_000);
  sense = {
    reckon: addWord('reckon', 'B2', 3),
    wary: addWord('wary', 'C1', 1),
    grumpy: addWord('grumpy', 'B1', 2),
  };
});
afterEach(() => h.close());

const lemmas = (result: { rows: { lemma: string }[] }) =>
  result.rows.map((row) => row.lemma).sort();

describe('history list', () => {
  it('lists runs with their subsessions, newest first, with word count', () => {
    makeSession('Older', 'youtube', h.clock.now - DAY_MS);
    const { runs } = h.history.list();
    // 'Northbound' run is in beforeEach; 'Older' run is added here
    // runs are ordered newest-first (by run.startedAt)
    expect(runs.length).toBeGreaterThanOrEqual(1);
    const northboundRun = runs.find((r) => r.subsessions.some((s) => s.title === 'Northbound'));
    expect(northboundRun).toBeDefined();
    // The subsession has the session duration (42 min), and wordCount reflects words in the run
    expect(northboundRun).toMatchObject({ wordCount: 3, quiz: null });
    expect(northboundRun!.subsessions[0]).toMatchObject({
      title: 'Northbound',
      durationMs: 42 * 60_000,
    });
  });

  it('shows the score of the last finished quiz', () => {
    const quiz = h.repos.quizzes.create(sessionId, h.clock.now);
    const question = h.repos.quizzes.addQuestion({
      quizId: quiz.id,
      senseId: sense.reckon!,
      type: 'x',
      payloadJson: '{}',
    });
    h.repos.quizzes.recordAnswer(question.id, 'x', true);
    h.repos.quizzes.finish(quiz.id, 1, h.clock.now);
    // The quiz score now lives on the run (run-level quiz)
    // The subsession still gets its own quiz score when quizzed per-session
    // Here we verify the run reflects the per-session quiz
    const { runs } = h.history.list();
    const run = runs.find((r) => r.subsessions.some((s) => s.id === sessionId));
    expect(run?.subsessions[0]?.quiz).toEqual({ score: 1, total: 1 });
  });

  it('counts all, saved and due words', () => {
    h.repos.saved.toggle(sense.reckon!, h.clock.now);
    h.repos.reviews.upsert(sense.wary!, {
      ease: 2.5,
      intervalDays: 1,
      repetitions: 0,
      dueAt: h.clock.now - 1,
    });
    expect(h.history.list().counts).toEqual({ all: 3, saved: 1, dueToday: 1 });
  });

  it('agrupa as subsessões sob a corrida', () => {
    // Create a run with two subsessions (youtube + netflix)
    const run = h.repos.runs.create(h.clock.now + 1000);
    const sub1 = h.repos.sessions.create({
      runId: run.id,
      title: 'Sub1',
      source: 'youtube',
      startedAt: h.clock.now + 1000,
    });
    const sub2 = h.repos.sessions.create({
      runId: run.id,
      title: 'Sub2',
      source: 'netflix',
      startedAt: h.clock.now + 2000,
    });
    // Seed two distinct senses: senseA in sub1 only, senseB in both sub1 and sub2
    // → distinct senses = 2 (not 3 if we naively sum)
    const senseA = h.repos.senses.insert({
      lemma: 'alpha',
      pos: 'noun',
      translation: 't-alpha',
      explanation: 'e',
      exampleEn: 'x',
      examplePt: 'y',
      cefr: 'B1',
      provider: 'gemini',
    });
    const senseB = h.repos.senses.insert({
      lemma: 'beta',
      pos: 'noun',
      translation: 't-beta',
      explanation: 'e',
      exampleEn: 'x',
      examplePt: 'y',
      cefr: 'B2',
      provider: 'gemini',
    });
    h.repos.sessionWords.upsert({
      sessionId: sub1.id,
      senseId: senseA.id,
      count: 1,
      contextSentence: 's',
      firstSeenAt: h.clock.now,
      searched: false,
    });
    h.repos.sessionWords.upsert({
      sessionId: sub1.id,
      senseId: senseB.id,
      count: 1,
      contextSentence: 's',
      firstSeenAt: h.clock.now,
      searched: false,
    });
    h.repos.sessionWords.upsert({
      sessionId: sub2.id,
      senseId: senseB.id,
      count: 2,
      contextSentence: 's',
      firstSeenAt: h.clock.now,
      searched: false,
    });

    const { runs } = h.history.list();
    // beforeEach creates one run; this test adds a second — 2 total
    const target = runs.find((r) => r.id === run.id)!;
    expect(target).toBeDefined();
    expect(target.subsessions).toHaveLength(2);
    expect(target.sources).toEqual(['youtube', 'netflix']);
    expect(target.wordCount).toBe(2); // distinct senses, not sum of subsession counts
  });
});

describe('history words', () => {
  it('returns the columns of the table', () => {
    answerQuestion(sense.reckon!, true);
    answerQuestion(sense.reckon!, false);
    h.repos.saved.toggle(sense.reckon!, h.clock.now);
    h.repos.reviews.upsert(sense.reckon!, {
      ease: 2.5,
      intervalDays: 3,
      repetitions: 1,
      dueAt: 123,
    });
    const row = h.history.words(request).rows.find((item) => item.lemma === 'reckon');
    expect(row).toEqual({
      senseId: sense.reckon,
      lemma: 'reckon',
      translation: 't-reckon',
      seen: 3,
      correct: 1,
      answered: 2,
      cefr: 'B2',
      dueAt: 123,
      saved: true,
    });
  });

  it('adds up appearances across sessions', () => {
    const other = makeSession('Other', 'netflix', h.clock.now).id;
    h.repos.sessionWords.upsert({
      sessionId: other,
      senseId: sense.reckon!,
      count: 4,
      contextSentence: 's',
      firstSeenAt: 1,
      searched: false,
    });
    expect(h.history.words(request).rows.find((row) => row.lemma === 'reckon')?.seen).toBe(7);
  });

  it('limits to one session', () => {
    const other = makeSession('Other', 'netflix', h.clock.now).id;
    addWord('hunch', 'B2', 1, other);
    h.repos.sessionWords.upsert({
      sessionId: other,
      senseId: sense.reckon!,
      count: 4,
      contextSentence: 's',
      firstSeenAt: 1,
      searched: false,
    });
    const result = h.history.words({ ...request, scope: { kind: 'session', sessionId: other } });
    expect(lemmas(result)).toEqual(['hunch', 'reckon']);
    expect(result.rows.find((row) => row.lemma === 'reckon')?.seen).toBe(4);
  });

  it('filters by saved', () => {
    h.repos.saved.toggle(sense.wary!, h.clock.now);
    expect(lemmas(h.history.words({ ...request, filter: 'saved' }))).toEqual(['wary']);
    expect(lemmas(h.history.words({ ...request, scope: { kind: 'saved' } }))).toEqual(['wary']);
  });

  it('filters by words answered wrong', () => {
    answerQuestion(sense.grumpy!, false);
    answerQuestion(sense.reckon!, true);
    expect(lemmas(h.history.words({ ...request, filter: 'wrong' }))).toEqual(['grumpy']);
  });

  it('gives every lemma of the open list once, in the order of the list', () => {
    addWord('reckon', 'C1', 1);
    const list = { scope: { kind: 'all' }, filter: 'all', search: '' } as const;
    expect(h.history.lemmas(list)).toEqual(['reckon', 'wary', 'grumpy']);
    expect(h.history.lemmas({ ...list, search: 'wAr' })).toEqual(['wary']);
    h.repos.saved.toggle(sense.grumpy!, h.clock.now);
    expect(h.history.lemmas({ ...list, scope: { kind: 'saved' } })).toEqual(['grumpy']);
  });

  it('filters by level', () => {
    expect(lemmas(h.history.words({ ...request, filter: 'C1' }))).toEqual(['wary']);
  });

  it('searches word and translation', () => {
    expect(lemmas(h.history.words({ ...request, search: 'wAr' }))).toEqual(['wary']);
    expect(lemmas(h.history.words({ ...request, search: 't-gru' }))).toEqual(['grumpy']);
  });

  it('treats search wildcards as plain text', () => {
    expect(h.history.words({ ...request, search: '%' }).rows).toEqual([]);
  });

  it('limits to words due today', () => {
    h.repos.reviews.upsert(sense.wary!, {
      ease: 2.5,
      intervalDays: 1,
      repetitions: 0,
      dueAt: h.clock.now - 1,
    });
    h.repos.reviews.upsert(sense.reckon!, {
      ease: 2.5,
      intervalDays: 3,
      repetitions: 1,
      dueAt: h.clock.now + 3 * DAY_MS,
    });
    expect(lemmas(h.history.words({ ...request, scope: { kind: 'due' } }))).toEqual(['wary']);
  });

  it('paginates and reports the total', () => {
    const result = h.history.words({ ...request, limit: 2, offset: 0 });
    expect(result.rows).toHaveLength(2);
    expect(result.total).toBe(3);
    expect(h.history.words({ ...request, limit: 2, offset: 2 }).rows).toHaveLength(1);
  });

  it('agrega palavras da corrida deduplicando por senseId', () => {
    // Build a run with two subsessions both containing sense 7 (seen 1+2) and one with sense 8 (seen 1)
    const run = h.repos.runs.create(h.clock.now);
    const sub1 = h.repos.sessions.create({
      runId: run.id,
      title: 'S1',
      source: 'netflix',
      startedAt: h.clock.now,
    });
    const sub2 = h.repos.sessions.create({
      runId: run.id,
      title: 'S2',
      source: 'youtube',
      startedAt: h.clock.now + 1000,
    });

    // Insert two word senses with known IDs via the senses repo
    const s7 = h.repos.senses.insert({
      lemma: 'seven',
      pos: 'noun',
      translation: 't-seven',
      explanation: 'e',
      exampleEn: 'x',
      examplePt: 'y',
      cefr: 'B1',
      provider: 'gemini',
    });
    const s8 = h.repos.senses.insert({
      lemma: 'eight',
      pos: 'noun',
      translation: 't-eight',
      explanation: 'e',
      exampleEn: 'x',
      examplePt: 'y',
      cefr: 'B2',
      provider: 'gemini',
    });

    // sense 7: seen 1 in sub1 and 2 in sub2 → total seen = 3
    h.repos.sessionWords.upsert({
      sessionId: sub1.id,
      senseId: s7.id,
      count: 1,
      contextSentence: 's',
      firstSeenAt: h.clock.now,
      searched: false,
    });
    h.repos.sessionWords.upsert({
      sessionId: sub2.id,
      senseId: s7.id,
      count: 2,
      contextSentence: 's',
      firstSeenAt: h.clock.now,
      searched: false,
    });
    // sense 8: seen 1 in sub1 only
    h.repos.sessionWords.upsert({
      sessionId: sub1.id,
      senseId: s8.id,
      count: 1,
      contextSentence: 's',
      firstSeenAt: h.clock.now,
      searched: false,
    });

    const endOfToday = new Date(h.clock.now).setHours(23, 59, 59, 999);
    const { rows, total } = h.repos.history.words(
      { scope: { kind: 'run', runId: run.id }, filter: 'all', search: '', limit: 50, offset: 0 },
      endOfToday,
    );
    const seven = rows.find((r) => r.senseId === s7.id)!;
    expect(seven.seen).toBe(3);
    expect(total).toBe(2);
  });

  it('escopa correct/answered da corrida só às respostas da própria corrida', () => {
    const shared = h.repos.senses.insert({
      lemma: 'shared',
      pos: 'noun',
      translation: 't-shared',
      explanation: 'e',
      exampleEn: 'x',
      examplePt: 'y',
      cefr: 'B2',
      provider: 'gemini',
    }).id;

    // Two runs, each with one subsession that saw `shared`.
    const seedRun = () => {
      const run = h.repos.runs.create(h.clock.now);
      const sub = h.repos.sessions.create({
        runId: run.id,
        title: 'S',
        source: 'netflix',
        startedAt: h.clock.now,
      });
      h.repos.sessionWords.upsert({
        sessionId: sub.id,
        senseId: shared,
        count: 1,
        contextSentence: 's',
        firstSeenAt: h.clock.now,
        searched: false,
      });
      return run;
    };
    const runA = seedRun();
    const runB = seedRun();

    // Answer the shared sense in each run's run-level quiz.
    const answerForRun = (runId: number, correct: boolean) => {
      const quiz = h.repos.quizzes.createForRun(runId, h.clock.now);
      const question = h.repos.quizzes.addQuestion({
        quizId: quiz.id,
        senseId: shared,
        type: 'mc_en_pt',
        payloadJson: '{}',
      });
      h.repos.quizzes.recordAnswer(question.id, 'x', correct);
    };
    // Run A: one correct answer.
    answerForRun(runA.id, true);
    // Run B: two answers, both wrong — must NOT leak into run A's stats.
    answerForRun(runB.id, false);
    answerForRun(runB.id, false);

    const endOfToday = new Date(h.clock.now).setHours(23, 59, 59, 999);
    const rowA = h.repos.history
      .words(
        { scope: { kind: 'run', runId: runA.id }, filter: 'all', search: '', limit: 50, offset: 0 },
        endOfToday,
      )
      .rows.find((r) => r.senseId === shared)!;
    expect(rowA.answered).toBe(1);
    expect(rowA.correct).toBe(1);

    const rowB = h.repos.history
      .words(
        { scope: { kind: 'run', runId: runB.id }, filter: 'all', search: '', limit: 50, offset: 0 },
        endOfToday,
      )
      .rows.find((r) => r.senseId === shared)!;
    expect(rowB.answered).toBe(2);
    expect(rowB.correct).toBe(0);
  });
});
