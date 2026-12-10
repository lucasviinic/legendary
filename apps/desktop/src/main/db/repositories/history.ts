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

const answeredWhere = (sessionId: number | null) =>
  sessionId === null ? sql`` : sql`and ${quizzes.sessionId} = ${sessionId}`;

export function historyRepository(db: Db) {
  const answered = (sessionId: number | null) =>
    sql<number>`(select count(*) from ${quizQuestions} join ${quizzes} on ${quizzes.id} = ${quizQuestions.quizId}
      where ${quizQuestions.senseId} = ${wordSenses.id} and ${quizQuestions.correct} is not null ${answeredWhere(sessionId)})`;
  const correct = (sessionId: number | null) =>
    sql<number>`(select count(*) from ${quizQuestions} join ${quizzes} on ${quizzes.id} = ${quizQuestions.quizId}
      where ${quizQuestions.senseId} = ${wordSenses.id} and ${quizQuestions.correct} = 1 ${answeredWhere(sessionId)})`;

  function sessionIdsForRun(runId: number): number[] {
    return db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.runId, runId))
      .all()
      .map((row) => row.id);
  }

  function conditions(request: PronunciationFill, endOfToday: number): SQL[] {
    const { scope, filter, search } = request;
    const sessionId = scope.kind === 'session' ? scope.sessionId : null;
    const list: SQL[] = [];

    if (scope.kind === 'run') {
      const ids = sessionIdsForRun(scope.runId);
      list.push(ids.length > 0 ? inArray(sessionWords.sessionId, ids) : sql`1 = 0`);
    } else if (sessionId !== null) {
      list.push(eq(sessionWords.sessionId, sessionId));
    }
    if (scope.kind === 'saved' || filter === 'saved')
      list.push(sql`${savedWords.senseId} is not null`);
    if (scope.kind === 'due') list.push(lte(reviews.dueAt, endOfToday));
    if (filter === 'wrong') list.push(sql`${answered(sessionId)} > ${correct(sessionId)}`);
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
      const sessionId = request.scope.kind === 'session' ? request.scope.sessionId : null;
      const where = and(...conditions(request, endOfToday));

      const rows = db
        .select({
          senseId: wordSenses.id,
          lemma: wordSenses.lemma,
          translation: wordSenses.translation,
          seen: sql<number>`sum(${sessionWords.count})`,
          correct: correct(sessionId),
          answered: answered(sessionId),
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
