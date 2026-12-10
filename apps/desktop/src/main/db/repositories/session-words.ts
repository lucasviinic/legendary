import { and, count, desc, eq } from 'drizzle-orm';
import { sessionWords } from '@melro/db';
import type { Db } from '../client';

export type SessionWordRow = typeof sessionWords.$inferSelect;

export function sessionWordsRepository(db: Db) {
  return {
    upsert(word: SessionWordRow) {
      db.insert(sessionWords)
        .values(word)
        .onConflictDoUpdate({
          target: [sessionWords.sessionId, sessionWords.senseId],
          set: { count: word.count, ...(word.searched && { searched: true }) },
        })
        .run();
    },
    listForSession: (sessionId: number): SessionWordRow[] =>
      db.select().from(sessionWords).where(eq(sessionWords.sessionId, sessionId)).all(),
    forSense: (sessionId: number, senseId: number) =>
      db
        .select()
        .from(sessionWords)
        .where(and(eq(sessionWords.sessionId, sessionId), eq(sessionWords.senseId, senseId)))
        .get(),
    latestForSense: (senseId: number) =>
      db
        .select()
        .from(sessionWords)
        .where(eq(sessionWords.senseId, senseId))
        .orderBy(desc(sessionWords.firstSeenAt))
        .get(),
    countForSession: (sessionId: number): number => {
      const result = db
        .select({ value: count() })
        .from(sessionWords)
        .where(eq(sessionWords.sessionId, sessionId))
        .get();
      return result?.value ?? 0;
    },
  };
}
