import { readFile } from 'node:fs/promises';

export const PRONUNCIATION_SCHEME = 'pronunciation';

const lemmaOf = (url: string): string | null => {
  const parsed = new URL(url);
  if (parsed.host !== 'audio') return null;
  return decodeURIComponent(parsed.pathname.slice(1)) || null;
};

export async function servePronunciation(
  url: string,
  find: (lemma: string) => { path: string; mime: string } | null,
): Promise<Response> {
  const lemma = lemmaOf(url);
  const file = lemma ? find(lemma) : null;
  if (!file) return new Response(null, { status: 404 });
  const bytes = await readFile(file.path);
  return new Response(bytes, { headers: { 'Content-Type': file.mime } });
}
