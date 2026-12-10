import type {
  HistoryFilter,
  HistoryList,
  HistoryRun,
  HistoryScope,
  HistorySession,
  HistoryWord,
} from '@melro/contracts';
import {
  formatNextReview,
  formatSessionHeader,
  formatSessionMeta,
  sessionGroupLabel,
} from '@melro/core';
import { useState } from 'react';
import { audioFillText, type AudioFillState } from './audio';
import { SpeakButton } from '../shared/SpeakButton';
import { SpeakerIcon } from '../shared/SpeakerIcon';
import { TrafficLights } from '../shared/TrafficLights';

const COLUMNS = 'grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.5fr)_70px_90px_60px_120px] gap-3';

const FILTERS: { value: HistoryFilter; label: string }[] = [
  { value: 'all', label: 'Todas' },
  { value: 'saved', label: 'Salvas' },
  { value: 'wrong', label: 'Erradas' },
  { value: 'B1', label: 'B1' },
  { value: 'B2', label: 'B2' },
  { value: 'C1', label: 'C1' },
];

function NavItem({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex h-7 items-center justify-between rounded-[7px] px-2.5 text-left ${active ? 'bg-white/10' : 'hover:bg-white/5'}`}
    >
      <span>{label}</span>
      <span className="text-white/45">{count}</span>
    </button>
  );
}

function groupRuns(runs: HistoryRun[], now: number) {
  const groups = new Map<string, HistoryRun[]>();
  for (const run of runs) {
    const label = sessionGroupLabel(run.startedAt, now);
    groups.set(label, [...(groups.get(label) ?? []), run]);
  }
  return [...groups];
}

function formatRunMeta(run: HistoryRun): string {
  const count = run.subsessions.length;
  const contents = count === 1 ? '1 conteúdo' : `${count} conteúdos`;
  const words = run.wordCount === 1 ? '1 palavra nova' : `${run.wordCount} palavras novas`;
  return `${contents} · ${words}`;
}

function formatRunHeader(run: HistoryRun, now: number): string {
  const pad = (v: number) => String(v).padStart(2, '0');
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(run.startedAt).setHours(0, 0, 0, 0)) /
      86_400_000,
  );
  const dateStr =
    days <= 0
      ? 'Hoje'
      : days === 1
        ? 'Ontem'
        : new Date(run.startedAt).toLocaleDateString('pt-BR', {
            day: '2-digit',
            month: 'short',
          });
  const started = new Date(run.startedAt);
  const time = `${pad(started.getHours())}:${pad(started.getMinutes())}`;
  const quiz = run.quiz ? ` · quiz ${run.quiz.score}/${run.quiz.total}` : '';
  return `${dateStr}, ${time}${quiz}`;
}

function hitsText(word: HistoryWord) {
  return word.answered === 0 ? '—' : `${word.correct}/${word.answered}`;
}

function AudioFillControl({ state, onFill }: { state: AudioFillState; onFill?: () => void }) {
  if (state.kind === 'idle') {
    return (
      <button
        data-testid="audio-fill"
        onClick={onFill}
        className="box-border flex h-[30px] items-center gap-1.5 rounded-lg border border-white/12 px-3 font-medium text-white/80 hover:bg-white/6"
      >
        <SpeakerIcon size={14} />
        {audioFillText(state)}
      </button>
    );
  }
  return (
    <span
      role="status"
      data-testid="audio-fill"
      className="flex h-[30px] items-center gap-2 px-1 text-[12.5px] text-white/60 tabular-nums"
    >
      {state.kind === 'running' && (
        <span className="h-1 w-14 overflow-hidden rounded-full bg-white/10">
          <span
            className="block h-full rounded-full bg-accent"
            style={{ width: `${(state.done / Math.max(state.total, 1)) * 100}%` }}
          />
        </span>
      )}
      {audioFillText(state)}
    </span>
  );
}

const SCOPE_TITLES = {
  all: 'Todas as palavras',
  saved: 'Salvas',
  due: 'Para revisar hoje',
  run: 'Corrida',
};

/** Finds the HistoryRun that owns a given scope (run or session). */
function findSelectedRun(runs: HistoryRun[], scope: HistoryScope): HistoryRun | undefined {
  if (scope.kind === 'run') return runs.find((r) => r.id === scope.runId);
  if (scope.kind === 'session')
    return runs.find((r) => r.subsessions.some((s) => s.id === scope.sessionId));
  return undefined;
}

function findSelectedSubsession(
  run: HistoryRun | undefined,
  scope: HistoryScope,
): HistorySession | undefined {
  if (scope.kind !== 'session' || !run) return undefined;
  return run.subsessions.find((s) => s.id === scope.sessionId);
}

export interface HistoryViewProps {
  list: HistoryList;
  scope: HistoryScope;
  filter: HistoryFilter;
  search: string;
  words: HistoryWord[];
  total: number;
  now: number;
  onScope?: (scope: HistoryScope) => void;
  onFilter?: (filter: HistoryFilter) => void;
  onSearch?: (search: string) => void;
  onRetake?: (sessionId: number) => void;
  onRetakeRun?: (runId: number) => void;
  audio?: AudioFillState;
  onFill?: () => void;
}

export function HistoryView(props: HistoryViewProps) {
  const { list, scope, filter, search, words, total, now } = props;

  // Track which run IDs are expanded in the sidebar
  const [expandedRuns, setExpandedRuns] = useState<ReadonlySet<number>>(() => {
    const run = findSelectedRun(list.runs, scope);
    return run ? new Set([run.id]) : new Set();
  });

  const selectedRun = findSelectedRun(list.runs, scope);
  const selectedSubsession = findSelectedSubsession(selectedRun, scope);

  const toggleExpand = (runId: number) => {
    setExpandedRuns((prev) => {
      const next = new Set(prev);
      if (next.has(runId)) {
        next.delete(runId);
      } else {
        next.add(runId);
      }
      return next;
    });
  };

  // Derive the content area title
  let mainTitle: string;
  let mainSubtitle: string;
  if (selectedSubsession) {
    mainTitle = selectedSubsession.title;
    mainSubtitle = formatSessionHeader(selectedSubsession, now);
  } else if (scope.kind === 'run' && selectedRun) {
    mainTitle = formatRunHeader(selectedRun, now);
    mainSubtitle = formatRunMeta(selectedRun);
  } else if (scope.kind === 'run') {
    mainTitle = SCOPE_TITLES.run;
    mainSubtitle = `${total} ${total === 1 ? 'palavra' : 'palavras'}`;
  } else {
    mainTitle = scope.kind === 'session' ? '' : SCOPE_TITLES[scope.kind];
    mainSubtitle = `${total} ${total === 1 ? 'palavra' : 'palavras'}`;
  }

  return (
    <div className="flex h-full bg-surface text-[13px] text-white">
      {/* Left sidebar */}
      <div className="flex w-[250px] flex-none flex-col overflow-y-auto border-r border-white/7 bg-white/3.5">
        <div className="drag flex h-[38px] flex-none items-center px-3.5">
          <TrafficLights />
        </div>
        <div className="flex flex-col gap-0.5 px-2.5 py-1.5">
          <NavItem
            label="Todas as palavras"
            count={list.counts.all}
            active={scope.kind === 'all'}
            onClick={() => props.onScope?.({ kind: 'all' })}
          />
          <NavItem
            label="Salvas"
            count={list.counts.saved}
            active={scope.kind === 'saved'}
            onClick={() => props.onScope?.({ kind: 'saved' })}
          />
          <NavItem
            label="Para revisar hoje"
            count={list.counts.dueToday}
            active={scope.kind === 'due'}
            onClick={() => props.onScope?.({ kind: 'due' })}
          />
        </div>
        {groupRuns(list.runs, now).map(([label, runs]) => (
          <div key={label} className="flex flex-col gap-0.5 px-2.5 pt-2.5 pb-0.5">
            <span className="px-2.5 pb-1 text-[11px] font-semibold text-white/40">{label}</span>
            {runs.map((run) => {
              const isExpanded = expandedRuns.has(run.id);
              const isRunActive = scope.kind === 'run' && scope.runId === run.id;
              return (
                <div key={run.id} className="flex flex-col gap-0.5">
                  <button
                    onClick={() => {
                      toggleExpand(run.id);
                      props.onScope?.({ kind: 'run', runId: run.id });
                    }}
                    className={`flex flex-col gap-px rounded-[7px] px-2.5 py-[7px] text-left ${
                      isRunActive ? 'bg-white/10' : 'hover:bg-white/5'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 font-medium">
                      <span
                        className={`text-[9px] transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                      >
                        ▶
                      </span>
                      <span className="truncate">
                        {new Date(run.startedAt).toLocaleDateString('pt-BR', {
                          day: '2-digit',
                          month: 'short',
                        })}
                      </span>
                    </span>
                    <span className="pl-[17px] text-[11.5px] text-white/50">
                      {formatRunMeta(run)}
                    </span>
                  </button>
                  {isExpanded &&
                    run.subsessions.map((subsession) => {
                      const isSubActive =
                        scope.kind === 'session' && scope.sessionId === subsession.id;
                      return (
                        <button
                          key={subsession.id}
                          onClick={() =>
                            props.onScope?.({ kind: 'session', sessionId: subsession.id })
                          }
                          className={`ml-4 flex flex-col gap-px rounded-[7px] px-2.5 py-[6px] text-left ${
                            isSubActive ? 'bg-white/10' : 'hover:bg-white/5'
                          }`}
                        >
                          <span className="truncate text-[12px] font-medium">
                            {subsession.title}
                          </span>
                          <span className="text-[11px] text-white/50">
                            {formatSessionMeta(subsession)}
                          </span>
                        </button>
                      );
                    })}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {/* Main content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-end gap-4 px-7 pt-[22px] pb-4">
          <div className="flex flex-1 flex-col gap-1">
            <span className="text-[22px] font-semibold tracking-[-0.2px]">{mainTitle}</span>
            <span className="text-white/55">{mainSubtitle}</span>
          </div>
          <div className="flex items-center gap-2">
            {props.audio && words.length > 0 && (
              <AudioFillControl state={props.audio} onFill={props.onFill} />
            )}
            {selectedSubsession && (
              <button
                onClick={() => props.onRetake?.(selectedSubsession.id)}
                className="flex h-[30px] items-center rounded-lg bg-white/10 px-3.5 font-medium hover:bg-white/16"
              >
                Refazer quiz
              </button>
            )}
            {scope.kind === 'run' && selectedRun && (
              <button
                onClick={() => props.onRetakeRun?.(selectedRun.id)}
                className="flex h-[30px] items-center rounded-lg bg-white/10 px-3.5 font-medium hover:bg-white/16"
              >
                Quiz do dia
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 px-7 pb-3.5">
          <input
            aria-label="Buscar palavra ou tradução"
            value={search}
            onChange={(event) => props.onSearch?.(event.target.value)}
            placeholder="Buscar palavra ou tradução"
            className="h-7 w-[220px] rounded-[7px] border border-white/10 bg-white/6 px-2.5 text-[13px] outline-none placeholder:text-white/40"
          />
          {FILTERS.map((item) => (
            <button
              key={item.value}
              onClick={() => props.onFilter?.(item.value)}
              className={`flex h-[26px] items-center rounded-full border border-white/10 px-[11px] text-[12px] font-medium ${
                item.value === filter ? 'bg-white/90 text-ink' : 'text-white/75'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-7">
          <div
            className={`${COLUMNS} border-b border-white/8 px-2.5 py-2 text-[11.5px] font-semibold text-white/45`}
          >
            <span>Palavra</span>
            <span>Tradução</span>
            <span className="text-right">Apareceu</span>
            <span className="text-right">Acertos</span>
            <span>Nível</span>
            <span>Próxima revisão</span>
          </div>
          {words.map((word, index) => (
            <div
              key={word.senseId}
              data-testid={`history-row-${word.lemma}`}
              className={`${COLUMNS} group h-[38px] items-center rounded-[7px] px-2.5 ${index % 2 ? '' : 'bg-white/2.5'}`}
            >
              <span className="flex items-center gap-1.5 font-semibold">
                {word.lemma}
                <span className="text-[10px] text-white/50">{word.saved ? '★' : ''}</span>
                <SpeakButton
                  lemma={word.lemma}
                  size={13}
                  className="-my-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                />
              </span>
              <span className="truncate text-accent">{word.translation}</span>
              <span className="text-right text-white/70 tabular-nums">×{word.seen}</span>
              <span
                className={`text-right tabular-nums ${word.answered > 0 && word.correct === 0 ? 'text-bad' : 'text-white/70'}`}
              >
                {hitsText(word)}
              </span>
              <span className="text-[12px] text-white/55">{word.cefr}</span>
              <span className="text-white/70">{formatNextReview(word.dueAt, now)}</span>
            </div>
          ))}
          {words.length === 0 && (
            <div className="py-10 text-center text-white/45">
              {list.runs.length === 0
                ? 'Ainda não há sessões. Comece uma pela barra de menus.'
                : 'Nenhuma palavra encontrada.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
