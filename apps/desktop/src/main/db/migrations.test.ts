/**
 * Tests that migration 0003 backfill works correctly on a NON-EMPTY database.
 *
 * The test harness (createHarness) always applies ALL migrations to an empty
 * in-memory DB, so it cannot exercise the 0003 backfill path. This test uses
 * raw better-sqlite3 to apply migrations incrementally up to 0002, insert
 * pre-existing sessions and quizzes, then apply 0003 and assert the backfill.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = join(__dirname, '../../../../../packages/db/migrations');

function readSql(tag: string): string {
  return readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), 'utf8');
}

/** Split a migration file on the drizzle breakpoint marker and exec each piece. */
function applyMigration(db: Database.Database, tag: string): void {
  const sql = readSql(tag);
  for (const stmt of sql.split('--> statement-breakpoint')) {
    const trimmed = stmt.trim();
    if (trimmed) db.exec(trimmed);
  }
}

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
});

afterEach(() => {
  db.close();
});

describe('migration 0003 backfill on a non-empty database', () => {
  it('creates one run per pre-existing session and sets run_id = session id', () => {
    // Apply migrations 0000–0002 to get to the pre-0003 state.
    applyMigration(db, '0000_init');
    applyMigration(db, '0001_learning_signals');
    applyMigration(db, '0002_pronunciations');

    // Insert two sessions in the pre-0003 schema (no run_id column yet).
    db.exec(`
      INSERT INTO sessions (id, title, source, started_at, ended_at)
      VALUES (1, 'Northbound T1E3', 'netflix', 1000, 2000);
    `);
    db.exec(`
      INSERT INTO sessions (id, title, source, started_at, ended_at)
      VALUES (2, 'How tides work', 'youtube', 3000, NULL);
    `);

    // Insert a quiz tied to session 1 (pre-0003 schema has session_id NOT NULL).
    db.exec(`
      INSERT INTO quizzes (id, session_id, created_at, finished_at, score)
      VALUES (10, 1, 1500, 1800, 7);
    `);

    // Now apply 0003 (creates runs table, backfills, adds run_id to sessions).
    applyMigration(db, '0003_milky_retro_girl');

    // --- assertions ---

    // Every pre-existing session must have run_id == its own id.
    const sessions = db.prepare('SELECT id, run_id FROM sessions ORDER BY id').all() as {
      id: number;
      run_id: number;
    }[];

    expect(sessions).toHaveLength(2);
    for (const s of sessions) {
      expect(s.run_id).toBe(s.id);
    }

    // A matching run must exist for each session (same id, same timestamps).
    const runs = db.prepare('SELECT id, started_at, ended_at FROM runs ORDER BY id').all() as {
      id: number;
      started_at: number;
      ended_at: number | null;
    }[];

    expect(runs).toHaveLength(2);
    expect(runs[0]).toEqual({ id: 1, started_at: 1000, ended_at: 2000 });
    expect(runs[1]).toEqual({ id: 2, started_at: 3000, ended_at: null });

    // Pre-existing quizzes must have run_id = NULL (they kept session_id).
    const quizzes = db.prepare('SELECT id, session_id, run_id FROM quizzes ORDER BY id').all() as {
      id: number;
      session_id: number | null;
      run_id: number | null;
    }[];

    expect(quizzes).toHaveLength(1);
    expect(quizzes[0]).toEqual({ id: 10, session_id: 1, run_id: null });
  });
});
