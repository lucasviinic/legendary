import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askPronunciation,
  playPronunciation,
  pronunciationUrl,
  resetPronunciations,
  seedPronunciations,
  usePronunciations,
} from './pronunciation';

const invoke = vi.fn(async (_channel: string, { lemmas }: { lemmas: string[] }) => ({
  ready: lemmas.filter((lemma) => lemma !== 'knack').map((lemma) => ({ lemma, accent: 'us' })),
}));

let readyListener: ((payload: { lemma: string; accent: string }) => void) | null = null;
const audios: FakeAudio[] = [];

class FakeAudio {
  src = '';
  currentTime = 7;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async () => this.onplaying?.());

  constructor() {
    audios.push(this);
  }
}

const state = () => usePronunciations.getState();

beforeEach(() => {
  invoke.mockClear();
  audios.length = 0;
  readyListener = null;
  vi.stubGlobal('window', {
    legendary: {
      invoke,
      on: (_channel: string, listener: typeof readyListener) => {
        readyListener = listener;
        return () => undefined;
      },
    },
  });
  vi.stubGlobal('Audio', FakeAudio);
  resetPronunciations();
});

describe('pronunciation store', () => {
  it('asks for the words of the same moment in one call, once each', async () => {
    askPronunciation('wary');
    askPronunciation('knack');
    askPronunciation('wary');
    await vi.waitFor(() => expect(state().ready).toEqual({ wary: 'us' }));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('pronunciation:get', { lemmas: ['wary', 'knack'] });
    askPronunciation('knack');
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('splits a long list into calls of at most 200 words', async () => {
    const lemmas = Array.from({ length: 450 }, (_, i) => `w${i}`);
    lemmas.forEach(askPronunciation);
    await vi.waitFor(() => expect(Object.keys(state().ready)).toHaveLength(450));
    expect(invoke.mock.calls.map(([, { lemmas: asked }]) => asked.length)).toEqual([200, 200, 50]);
  });

  it('learns about a recording that arrives later', async () => {
    askPronunciation('knack');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
    readyListener!({ lemma: 'knack', accent: 'uk' });
    expect(state().ready.knack).toBe('uk');
  });

  it('asks again after a failed call', async () => {
    invoke.mockRejectedValueOnce(new Error('closed'));
    askPronunciation('wary');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(invoke).toHaveBeenCalledTimes(1);
    askPronunciation('wary');
    await vi.waitFor(() => expect(state().ready.wary).toBe('us'));
  });

  it('does not ask outside the app', () => {
    vi.stubGlobal('window', {});
    askPronunciation('wary');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('plays one word at a time, from the start', async () => {
    seedPronunciations({ wary: 'us', knack: 'uk' });
    playPronunciation('wary');
    await vi.waitFor(() => expect(state().playing).toBe('wary'));
    playPronunciation('knack');
    expect(audios).toHaveLength(1);
    expect(audios[0]!.src).toBe(pronunciationUrl('knack'));
    expect(audios[0]!.currentTime).toBe(0);
    await vi.waitFor(() => expect(state().playing).toBe('knack'));
    audios[0]!.onended!();
    expect(state().playing).toBeNull();
  });

  it('stops showing a word as playing when it fails', async () => {
    seedPronunciations({ wary: 'us' });
    playPronunciation('wary');
    await vi.waitFor(() => expect(state().playing).toBe('wary'));
    audios[0]!.play.mockRejectedValueOnce(new Error('blocked'));
    playPronunciation('wary');
    await vi.waitFor(() => expect(state().playing).toBeNull());
  });

  it('does nothing for a word without a recording', () => {
    playPronunciation('knack');
    expect(audios).toHaveLength(0);
  });

  it('builds the URL of the protocol', () => {
    expect(pronunciationUrl('head out')).toBe('pronunciation://audio/head%20out');
  });
});
