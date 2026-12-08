import { describe, expect, it } from 'vitest';
import { splitAtWord } from './spoken';

describe('splitAtWord', () => {
  it('splits at the first whole word, ignoring case', () => {
    expect(splitAtWord('O que significa “Wary”? Wary mesmo.', 'wary')).toEqual({
      before: 'O que significa “',
      word: 'Wary',
      after: '”? Wary mesmo.',
    });
  });

  it('finds expressions and leaves out parts of other words', () => {
    expect(splitAtWord('Is “head out” rude? I headed out.', 'head out')).toEqual({
      before: 'Is “',
      word: 'head out',
      after: '” rude? I headed out.',
    });
    expect(splitAtWord('She is unwary.', 'wary')).toBeNull();
    expect(splitAtWord('Wariness is wise.', 'wary')).toBeNull();
  });

  it('finds a word with accents and escapes the rest', () => {
    expect(splitAtWord('a (b) c', '(b)')).toEqual({ before: 'a ', word: '(b)', after: ' c' });
    expect(splitAtWord('The café opens.', 'café')?.word).toBe('café');
  });
});
