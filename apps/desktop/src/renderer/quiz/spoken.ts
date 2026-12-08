const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, (char) => `\\${char}`);

export function splitAtWord(
  prompt: string,
  word: string,
): { before: string; word: string; after: string } | null {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'iu');
  const match = pattern.exec(prompt);
  if (!match) return null;
  return {
    before: prompt.slice(0, match.index),
    word: match[0],
    after: prompt.slice(match.index + match[0].length),
  };
}
