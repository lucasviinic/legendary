import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '@legendary/core';
import { createHarness } from '../test/harness';
import {
  TemporaryError,
  UnavailableError,
  type FoundRecording,
  type PronunciationClient,
} from './client';
import { PronunciationService } from './service';

let h: ReturnType<typeof createHarness>;
let dir: string;
let sleeps: number[];
let ready: { lemma: string; accent: string }[];
let progress: { total: number; done: number; waiting: boolean }[];

const found = (lemma: string, accent: FoundRecording['accent'] = 'us'): FoundRecording => ({
  url: `https://upload.wikimedia.org/${lemma}.ogg`,
  title: `File:${lemma}.ogg`,
  accent,
  mime: 'application/ogg',
  size: 3,
});

function fakeClient(recordings: Record<string, FoundRecording | null>) {
  return {
    lookup: vi.fn(
      async (lemmas: string[]) =>
        new Map(lemmas.map((lemma) => [lemma, recordings[lemma] ?? null])),
    ),
    download: vi.fn(async (url: string) => new TextEncoder().encode(url.split('/').pop())),
  } satisfies PronunciationClient;
}

function service(client: PronunciationClient) {
  return new PronunciationService({
    repo: h.repos.pronunciations,
    client,
    dir,
    now: () => h.clock.now,
    sleep: async (ms) => void sleeps.push(ms),
    emit: (event) => ready.push(event),
    progress: (event) => progress.push(event),
  });
}

const sense = (lemma: string) =>
  h.repos.senses.insert({
    lemma,
    pos: 'adj',
    translation: `t-${lemma}`,
    explanation: 'e',
    exampleEn: 'x',
    examplePt: 'y',
    cefr: 'B2',
    provider: 'gemini',
  });

beforeEach(() => {
  h = createHarness();
  dir = join(mkdtempSync(join(tmpdir(), 'legendary-pron-')), 'pronunciations');
  sleeps = [];
  ready = [];
  progress = [];
});

afterEach(() => {
  h.close();
  rmSync(join(dir, '..'), { recursive: true, force: true });
});

