import type { FoundRecording, PronunciationClient } from './client';

const RATE = 8_000;

export const E2E_MISSING_PRONUNCIATIONS = ['grumble'];

export function silentWav(seconds: number): Uint8Array {
  const samples = Math.round(RATE * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(RATE, 24);
  buffer.writeUInt32LE(RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return new Uint8Array(buffer);
}

export class FakePronunciationClient implements PronunciationClient {
  constructor(private readonly missing: readonly string[]) {}

  async lookup(lemmas: string[]): Promise<Map<string, FoundRecording | null>> {
    return new Map(
      lemmas.map((lemma): [string, FoundRecording | null] => [
        lemma,
        this.missing.includes(lemma)
          ? null
          : {
              url: `fake://${encodeURIComponent(lemma)}`,
              title: `File:En-us-${lemma}.wav`,
              accent: 'us',
              mime: 'audio/wav',
              size: 0,
            },
      ]),
    );
  }

  async download(): Promise<Uint8Array> {
    return silentWav(1.5);
  }
}
