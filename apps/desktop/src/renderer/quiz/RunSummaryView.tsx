import type { RunQuizSummary, RunSubsession } from '@melro/contracts';
import { formatElapsed, sourceLabel } from '@melro/core';
import { TrafficLights } from '../shared/TrafficLights';

export interface RunSummaryViewProps {
  summary: RunQuizSummary;
  excluded: ReadonlySet<number>;
  preparing?: boolean;
  onDayQuiz: () => void;
  onSubsessionQuiz: (sessionId: number) => void;
  onClose: () => void;
}

function SubsessionRow({ subsession, onQuiz }: { subsession: RunSubsession; onQuiz: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-[10px] border border-white/8 bg-white/5 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-semibold">{subsession.title}</span>
        <span className="text-[12px] text-white/55">
          {sourceLabel(subsession.source as Parameters<typeof sourceLabel>[0])} ·{' '}
          {formatElapsed(subsession.durationMs)} · {subsession.newWords}{' '}
          {subsession.newWords === 1 ? 'palavra nova' : 'palavras novas'}
        </span>
      </div>
      <button
        onClick={onQuiz}
        className="flex h-[30px] flex-none items-center rounded-[8px] bg-white/10 px-3.5 text-[12px] font-medium hover:bg-white/16"
      >
        Quiz
      </button>
    </div>
  );
}

export function RunSummaryView({
  summary,
  excluded,
  preparing,
  onDayQuiz,
  onSubsessionQuiz,
  onClose,
}: RunSummaryViewProps) {
  const selected = summary.words.filter((word) => !excluded.has(word.senseId)).length;
  const runDate = new Date(summary.startedAt).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="flex h-full flex-col bg-surface text-[13px] text-white">
      <div className="drag flex h-[38px] flex-none items-center px-3.5">
        <TrafficLights />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-[22px] px-9 pt-2.5">
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-semibold tracking-[0.6px] text-white/45 uppercase">
            Corrida encerrada
          </span>
          <span className="text-[26px] font-semibold tracking-[-0.3px]">{runDate}</span>
          <span className="text-white/60">
            {formatElapsed(summary.durationMs)} assistidos · {summary.newWords}{' '}
            {summary.newWords === 1 ? 'palavra nova' : 'palavras novas'} ·{' '}
            {summary.subsessions.length}{' '}
            {summary.subsessions.length === 1 ? 'conteúdo' : 'conteúdos'}
          </span>
        </div>

        <div className="flex items-baseline justify-between">
          <span className="font-semibold">Conteúdos desta corrida</span>
          <span className="text-[12px] text-white/50">{selected} palavras selecionadas</span>
        </div>

        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
          {summary.subsessions.map((subsession) => (
            <SubsessionRow
              key={subsession.sessionId}
              subsession={subsession}
              onQuiz={() => onSubsessionQuiz(subsession.sessionId)}
            />
          ))}
        </div>
      </div>

      <div className="flex flex-none items-center justify-end gap-2.5 px-9 pt-[18px] pb-6">
        <span className="text-[12px] text-white/45">
          {preparing ? 'Preparando as questões…' : `${selected} palavras no quiz do dia`}
        </span>
        <button
          onClick={onClose}
          className="flex h-[34px] items-center gap-2 rounded-[9px] bg-white/10 px-4 font-medium"
        >
          Agora não <span className="text-[11px] opacity-55">esc</span>
        </button>
        <button
          disabled={selected === 0 || preparing}
          onClick={onDayQuiz}
          className="flex h-[34px] items-center gap-2 rounded-[9px] bg-white px-[18px] font-semibold text-ink disabled:opacity-40"
        >
          Quiz do dia <span className="text-[11px] opacity-55">↵</span>
        </button>
      </div>
    </div>
  );
}