describe('PronunciationService', () => {
  it('downloads a requested word, keeps the file and tells the windows', async () => {
    const pron = service(fakeClient({ wary: found('wary', 'uk') }));
    pron.request('wary');
    await pron.idle();
    expect(ready).toEqual([{ lemma: 'wary', accent: 'uk' }]);
    const file = pron.fileFor('wary')!;
    expect(file.mime).toBe('audio/ogg');
    expect(readFileSync(file.path, 'utf8')).toBe('wary.ogg');
    expect(pron.ready(['wary', 'knack'])).toEqual([{ lemma: 'wary', accent: 'uk' }]);
    expect(h.repos.pronunciations.get('wary')).toMatchObject({
      source: 'File:wary.ogg',
      checkedAt: h.clock.now,
    });
  });

  it('waits 1 s after each call to Wikimedia', async () => {
    const pron = service(fakeClient({ wary: found('wary'), knack: found('knack'), hunch: null }));
    pron.request('wary');
    pron.request('hunch');
    pron.request('knack');
    await pron.idle();
    expect(sleeps).toEqual([1_000, 1_000, 1_000]);
  });

  it('marks a word whose file is unavailable as missing and goes on', async () => {
    const client = fakeClient({ wary: found('wary'), knack: found('knack') });
    client.download.mockRejectedValueOnce(new UnavailableError(404));
    const pron = service(client);
    pron.request('wary');
    pron.request('knack');
    await pron.idle();
    expect(h.repos.pronunciations.get('wary')?.status).toBe('missing');
    expect(ready.map(({ lemma }) => lemma)).toEqual(['knack']);
    expect(sleeps.filter((ms) => ms !== 1_000)).toEqual([]);
  });

  it('waits when Wikimedia asks and tries the same word again, without a new lookup', async () => {
    const client = fakeClient({ wary: found('wary'), knack: found('knack') });
    for (let i = 0; i < 5; i++) {
      client.download.mockRejectedValueOnce(new TemporaryError('busy', 11_000, 429));
    }
    const pron = service(client);
    pron.request('wary');
    pron.request('knack');
    await pron.idle();
    expect(sleeps.filter((ms) => ms !== 1_000)).toEqual(Array(5).fill(11_000));
    expect(client.lookup).toHaveBeenCalledTimes(1);
    expect(ready.map(({ lemma }) => lemma)).toEqual(['wary', 'knack']);
  });

  it('gives up on a word after three network failures and goes on', async () => {
    const client = fakeClient({ wary: found('wary'), knack: found('knack') });
    for (let i = 0; i < 3; i++)
      client.download.mockRejectedValueOnce(new TemporaryError('offline'));
    const pron = service(client);
    pron.request('wary');
    pron.request('knack');
    await pron.idle();
    expect(sleeps.filter((ms) => ms !== 1_000)).toEqual([2_000, 4_000]);
    expect(h.repos.pronunciations.get('wary')?.status).toBe('missing');
    expect(ready.map(({ lemma }) => lemma)).toEqual(['knack']);
  });

  it('fills a list in its order, after the requested words and before the rest', async () => {
    ['w0', 'w1', 'w2', 'w3', 'w4'].forEach(sense);
    const client = fakeClient({});
    const pron = service(client);
    pron.start();
    pron.fill(['w3', 'w1', 'w3']);
    pron.request('urgent');
    await pron.idle();
    expect(client.lookup.mock.calls.map(([batch]) => batch)).toEqual([
      ['urgent', 'w3', 'w1', 'w0', 'w2', 'w4'],
    ]);
  });

  it('reports the progress of a fill, counting the words already checked', async () => {
    h.repos.pronunciations.markMissing('hunch', h.clock.now);
    const pron = service(fakeClient({ wary: found('wary'), knack: null }));
    expect(pron.fill(['hunch', 'wary', 'knack'])).toEqual({ total: 3, done: 1, waiting: false });
    await pron.idle();
    expect(progress).toEqual([
      { total: 3, done: 1, waiting: false },
      { total: 3, done: 2, waiting: false },
      { total: 3, done: 3, waiting: false },
    ]);
  });

  it('says when a fill is waiting for Wikimedia', async () => {
    const client = fakeClient({ wary: found('wary') });
    client.download.mockRejectedValueOnce(new TemporaryError('busy', 11_000, 429));
    const pron = service(client);
    pron.fill(['wary']);
    await pron.idle();
    expect(progress).toEqual([
      { total: 1, done: 0, waiting: false },
      { total: 1, done: 0, waiting: true },
      { total: 1, done: 0, waiting: false },
      { total: 1, done: 1, waiting: false },
    ]);
  });

  it('answers a fill of words already checked at once', async () => {
    h.repos.pronunciations.markMissing('hunch', h.clock.now);
    const client = fakeClient({});
    const pron = service(client);
    expect(pron.fill(['hunch'])).toEqual({ total: 1, done: 1, waiting: false });
    expect(pron.fill([])).toEqual({ total: 0, done: 0, waiting: false });
    await pron.idle();
    expect(client.lookup).not.toHaveBeenCalled();
  });

  it('marks a word without a recording as missing', async () => {
    const pron = service(fakeClient({}));
    pron.request('knack');
    await pron.idle();
    expect(h.repos.pronunciations.get('knack')?.status).toBe('missing');
    expect(ready).toEqual([]);
    expect(pron.fileFor('knack')).toBeNull();
  });

  it('asks in batches of 25, the requested words first, each word once', async () => {
    const lemmas = Array.from({ length: 30 }, (_, i) => `w${i}`);
    lemmas.forEach(sense);
    const client = fakeClient({});
    const pron = service(client);
    pron.start();
    pron.request('urgent');
    pron.request('urgent');
    pron.request('w29');
    await pron.idle();
    const batches = client.lookup.mock.calls.map(([batch]) => batch);
    expect(batches[0]!.slice(0, 2)).toEqual(['urgent', 'w29']);
    expect(batches[0]).toHaveLength(25);
    expect(batches.flat().sort()).toEqual([...lemmas, 'urgent'].sort());
  });

  it('skips the words already checked, and checks a miss again after 30 days', async () => {
    h.repos.pronunciations.markMissing('knack', h.clock.now - 31 * DAY_MS);
    h.repos.pronunciations.markMissing('hunch', h.clock.now - DAY_MS);
    sense('knack');
    sense('hunch');
    const client = fakeClient({});
    const pron = service(client);
    pron.start();
    pron.request('hunch');
    await pron.idle();
    expect(client.lookup.mock.calls.map(([batch]) => batch)).toEqual([['knack']]);
  });

  it('does not download a word again while its file is on the disk', async () => {
    const client = fakeClient({ wary: found('wary') });
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    pron.request('wary');
    await pron.idle();
    expect(client.lookup).toHaveBeenCalledTimes(1);
  });

  it('waits longer after each failure and starts over after a success', async () => {
    const client = fakeClient({ wary: found('wary'), knack: found('knack') });
    client.lookup
      .mockRejectedValueOnce(new TemporaryError('offline'))
      .mockRejectedValueOnce(new TemporaryError('offline'))
      .mockRejectedValueOnce(new TemporaryError('busy', 30_000));
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    expect(sleeps.filter((ms) => ms !== 1_000)).toEqual([2_000, 4_000, 30_000]);
    expect(ready).toEqual([{ lemma: 'wary', accent: 'us' }]);
    client.lookup.mockRejectedValueOnce(new Error('offline'));
    pron.request('knack');
    await pron.idle();
    expect(sleeps.filter((ms) => ms !== 1_000)).toEqual([2_000, 4_000, 30_000, 2_000]);
  });

  it('never waits more than 10 minutes', async () => {
    const client = fakeClient({});
    for (let i = 0; i < 12; i++) client.lookup.mockRejectedValueOnce(new TemporaryError('x'));
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    expect(Math.max(...sleeps)).toBe(600_000);
  });

  it('tries a download again after a network error, keeping the words already saved', async () => {
    const client = fakeClient({ wary: found('wary'), knack: found('knack') });
    client.download
      .mockImplementationOnce(async () => new Uint8Array([1]))
      .mockRejectedValueOnce(new TemporaryError('offline'));
    const pron = service(client);
    pron.request('wary');
    pron.request('knack');
    await pron.idle();
    expect(client.lookup.mock.calls.map(([batch]) => batch)).toEqual([['wary', 'knack']]);
    expect(sleeps.filter((ms) => ms !== 1_000)).toEqual([2_000]);
    expect(ready.map(({ lemma }) => lemma)).toEqual(['wary', 'knack']);
  });

  it('downloads again a file that left the disk', async () => {
    const client = fakeClient({ wary: found('wary') });
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    unlinkSync(pron.fileFor('wary')!.path);
    expect(pron.fileFor('wary')).toBeNull();
    await pron.idle();
    expect(existsSync(pron.fileFor('wary')!.path)).toBe(true);
    expect(client.download).toHaveBeenCalledTimes(2);
  });

  it('finds at start the ready files that are gone', async () => {
    h.repos.pronunciations.markReady({
      lemma: 'wary',
      file: 'gone.ogg',
      source: 'File:wary.ogg',
      accent: 'us',
      checkedAt: h.clock.now,
    });
    const client = fakeClient({ wary: found('wary') });
    const pron = service(client);
    pron.start();
    await pron.idle();
    expect(client.lookup).toHaveBeenCalledWith(['wary']);
  });

  it('stops between calls', async () => {
    ['a', 'b'].forEach(sense);
    const client = fakeClient({ a: found('a'), b: found('b') });
    const pron = service(client);
    client.download.mockImplementationOnce(async () => {
      pron.stop();
      return new Uint8Array([1]);
    });
    pron.start();
    await pron.idle();
    expect(client.download).toHaveBeenCalledTimes(1);
    expect(h.repos.pronunciations.get('b')).toBeUndefined();
    pron.request('b');
    await pron.idle();
    expect(client.lookup).toHaveBeenCalledTimes(1);
  });
});
