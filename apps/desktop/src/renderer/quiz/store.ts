import type {
  QuizAnswerResult,
  QuizQuestionView,
  QuizResult,
  QuizSummary,
  QuizView,
  RunQuizSummary,
  TriageWord,
} from '@melro/contracts';
import { create } from 'zustand';
import { api } from '../shared/api';

type Phase =
  'loading' | 'triage' | 'summary' | 'empty' | 'question' | 'final' | 'error' | 'run-summary';

interface QuizState {
  phase: Phase;
  sessionId: number;
  /** runId is set when the quiz window was opened with a run; null for per-session flow */
  runId: number | null;
  runQuizSummary: RunQuizSummary | null;
  triage: TriageWord[];
  triageIndex: number;
  triageKnown: Set<number>;
  summary: QuizSummary | null;
  excluded: Set<number>;
  preparing: boolean;
  quiz: QuizView | null;
  index: number;
  picked: string | null;
  result: QuizAnswerResult | null;
  final: QuizResult | null;
  load(sessionId: number, triage?: boolean): Promise<void>;
  /** Open the run-summary hub for the given runId */
  loadRun(runId: number): Promise<void>;
  knowWord(): void;
  skipWord(): void;
  backWord(): void;
  finishTriage(): Promise<void>;
  toggleWord(senseId: number): void;
  start(): Promise<void>;
  /** Start the full-run "Quiz do dia" with the given senseIds */
  startRunQuiz(senseIds: number[]): Promise<void>;
  /** Start a per-subsession quiz for sessionId with the given senseIds */
  startSubsessionQuiz(sessionId: number, senseIds: number[]): Promise<void>;
  answer(value: string): Promise<void>;
  next(): Promise<void>;
  reviewMistakes(): Promise<void>;
  receiveQuestion(quizId: number, question: QuizQuestionView): void;
  completeQuiz(quizId: number, total: number): void;
}

let writes: Promise<unknown> = Promise.resolve();
const write = (channel: 'vocab:mark-known' | 'vocab:unmark-known', lemma: string) => {
  writes = writes.then(() => api().invoke(channel, { lemma })).catch(() => undefined);
};

export const marksSaved = () => writes;

export function spokenWord(
  state: Pick<QuizState, 'phase' | 'triage' | 'triageIndex' | 'quiz' | 'index' | 'result'>,
): string | null {
  if (state.phase === 'triage') return state.triage[state.triageIndex]?.word ?? null;
  if (state.phase !== 'question') return null;
  const question = state.quiz?.questions[state.index];
  if (!question || question.type === 'match') return null;
  return state.result ? state.result.word : question.spoken;
}

interface Arrivals {
  questions: QuizQuestionView[];
  total: number | null;
}

const early = new Map<number, Arrivals>();

const withQuestions = (quiz: QuizView, questions: readonly QuizQuestionView[]): QuizView => {
  const known = new Set(quiz.questions.map(({ id }) => id));
  const fresh = questions.filter(({ id }) => !known.has(id));
  return fresh.length > 0 ? { ...quiz, questions: [...quiz.questions, ...fresh] } : quiz;
};

function withArrivals(quiz: QuizView): QuizView {
  const arrivals = early.get(quiz.quizId);
  [...early.keys()].filter((id) => id <= quiz.quizId).forEach((id) => early.delete(id));
  if (!arrivals) return quiz;
  const merged = withQuestions(quiz, arrivals.questions);
  return arrivals.total === null ? merged : { ...merged, total: arrivals.total };
}

function arrivalsOf(quizId: number): Arrivals {
  const arrivals = early.get(quizId) ?? { questions: [], total: null };
  early.set(quizId, arrivals);
  return arrivals;
}

