import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Accent } from '@legendary/contracts';
import { DAY_MS } from '@legendary/core';
import type { Repositories } from '../db/repositories';
import { extensionOf, TemporaryError, type PronunciationClient } from './client';

const BATCH = 25;
const GAP_MS = 400;
const FIRST_WAIT_MS = 2_000;
const MAX_WAIT_MS = 600_000;
const RECHECK_MS = 30 * DAY_MS;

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
}

export class PronunciationService {
  private readonly high: string[] = [];
  private readonly low: string[] = [];
  private readonly queued = new Set<string>();
  private running: Promise<void> | null = null;
  private stopped = false;
  private failures = 0;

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
    const waiting = this.low.indexOf(lemma);
    if (waiting >= 0) {
      this.low.splice(waiting, 1);
      this.queued.delete(lemma);
    }
    this.enqueue(lemma, this.high);
    this.kick();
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

  private async drain() {
    while (!this.stopped) {
      const batch = this.high.splice(0, BATCH);
      batch.push(...this.low.splice(0, BATCH - batch.length));
      if (batch.length === 0) return;
      try {
        await this.process(batch);
        this.failures = 0;
      } catch (error) {
        if (this.stopped) return;
        this.high.unshift(...batch);
        this.failures += 1;
        const retryAfter = error instanceof TemporaryError ? error.retryAfterMs : null;
        await this.deps.sleep(
          retryAfter ?? Math.min(FIRST_WAIT_MS * 2 ** (this.failures - 1), MAX_WAIT_MS),
        );
      }
    }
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
      if (!recording || !extension) {
        repo.markMissing(lemma, now());
      } else {
        const bytes = await client.download(recording.url);
        if (this.stopped) return;
        const file = this.save(lemma, extension, bytes);
        repo.markReady({
          lemma,
          file,
          source: recording.title,
          accent: recording.accent,
          checkedAt: now(),
        });
        emit({ lemma, accent: recording.accent });
        await sleep(GAP_MS);
      }
      left.shift();
      this.queued.delete(lemma);
    }
  }

  private save(lemma: string, extension: string, bytes: Uint8Array): string {
    const { dir } = this.deps;
    mkdirSync(dir, { recursive: true });
    const file = `${createHash('sha1').update(lemma).digest('hex')}.${extension}`;
    const partial = join(dir, `${file}.part`);
    writeFileSync(partial, bytes);
    renameSync(partial, join(dir, file));
    return file;
  }
}
