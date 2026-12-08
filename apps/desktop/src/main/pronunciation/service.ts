import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Accent, PronunciationProgress } from '@legendary/contracts';
import { DAY_MS } from '@legendary/core';
import type { Repositories } from '../db/repositories';
import { extensionOf, TemporaryError, type PronunciationClient } from './client';

const BATCH = 25;
const GAP_MS = 1_000;
const FIRST_WAIT_MS = 2_000;
const MAX_WAIT_MS = 600_000;
const RECHECK_MS = 30 * DAY_MS;
const NETWORK_TRIES = 3;
const BUSY = new Set([429, 503]);

const MIMES: Record<string, string> = {
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

export interface PronunciationDeps {
  repo: Repositories['pronunciations'];
  client: PronunciationClient;
  dir: string;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  emit: (ready: { lemma: string; accent: Accent }) => void;
  progress: (progress: PronunciationProgress) => void;
}

interface Fill {
  pending: Set<string>;
  total: number;
  done: number;
  waiting: boolean;
}

export class PronunciationService {
  private readonly high: string[] = [];
  private readonly listed: string[] = [];
  private readonly low: string[] = [];
  private readonly queued = new Set<string>();
  private running: Promise<void> | null = null;
  private stopped = false;
  private failures = 0;
  private job: Fill | null = null;

  constructor(private readonly deps: PronunciationDeps) {}

  start(): void {
    const { repo, now, dir } = this.deps;
    for (const { lemma, file } of repo.readyFiles()) {
      if (!existsSync(join(dir, file))) this.enqueue(lemma, this.low);
    }
    for (const lemma of repo.pending(now() - RECHECK_MS)) this.enqueue(lemma, this.low);
    this.kick();
  }

  request(lemma: string): void {
    if (this.checked(lemma)) return;
    for (const queue of [this.low, this.listed]) {
      const waiting = queue.indexOf(lemma);
      if (waiting >= 0) {
        queue.splice(waiting, 1);
        this.queued.delete(lemma);
      }
    }
    this.enqueue(lemma, this.high);
    this.kick();
  }

  fill(lemmas: string[]): PronunciationProgress {
    const unique = [...new Set(lemmas)];
    const pending = unique.filter((lemma) => !this.checked(lemma));
    const wanted = new Set(pending);
    const movable = new Set([...this.listed, ...this.low]);
    const rest = [...this.listed.splice(0), ...this.low.splice(0)].filter(
      (lemma) => !wanted.has(lemma),
    );
    this.low.push(...rest);
    for (const lemma of pending) {
      if (this.queued.has(lemma) && !movable.has(lemma)) continue;
      this.queued.add(lemma);
      this.listed.push(lemma);
    }
    this.job = {
      pending: wanted,
      total: unique.length,
      done: unique.length - pending.length,
      waiting: false,
    };
    const progress = this.report();
    this.kick();
    return progress;
  }

  stop(): void {
    this.stopped = true;
  }

  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  ready(lemmas: string[]): { lemma: string; accent: Accent }[] {
    return this.deps.repo.readyAmong(lemmas);
  }

  fileFor(lemma: string): { path: string; mime: string } | null {
    const row = this.deps.repo.get(lemma);
    if (row?.status !== 'ready' || !row.file) return null;
    const path = join(this.deps.dir, row.file);
    if (!existsSync(path)) {
      this.deps.repo.forget(lemma);
      this.request(lemma);
      return null;
    }
    const extension = row.file.slice(row.file.lastIndexOf('.') + 1);
    return { path, mime: MIMES[extension] ?? 'application/octet-stream' };
  }

  private checked(lemma: string): boolean {
    const row = this.deps.repo.get(lemma);
    if (!row) return false;
    if (row.status === 'missing') return row.checkedAt >= this.deps.now() - RECHECK_MS;
    return row.file !== null && existsSync(join(this.deps.dir, row.file));
  }

  private enqueue(lemma: string, queue: string[]) {
    if (this.queued.has(lemma)) return;
    this.queued.add(lemma);
    queue.push(lemma);
  }

  private kick() {
    if (this.running || this.stopped) return;
    this.running = Promise.resolve()
      .then(() => this.drain())
      .finally(() => {
        this.running = null;
      });
  }

  private next(): string[] {
    const batch = this.high.splice(0, BATCH);
    batch.push(...this.listed.splice(0, BATCH - batch.length));
    batch.push(...this.low.splice(0, BATCH - batch.length));
    return batch;
  }

  private async drain() {
    while (!this.stopped) {
      const batch = this.next();
      if (batch.length === 0) return;
      try {
        await this.process(batch);
        this.failures = 0;
      } catch (error) {
        if (this.stopped) return;
        this.high.unshift(...batch);
        await this.wait(error);
      }
    }
  }

  private async wait(error: unknown) {
    this.failures += 1;
    const retryAfter = error instanceof TemporaryError ? error.retryAfterMs : null;
    this.waiting(true);
    await this.deps.sleep(
      retryAfter ?? Math.min(FIRST_WAIT_MS * 2 ** (this.failures - 1), MAX_WAIT_MS),
    );
    this.waiting(false);
  }

  private async process(left: string[]) {
    const { client, repo, now, sleep, emit } = this.deps;
    const found = await client.lookup([...left]);
    await sleep(GAP_MS);
    while (left.length > 0) {
      if (this.stopped) return;
      const lemma = left[0]!;
      const recording = found.get(lemma) ?? null;
      const extension = recording ? extensionOf(recording.mime) : null;
      let file: string | null = null;
      if (recording && extension) {
        const bytes = await this.download(recording.url);
        if (this.stopped) return;
        file = bytes ? this.save(lemma, extension, bytes) : null;
      }
      if (recording && file) {
        repo.markReady({
          lemma,
          file,
          source: recording.title,
          accent: recording.accent,
          checkedAt: now(),
        });
        emit({ lemma, accent: recording.accent });
      } else {
        repo.markMissing(lemma, now());
      }
      left.shift();
      this.queued.delete(lemma);
      this.advance(lemma);
      if (recording && extension) await sleep(GAP_MS);
    }
  }

  private async download(url: string): Promise<Uint8Array | null> {
    let tries = 0;
    for (;;) {
      try {
        const bytes = await this.deps.client.download(url);
        this.failures = 0;
        return bytes;
      } catch (error) {
        if (!(error instanceof TemporaryError) || this.stopped) return null;
        if (!BUSY.has(error.status ?? 0) && ++tries >= NETWORK_TRIES) return null;
        await this.wait(error);
      }
    }
  }

  private save(lemma: string, extension: string, bytes: Uint8Array): string | null {
    const { dir } = this.deps;
    const file = `${createHash('sha1').update(lemma).digest('hex')}.${extension}`;
    const partial = join(dir, `${file}.part`);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(partial, bytes);
      renameSync(partial, join(dir, file));
      return file;
    } catch {
      return null;
    }
  }

  private advance(lemma: string) {
    const job = this.job;
    if (!job?.pending.delete(lemma)) return;
    job.done += 1;
    this.report();
  }

  private waiting(waiting: boolean) {
    if (!this.job || this.job.waiting === waiting) return;
    this.job.waiting = waiting;
    this.report();
  }

  private report(): PronunciationProgress {
    const { total, done, waiting } = this.job ?? { total: 0, done: 0, waiting: false };
    const progress = { total, done, waiting };
    this.deps.progress(progress);
    if (done >= total) this.job = null;
    return progress;
  }
}
