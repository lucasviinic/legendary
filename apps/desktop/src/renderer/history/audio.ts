import type { PronunciationFill, PronunciationProgress } from '@legendary/contracts';

export type AudioFillState =
  | { kind: 'idle' }
  | { kind: 'running'; total: number; done: number; waiting: boolean }
  | { kind: 'done' };

export interface AudioFill {
  key: string;
  progress: PronunciationProgress;
}

export const listKey = ({ scope, filter, search }: PronunciationFill) =>
  JSON.stringify([scope, filter, search]);

export function audioFillState(fill: AudioFill | null, key: string): AudioFillState {
  if (!fill || fill.key !== key) return { kind: 'idle' };
  const { total, done, waiting } = fill.progress;
  return done >= total ? { kind: 'done' } : { kind: 'running', total, done, waiting };
}

const count = (value: number) => value.toLocaleString('pt-BR');

export function audioFillText(state: AudioFillState): string {
  if (state.kind === 'idle') return 'Baixar áudios';
  if (state.kind === 'done') return 'Áudios prontos';
  const text = `Áudios: ${count(state.done)} de ${count(state.total)}`;
  return state.waiting ? `${text} · aguardando o Wikimedia` : text;
}
