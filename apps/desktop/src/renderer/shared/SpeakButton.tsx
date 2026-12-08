import type { Accent } from '@legendary/contracts';
import { playPronunciation, usePronunciation, usePronunciations } from './pronunciation';
import { SpeakerIcon } from './SpeakerIcon';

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
      <SpeakerIcon size={size} />
    </button>
  );
}
