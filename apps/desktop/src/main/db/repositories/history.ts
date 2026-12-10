import { and, asc, count, desc, eq, inArray, lte, sql, type SQL } from 'drizzle-orm';
import type { HistoryWord, HistoryWordsRequest, PronunciationFill } from '@melro/contracts';
import {
  quizQuestions,
  quizzes,
  reviews,
  savedWords,
  sessionWords,
  sessions,
  wordSenses,
} from '@melro/db';
import type { Db } from '../client';

const LEVELS = new Set(['B1', 'B2', 'C1']);

// Narrows the quiz subqueries to the quizzes of a scope. `null` counts every quiz;
// a single session id matches `quizzes.sessionId`; a run matches both its subsessions'
// quizzes and any run-level quiz tied to it via `quizzes.runId`.
type QuizScope = { sessionId: number } | { runId: number; sessionIds: number[] } | null;

const quizScopeWhere = (scope: QuizScope) => {
  if (scope === null) return sql``;
  if ('sessionId' in scope) return sql`and ${quizzes.sessionId} = ${scope.sessionId}`;
  const bySession =
    scope.sessionIds.length > 0 ? sql`${inArray(quizzes.sessionId, scope.sessionIds)}` : sql`0 = 1`;
  return sql`and (${bySession} or ${eq(quizzes.runId, scope.runId)})`;
};

