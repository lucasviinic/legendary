import type { Accent } from '@legendary/contracts';
import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from './api';

interface PronunciationState {
  ready: Record<string, Accent>;
  playing: string | null;
}

export const usePronunciations = create<PronunciationState>(() => ({ ready: {}, playing: null }));

let asked = new Set<string>();
let waiting: string[] = [];
let stopListening: (() => void) | null = null;
let audio: HTMLAudioElement | null = null;

export const pronunciationUrl = (lemma: string) =>
  `pronunciation://audio/${encodeURIComponent(lemma)}`;

export function seedPronunciations(ready: Record<string, Accent>): void {
  usePronunciations.setState((state) => ({ ready: { ...state.ready, ...ready } }));
}

export function resetPronunciations(): void {
  stopListening?.();
  stopListening = null;
  asked = new Set();
  waiting = [];
  audio = null;
  usePronunciations.setState({ ready: {}, playing: null });
}

const connected = () => typeof window !== 'undefined' && 'legendary' in window;

async function flush() {
  const lemmas = waiting;
  waiting = [];
  try {
    const { ready } = await api().invoke('pronunciation:get', { lemmas });
    seedPronunciations(Object.fromEntries(ready.map(({ lemma, accent }) => [lemma, accent])));
  } catch {
    lemmas.forEach((lemma) => asked.delete(lemma));
  }
}

export function askPronunciation(lemma: string): void {
  if (asked.has(lemma) || !connected()) return;
  asked.add(lemma);
  stopListening ??= api().on('pronunciation:ready', ({ lemma: word, accent }) =>
    seedPronunciations({ [word]: accent }),
  );
  waiting.push(lemma);
  if (waiting.length === 1) queueMicrotask(() => void flush());
}

export function usePronunciation(lemma: string): Accent | null {
  useEffect(() => askPronunciation(lemma), [lemma]);
  return usePronunciations((state) => state.ready[lemma] ?? null);
}

export function playPronunciation(lemma: string): void {
  if (!usePronunciations.getState().ready[lemma]) return;
  const player = (audio ??= new Audio());
  const stop = () => {
    if (usePronunciations.getState().playing === lemma) {
      usePronunciations.setState({ playing: null });
    }
  };
  player.onplaying = () => usePronunciations.setState({ playing: lemma });
  player.onended = stop;
  player.onerror = stop;
  player.src = pronunciationUrl(lemma);
  player.currentTime = 0;
  void player.play().catch(stop);
}
