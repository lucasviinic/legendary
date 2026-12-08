import type { Accent } from '@legendary/contracts';

export interface Recording {
  file: string;
  accent: Accent;
}

const ENGLISH = /^==\s*English\s*==\s*$/;
const LEVEL_TWO = /^==[^=].*==\s*$/;
const AUDIO = /\{\{\s*audio\s*\|\s*en\s*\|([^|}]+)((?:\|[^}]*)?)\}\}/g;

const LABELS: [Accent, RegExp][] = [
  ['us', /^(US|GA|General American|American)$/i],
  ['uk', /^(UK|RP|Received Pronunciation|Southern England|England|British)$/i],
  ['au', /^(AU|General Australian|Australia|Australian)$/i],
];

const PREFIXES: [Accent, RegExp][] = [
  ['us', /^en-us-/i],
  ['uk', /^en-uk-/i],
  ['au', /^en-au-/i],
];

function englishSection(wikitext: string): string {
  const lines = wikitext.split('\n');
  const start = lines.findIndex((line) => ENGLISH.test(line));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => LEVEL_TWO.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

function accentOf(file: string, params: string): Accent {
  const labels = params
    .split('|')
    .map((param) => param.trim())
    .filter((param) => param.startsWith('a='))
    .flatMap((param) => param.slice(2).split(','))
    .map((label) => label.trim());
  for (const [accent, pattern] of LABELS) {
    if (labels.some((label) => pattern.test(label))) return accent;
  }
  for (const [accent, pattern] of PREFIXES) {
    if (pattern.test(file)) return accent;
  }
  return 'other';
}

export function pickRecording(wikitext: string): Recording | null {
  const recordings = [...englishSection(wikitext).matchAll(AUDIO)].map(([, raw = '', params]) => {
    const file = raw.trim();
    return { file, accent: accentOf(file, params ?? '') };
  });
  return recordings.find((recording) => recording.accent === 'us') ?? recordings[0] ?? null;
}