export function historyRepository(db: Db) {
  const answered = (scope: QuizScope) =>
    sql<number>`(select count(*) from ${quizQuestions} join ${quizzes} on ${quizzes.id} = ${quizQuestions.quizId}
      where ${quizQuestions.senseId} = ${wordSenses.id} and ${quizQuestions.correct} is not null ${quizScopeWhere(scope)})`;
  const correct = (scope: QuizScope) =>
    sql<number>`(select count(*) from ${quizQuestions} join ${quizzes} on ${quizzes.id} = ${quizQuestions.quizId}
      where ${quizQuestions.senseId} = ${wordSenses.id} and ${quizQuestions.correct} = 1 ${quizScopeWhere(scope)})`;

  function sessionIdsForRun(runId: number): number[] {
    return db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.runId, runId))
      .all()
      .map((row) => row.id);
  }

  function quizScopeFor(scope: PronunciationFill['scope']): QuizScope {
    if (scope.kind === 'session') return { sessionId: scope.sessionId };
    if (scope.kind === 'run')
      return { runId: scope.runId, sessionIds: sessionIdsForRun(scope.runId) };
    return null;
  }

  function conditions(request: PronunciationFill, endOfToday: number): SQL[] {
    const { scope, filter, search } = request;
    const list: SQL[] = [];

    if (scope.kind === 'run') {
      const ids = sessionIdsForRun(scope.runId);
      list.push(ids.length > 0 ? inArray(sessionWords.sessionId, ids) : sql`1 = 0`);
    } else if (scope.kind === 'session') {
      list.push(eq(sessionWords.sessionId, scope.sessionId));
    }
    if (scope.kind === 'saved' || filter === 'saved')
      list.push(sql`${savedWords.senseId} is not null`);
    if (scope.kind === 'due') list.push(lte(reviews.dueAt, endOfToday));
    if (filter === 'wrong') {
      const quizScope = quizScopeFor(scope);
      list.push(sql`${answered(quizScope)} > ${correct(quizScope)}`);
    }
    if (LEVELS.has(filter)) list.push(eq(wordSenses.cefr, filter));
    if (search.trim()) {
      const pattern = `%${search
        .trim()
        .toLowerCase()
        .replace(/[\\%_]/g, '\\$&')}%`;
      list.push(
        sql`(lower(${wordSenses.lemma}) like ${pattern} escape '\\' or lower(${wordSenses.translation}) like ${pattern} escape '\\')`,
      );
    }
    return list;
  }

  return {
    words(
      request: HistoryWordsRequest,
      endOfToday: number,
    ): { rows: HistoryWord[]; total: number } {
      const quizScope = quizScopeFor(request.scope);
      const where = and(...conditions(request, endOfToday));

      const rows = db
        .select({
          senseId: wordSenses.id,
          lemma: wordSenses.lemma,
          translation: wordSenses.translation,
          seen: sql<number>`sum(${sessionWords.count})`,
          correct: correct(quizScope),
          answered: answered(quizScope),
          cefr: wordSenses.cefr,
          dueAt: reviews.dueAt,
          savedAt: savedWords.savedAt,
        })
        .from(wordSenses)
        .innerJoin(sessionWords, eq(sessionWords.senseId, wordSenses.id))
        .leftJoin(savedWords, eq(savedWords.senseId, wordSenses.id))
        .leftJoin(reviews, eq(reviews.senseId, wordSenses.id))
        .where(where)
        .groupBy(wordSenses.id)
        .orderBy(asc(sql`min(${sessionWords.firstSeenAt})`), asc(wordSenses.id))
        .limit(request.limit)
        .offset(request.offset)
        .all();

      const totalRow = db
        .select({ total: sql<number>`count(distinct ${wordSenses.id})` })
        .from(wordSenses)
        .innerJoin(sessionWords, eq(sessionWords.senseId, wordSenses.id))
        .leftJoin(savedWords, eq(savedWords.senseId, wordSenses.id))
        .leftJoin(reviews, eq(reviews.senseId, wordSenses.id))
        .where(where)
        .get();

      return {
        total: totalRow?.total ?? 0,
        rows: rows.map(({ savedAt, cefr, ...row }) => ({
          ...row,
          cefr: cefr as HistoryWord['cefr'],
          saved: savedAt !== null,
        })),
      };
    },

    lemmas(request: PronunciationFill, endOfToday: number): string[] {
      return db
        .select({ lemma: wordSenses.lemma })
        .from(wordSenses)
        .innerJoin(sessionWords, eq(sessionWords.senseId, wordSenses.id))
        .leftJoin(savedWords, eq(savedWords.senseId, wordSenses.id))
        .leftJoin(reviews, eq(reviews.senseId, wordSenses.id))
        .where(and(...conditions(request, endOfToday)))
        .groupBy(wordSenses.id)
        .orderBy(asc(sql`min(${sessionWords.firstSeenAt})`), asc(wordSenses.id))
        .all()
        .map((row) => row.lemma);
    },

    counts(endOfToday: number) {
      const all = db
        .select({ total: sql<number>`count(distinct ${sessionWords.senseId})` })
        .from(sessionWords)
        .get();
      const saved = db.select({ total: count() }).from(savedWords).get();
      const dueToday = db
        .select({ total: count() })
        .from(reviews)
        .where(lte(reviews.dueAt, endOfToday))
        .get();
      return {
        all: all?.total ?? 0,
        saved: saved?.total ?? 0,
        dueToday: dueToday?.total ?? 0,
      };
    },

    wordCount(sessionId: number): number {
      const row = db
        .select({ total: count() })
        .from(sessionWords)
        .where(eq(sessionWords.sessionId, sessionId))
        .get();
      return row?.total ?? 0;
    },

    wordCountForRun(runId: number): number {
      const ids = sessionIdsForRun(runId);
      if (ids.length === 0) return 0;
      const row = db
        .select({ total: sql<number>`count(distinct ${sessionWords.senseId})` })
        .from(sessionWords)
        .where(inArray(sessionWords.sessionId, ids))
        .get();
      return row?.total ?? 0;
    },

    questionCount(quizId: number): number {
      const row = db
        .select({ total: count() })
        .from(quizQuestions)
        .where(eq(quizQuestions.quizId, quizId))
        .orderBy(desc(quizQuestions.id))
        .get();
      return row?.total ?? 0;
    },
  };
}
