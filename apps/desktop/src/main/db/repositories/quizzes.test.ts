import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness } from '../../test/harness';

let h: ReturnType<typeof createHarness>;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => h.close());

describe('quizzes repository — run-level', () => {
  it('cria quiz de corrida com runId e sem sessionId', () => {
    const run = h.repos.runs.create(1000);
    const quiz = h.repos.quizzes.createForRun(run.id, 2000);
    expect(quiz.runId).toBe(run.id);
    expect(quiz.sessionId).toBeNull();
    expect(quiz.createdAt).toBe(2000);
  });

  it('latestFinishedForRun retorna o quiz finalizado mais recente da corrida', () => {
    const run = h.repos.runs.create(1000);
    const q1 = h.repos.quizzes.createForRun(run.id, 2000);
    const q2 = h.repos.quizzes.createForRun(run.id, 3000);

    // Nenhum finalizado ainda
    expect(h.repos.quizzes.latestFinishedForRun(run.id)).toBeUndefined();

    // Finaliza os dois
    h.repos.quizzes.finish(q1.id, 80, 4000);
    h.repos.quizzes.finish(q2.id, 90, 5000);

    // Deve retornar o q2 (finishedAt mais recente)
    const latest = h.repos.quizzes.latestFinishedForRun(run.id);
    expect(latest?.id).toBe(q2.id);
  });

  it('latestFinishedForRun não confunde quizzes de outras corridas', () => {
    const run1 = h.repos.runs.create(1000);
    const run2 = h.repos.runs.create(2000);
    const q1 = h.repos.quizzes.createForRun(run1.id, 3000);
    h.repos.quizzes.finish(q1.id, 70, 4000);

    expect(h.repos.quizzes.latestFinishedForRun(run2.id)).toBeUndefined();
  });
});
