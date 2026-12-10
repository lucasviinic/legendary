import { desc, eq } from 'drizzle-orm';
import { runs } from '@melro/db';
import type { Db } from '../client';

export type RunRow = typeof runs.$inferSelect;

export function runsRepository(db: Db) {
  return {
    create: (startedAt: number): RunRow => db.insert(runs).values({ startedAt }).returning().get(),
    end(id: number, endedAt: number) {
      db.update(runs).set({ endedAt }).where(eq(runs.id, id)).run();
    },
    byId: (id: number) => db.select().from(runs).where(eq(runs.id, id)).get(),
    list: (): RunRow[] => db.select().from(runs).orderBy(desc(runs.startedAt)).all(),
  };
}
