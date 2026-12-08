import type { Accent } from '@legendary/contracts';
import { pronunciations, wordSenses } from '@legendary/db';
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../client';

export type PronunciationRow = typeof pronunciations.$inferSelect;

export interface ReadyPronunciation {
  lemma: string;
  file: string;
  source: string;
  accent: Accent;
  checkedAt: number;
}

export function pronunciationsRepository(db: Db) {
  const upsert = (row: typeof pronunciations.$inferInsert) =>
    db
      .insert(pronunciations)
      .values(row)
      .onConflictDoUpdate({ target: pronunciations.lemma, set: row })
      .run();

  return {
    get: (lemma: string): PronunciationRow | undefined =>
      db.select().from(pronunciations).where(eq(pronunciations.lemma, lemma)).get(),
    markReady(row: ReadyPronunciation) {
      upsert({ ...row, status: 'ready' });
    },
    markMissing(lemma: string, checkedAt: number) {
      upsert({ lemma, status: 'missing', file: null, source: null, accent: null, checkedAt });
    },
    forget(lemma: string) {
      db.delete(pronunciations).where(eq(pronunciations.lemma, lemma)).run();
    },
    pending: (staleBefore: number): string[] =>
      db
        .selectDistinct({ lemma: wordSenses.lemma })
        .from(wordSenses)
        .leftJoin(pronunciations, eq(pronunciations.lemma, wordSenses.lemma))
        .where(
          or(
            isNull(pronunciations.lemma),
            and(eq(pronunciations.status, 'missing'), lt(pronunciations.checkedAt, staleBefore)),
          ),
        )
        .all()
        .map((row) => row.lemma),
    readyFiles: (): { lemma: string; file: string }[] =>
      db
        .select({ lemma: pronunciations.lemma, file: pronunciations.file })
        .from(pronunciations)
        .where(eq(pronunciations.status, 'ready'))
        .all()
        .flatMap(({ lemma, file }) => (file ? [{ lemma, file }] : [])),
    readyAmong: (lemmas: string[]): { lemma: string; accent: Accent }[] =>
      lemmas.length
        ? db
            .select({ lemma: pronunciations.lemma, accent: pronunciations.accent })
            .from(pronunciations)
            .where(and(eq(pronunciations.status, 'ready'), inArray(pronunciations.lemma, lemmas)))
            .all()
            .flatMap(({ lemma, accent }) => (accent ? [{ lemma, accent }] : []))
        : [],
  };
}