export const useQuiz = create<QuizState>((set, get) => {
  async function summarize(sessionId: number) {
    const summary = await api().invoke('quiz:summary', { sessionId });
    if (summary.words.length === 0) {
      set({ phase: 'empty', sessionId, summary });
      return;
    }
    const excluded = new Set(
      summary.words.filter((word) => !word.selected).map((word) => word.senseId),
    );
    set({ phase: 'summary', sessionId, summary, excluded });
  }

  function advance() {
    const { triage, triageIndex } = get();
    if (triageIndex + 1 < triage.length) set({ triageIndex: triageIndex + 1 });
    else void get().finishTriage();
  }

  async function finish() {
    const { quiz, runId } = get();
    if (!quiz) return;
    const final = await api().invoke('quiz:finish', { quizId: quiz.quizId });
    // If we came from a run, return to the run-summary hub instead of staying on final
    if (runId !== null) {
      set({ final, phase: 'run-summary' });
    } else {
      set({ final, phase: 'final' });
    }
  }

  function showQuiz(quiz: QuizView) {
    set({
      quiz: withArrivals(quiz),
      index: 0,
      picked: null,
      result: null,
      final: null,
      phase: 'question',
      preparing: false,
    });
  }

  function current() {
    const { phase, triage, triageIndex } = get();
    return phase === 'triage' ? triage[triageIndex] : undefined;
  }

  return {
    phase: 'loading',
    sessionId: 0,
    runId: null,
    runQuizSummary: null,
    triage: [],
    triageIndex: 0,
    triageKnown: new Set(),
    summary: null,
    excluded: new Set(),
    preparing: false,
    quiz: null,
    index: 0,
    picked: null,
    result: null,
    final: null,

    async load(sessionId, triage = false) {
      try {
        if (triage) {
          const words = await api().invoke('quiz:triage', { sessionId });
          if (words.length > 0) {
            set({
              phase: 'triage',
              sessionId,
              triage: words,
              triageIndex: 0,
              triageKnown: new Set(),
            });
            return;
          }
        }
        await summarize(sessionId);
      } catch {
        set({ phase: 'error' });
      }
    },

    async loadRun(runId) {
      set({ phase: 'loading', runId });
      try {
        const runQuizSummary = await api().invoke('quiz:run-summary', { runId });
        set({ phase: 'run-summary', runId, runQuizSummary });
      } catch {
        set({ phase: 'error' });
      }
    },

    knowWord() {
      const word = current();
      if (!word) return;
      write('vocab:mark-known', word.word);
      set({ triageKnown: new Set(get().triageKnown).add(word.senseId) });
      advance();
    },

    skipWord() {
      if (current()) advance();
    },

    backWord() {
      const { triage, triageIndex, triageKnown } = get();
      const previous = triage[triageIndex - 1];
      if (!current() || !previous) return;
      const known = new Set(triageKnown);
      if (known.delete(previous.senseId)) write('vocab:unmark-known', previous.word);
      set({ triageIndex: triageIndex - 1, triageKnown: known });
    },

    async finishTriage() {
      const { phase, sessionId } = get();
      if (phase !== 'triage') return;
      set({ phase: 'loading' });
      try {
        await writes;
        await summarize(sessionId);
      } catch {
        set({ phase: 'error' });
      }
    },

    toggleWord(senseId) {
      const excluded = new Set(get().excluded);
      if (!excluded.delete(senseId)) excluded.add(senseId);
      set({ excluded });
    },

    async start() {
      const { summary, excluded, sessionId, preparing } = get();
      if (!summary || preparing) return;
      const senseIds = summary.words.map((word) => word.senseId).filter((id) => !excluded.has(id));
      if (senseIds.length === 0) return;
      set({ preparing: true });
      try {
        showQuiz(await api().invoke('quiz:get', { sessionId, senseIds }));
      } catch {
        set({ phase: 'error', preparing: false });
      }
    },

    async startRunQuiz(senseIds) {
      const { runId, preparing } = get();
      if (runId === null || preparing) return;
      set({ preparing: true });
      try {
        // Run triage for the whole run (may surface new unknown words)
        await api().invoke('quiz:run-triage', { runId });
        showQuiz(await api().invoke('quiz:run-get', { runId, senseIds }));
      } catch {
        set({ phase: 'error', preparing: false });
      }
    },

    async startSubsessionQuiz(sessionId, senseIds) {
      const { preparing } = get();
      if (preparing) return;
      set({ preparing: true });
      try {
        showQuiz(await api().invoke('quiz:get', { sessionId, senseIds }));
      } catch {
        set({ phase: 'error', preparing: false });
      }
    },

    async answer(value) {
      const { quiz, index, result } = get();
      const question = quiz?.questions[index];
      if (!question || result) return;
      set({ picked: value });
      const answered = await api().invoke('quiz:answer', {
        questionId: question.id,
        answer: value,
      });
      set({ result: answered });
    },

    async next() {
      const { quiz, index, result } = get();
      if (!quiz || !result) return;
      if (index + 1 < quiz.total) {
        set({ index: index + 1, picked: null, result: null });
        return;
      }
      await finish();
    },

    async reviewMistakes() {
      const { final } = get();
      if (!final) return;
      showQuiz(await api().invoke('quiz:review-mistakes', { quizId: final.quizId }));
    },

    receiveQuestion(quizId, question) {
      const { quiz } = get();
      if (quiz?.quizId !== quizId) {
        arrivalsOf(quizId).questions.push(question);
        return;
      }
      set({ quiz: withQuestions(quiz, [question]) });
    },

    completeQuiz(quizId, total) {
      const { quiz, index, phase } = get();
      if (quiz?.quizId !== quizId) {
        arrivalsOf(quizId).total = total;
        return;
      }
      set({ quiz: { ...quiz, total } });
      if (phase === 'question' && index >= total) void finish();
    },
  };
});
