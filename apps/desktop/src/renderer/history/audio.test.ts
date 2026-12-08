import { describe, expect, it } from 'vitest';
import { audioFillState, audioFillText, listKey } from './audio';

const saved = { scope: { kind: 'saved' }, filter: 'all', search: '' } as const;
const all = { scope: { kind: 'all' }, filter: 'all', search: '' } as const;

describe('audio fill of a list', () => {
  it('offers the button on a list that is not being filled', () => {
    expect(audioFillState(null, listKey(saved))).toEqual({ kind: 'idle' });
    const fill = { key: listKey(saved), progress: { total: 10, done: 2, waiting: false } };
    expect(audioFillState(fill, listKey(all))).toEqual({ kind: 'idle' });
    expect(audioFillState(fill, listKey({ ...saved, search: 'wary' }))).toEqual({ kind: 'idle' });
  });

  it('shows the progress of the list being filled, then that it is done', () => {
    const key = listKey(saved);
    const running = { key, progress: { total: 3067, done: 1467, waiting: true } };
    expect(audioFillState(running, key)).toEqual({
      kind: 'running',
      total: 3067,
      done: 1467,
      waiting: true,
    });
    const done = { key, progress: { total: 3, done: 3, waiting: false } };
    expect(audioFillState(done, key)).toEqual({ kind: 'done' });
  });

  it('writes the progress in Portuguese', () => {
    expect(audioFillText({ kind: 'running', total: 3067, done: 1467, waiting: false })).toBe(
      'Áudios: 1.467 de 3.067',
    );
    expect(audioFillText({ kind: 'running', total: 412, done: 120, waiting: true })).toBe(
      'Áudios: 120 de 412 · aguardando o Wikimedia',
    );
    expect(audioFillText({ kind: 'done' })).toBe('Áudios prontos');
    expect(audioFillText({ kind: 'idle' })).toBe('Baixar áudios');
  });
});
