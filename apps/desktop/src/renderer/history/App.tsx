import type { HistoryFilter, HistoryList, HistoryScope, HistoryWords } from '@melro/contracts';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../shared/api';
import { audioFillState, listKey, type AudioFill } from './audio';
import { HistoryView } from './HistoryView';

const PAGE_SIZE = 500;
const EMPTY_LIST: HistoryList = {
  runs: [],
  counts: { all: 0, saved: 0, dueToday: 0 },
};

export function App() {
  const [list, setList] = useState<HistoryList>(EMPTY_LIST);
  const [now, setNow] = useState(0);
  const [scope, setScope] = useState<HistoryScope | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [search, setSearch] = useState('');
  const [words, setWords] = useState<HistoryWords>({ rows: [], total: 0 });
  const [fill, setFill] = useState<AudioFill | null>(null);

  const apply = useCallback((next: HistoryList) => {
    setList(next);
    setNow(Date.now());
    setScope((current) => {
      if (current) return current;
      const latestRun = next.runs[0];
      return latestRun ? { kind: 'run', runId: latestRun.id } : { kind: 'all' };
    });
  }, []);

  useEffect(() => {
    const load = () => void api().invoke('history:list').then(apply);
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [apply]);

  useEffect(() => {
    if (!scope) return;
    let cancelled = false;
    void api()
      .invoke('history:words', { scope, filter, search, limit: PAGE_SIZE, offset: 0 })
      .then((next) => {
        if (!cancelled) setWords(next);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, filter, search, list]);

  useEffect(
    () =>
      api().on('pronunciation:progress', (progress) =>
        setFill((current) => current && { ...current, progress }),
      ),
    [],
  );

  const audio = scope ? audioFillState(fill, listKey({ scope, filter, search })) : null;
  const finished = audio?.kind === 'done';

  useEffect(() => {
    if (!finished) return;
    const timer = setTimeout(() => setFill(null), 4_000);
    return () => clearTimeout(timer);
  }, [finished]);

  if (!scope || !audio) return <div className="h-full bg-surface" />;

  const startFill = () => {
    const open = { scope, filter, search };
    void api()
      .invoke('pronunciation:fill', open)
      .then((progress) => setFill({ key: listKey(open), progress }));
  };

  return (
    <HistoryView
      list={list}
      scope={scope}
      filter={filter}
      search={search}
      words={words.rows}
      total={words.total}
      now={now}
      onScope={setScope}
      onFilter={setFilter}
      onSearch={setSearch}
      onRetake={(sessionId) => void api().invoke('quiz:open', { sessionId })}
      onRetakeRun={(runId) => void api().invoke('quiz:open', { runId })}
      audio={audio}
      onFill={startFill}
    />
  );
}
