import type { Accent } from '@legendary/contracts';
import { playPronunciation, usePronunciation, usePronunciations } from './pronunciation';

const LABELS: Record<Accent, string> = {
  us: 'Pronúncia americana',
  uk: 'Pronúncia britânica',
  au: 'Pronúncia australiana',
  other: 'Pronúncia',
};

export function SpeakButton({
  lemma,
  size = 16,
  className = '',
}: {
  lemma: string;
  size?: number;
  className?: string;
}) {
  const accent = usePronunciation(lemma);
  const playing = usePronunciations((state) => state.playing === lemma);
  if (!accent) return null;
  return (
    <button
      type="button"
      aria-label={`Ouvir ${lemma}`}
      title={`${LABELS[accent]} · Wikimedia Commons`}
      data-testid={`speak-${lemma}`}
      data-playing={playing}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        playPronunciation(lemma);
      }}
      className={`inline-flex flex-none cursor-default items-center justify-center rounded-md align-middle transition-colors ${
        playing ? 'text-accent' : 'text-white/55 hover:text-white'
      } ${className}`}
      style={{ width: size + 8, height: size + 8 }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M11 5 6 9H3v6h3l5 4V5Z" fill="currentColor" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7" />
        <path d="M18.5 5.5a9 9 0 0 1 0 13" />
      </svg>
    </button>
  );
}
