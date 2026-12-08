import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness } from '../../test/harness';

let h: ReturnType<typeof createHarness>;

const sense = (lemma: string, translation = `t-${lemma}`) =>
  h.repos.senses.insert({
    lemma,
    pos: 'adj',
    translation,
    explanation: 'e',
    exampleEn: 'x',
    examplePt: 'y',
    cefr: 'B2',
    provider: 'gemini',
  });

const ready = (lemma: string, file: string, checkedAt = 10) =>
  h.repos.pronunciations.markReady({
    lemma,
    file,
    source: `File:${file}`,
    accent: 'us',
    checkedAt,
  });

beforeEach(() => {
  h = createHarness();
});

afterEach(() => h.close());

describe('pronunciations repository', () => {
  it('lists each lemma without a record once, and the misses checked before a time', () => {
    sense('wary');
    sense('wary', 'cauteloso');
    sense('grumpy');
    sense('knack');
    ready('grumpy', 'a.ogg');
    h.repos.pronunciations.markMissing('knack', 10);
    expect(h.repos.pronunciations.pending(5).sort()).toEqual(['wary']);
    expect(h.repos.pronunciations.pending(11).sort()).toEqual(['knack', 'wary']);
  });

  it('replaces a miss with a recording, lists it and forgets it', () => {
    h.repos.pronunciations.markMissing('wary', 1);
    h.repos.pronunciations.markReady({
      lemma: 'wary',
      file: 'b.wav',
      source: 'File:Wary.wav',
      accent: 'uk',
      checkedAt: 2,
    });
    expect(h.repos.pronunciations.get('wary')).toEqual({
      lemma: 'wary',
      status: 'ready',
      file: 'b.wav',
      source: 'File:Wary.wav',
      accent: 'uk',
      checkedAt: 2,
    });
    expect(h.repos.pronunciations.readyFiles()).toEqual([{ lemma: 'wary', file: 'b.wav' }]);
    expect(h.repos.pronunciations.readyAmong(['wary', 'knack'])).toEqual([
      { lemma: 'wary', accent: 'uk' },
    ]);
    h.repos.pronunciations.forget('wary');
    expect(h.repos.pronunciations.get('wary')).toBeUndefined();
  });

  it('turns a recording back into a miss', () => {
    ready('wary', 'b.wav');
    h.repos.pronunciations.markMissing('wary', 20);
    expect(h.repos.pronunciations.get('wary')).toMatchObject({
      status: 'missing',
      file: null,
      accent: null,
      checkedAt: 20,
    });
    expect(h.repos.pronunciations.readyFiles()).toEqual([]);
  });

  it('answers an empty list with no recording', () => {
    ready('wary', 'b.wav');
    expect(h.repos.pronunciations.readyAmong([])).toEqual([]);
  });
});
