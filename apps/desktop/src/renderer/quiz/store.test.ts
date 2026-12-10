import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  QuizQuestionView,
  QuizResult,
  QuizSummary,
  QuizView,
  RunQuizSummary,
} from '@melro/contracts';
import { spokenWord, useQuiz } from './store';

const question = (id: number): QuizQuestionView => ({
  id,
  type: 'mc_en_pt',
  prompt: `Questão ${id}`,
  options: ['a', 'b'],
  matchWords: null,
  context: null,
  spoken: null,
});

const summary: QuizSummary = {
  sessionId: 1,
  title: 'Northbound',
  durationMs: 0,
  newWords: 3,
  savedWords: 0,
  maxQuestions: 10,
  words: [{ senseId: 1, word: 'reckon', translation: 'achar', selected: true }],
};

const runSummary: RunQuizSummary = {
  runId: 1,
  title: 'Corrida de 10/12/2026',
  startedAt: 1733788800000,
  durationMs: 90 * 60_000,
  newWords: 10,
  maxQuestions: 10,
  words: [
    { senseId: 7, word: 'reckon', translation: 'achar', selected: true },
    { senseId: 8, word: 'grumpy', translation: 'mal-humorado', selected: true },
  ],
  subsessions: [
    {
      sessionId: 10,
      title: 'Northbound · T1E3',
      source: 'netflix',
      durationMs: 42 * 60_000,
      newWords: 5,
    },
    {
      sessionId: 11,
      title: 'How tides actually work',
      source: 'youtube',
      durationMs: 14 * 60_000,
      newWords: 5,
    },
  ],
};

const final: QuizResult = { quizId: 7, sessionId: 1, score: 1, total: 1, mistakes: [] };

let reply: QuizView;
const invoke = vi.fn(async (channel: string) => {
  if (channel === 'quiz:summary') return summary;
  if (channel === 'quiz:triage') return [];
  if (channel === 'quiz:run-summary') return runSummary;
  if (channel === 'quiz:run-triage') return [];
  if (channel === 'quiz:get') return reply;
  if (channel === 'quiz:run-get') return reply;
  if (channel === 'quiz:answer') return { correct: true };
  if (channel === 'quiz:finish') return final;
  return undefined;
});

const state = () => useQuiz.getState();

async function startQuiz(view: QuizView) {
  reply = view;
  await state().load(1);
  await state().start();
}

beforeEach(() => {
  invoke.mockClear();
  vi.stubGlobal('window', { melro: { invoke, on: () => () => undefined } });
  useQuiz.setState({
    quiz: null,
    index: 0,
    result: null,
    final: null,
    preparing: false,
    runId: null,
    runQuizSummary: null,
    phase: 'loading',
  });
});

describe('quiz arriving in parts', () => {
  it('adds the questions that arrive after the first one, once each', async () => {
    await startQuiz({ quizId: 1, questions: [question(1)], total: 3 });
    state().receiveQuestion(1, question(2));
    state().receiveQuestion(1, question(2));
    expect(state().quiz?.questions.map(({ id }) => id)).toEqual([1, 2]);
  });

  it('keeps questions that arrive before the quiz itself', async () => {
    state().receiveQuestion(2, question(5));
    state().completeQuiz(2, 2);
    await startQuiz({ quizId: 2, questions: [question(4)], total: 3 });
    expect(state().quiz).toMatchObject({ total: 2 });
    expect(state().quiz?.questions.map(({ id }) => id)).toEqual([4, 5]);
  });

  it('ignores the questions of another quiz', async () => {
    await startQuiz({ quizId: 3, questions: [question(1)], total: 2 });
    state().receiveQuestion(99, question(8));
    expect(state().quiz?.questions).toHaveLength(1);
  });

  it('moves on to a question that has not arrived yet, counting the planned total', async () => {
    await startQuiz({ quizId: 4, questions: [question(1)], total: 3 });
    await state().answer('a');
    await state().next();
    expect(state()).toMatchObject({ index: 1, phase: 'question' });
    expect(invoke).not.toHaveBeenCalledWith('quiz:finish', expect.anything());
  });

  it('finishes when the quiz ends shorter than planned while the person waits', async () => {
    await startQuiz({ quizId: 5, questions: [question(1)], total: 3 });
    await state().answer('a');
    await state().next();
    state().completeQuiz(5, 1);
    await vi.waitFor(() => expect(state().phase).toBe('final'));
  });
});

describe('spokenWord', () => {
  const answered = {
    correct: true,
    correctAnswer: 'a',
    word: 'reckon',
    translation: 'achar',
    explanation: '',
    matchResults: null,
  };

  it('plays the word being triaged', () => {
    useQuiz.setState({
      phase: 'triage',
      triageIndex: 1,
      triage: [
        { senseId: 1, word: 'wary', pos: 'adj', cefr: 'B2', translation: 't', sentence: '' },
        { senseId: 2, word: 'knack', pos: 'noun', cefr: 'C1', translation: 't', sentence: '' },
      ],
    });
    expect(spokenWord(state())).toBe('knack');
  });

  it('plays the word written in a question, and the word of the answer after it', async () => {
    await startQuiz({
      quizId: 9,
      questions: [
        { ...question(1), spoken: 'wary' },
        { ...question(2), type: 'cloze' },
      ],
      total: 2,
    });
    expect(spokenWord(state())).toBe('wary');
    useQuiz.setState({ index: 1 });
    expect(spokenWord(state())).toBeNull();
    useQuiz.setState({ result: answered });
    expect(spokenWord(state())).toBe('reckon');
  });

  it('plays nothing in a match or out of the questions', async () => {
    await startQuiz({
      quizId: 10,
      questions: [{ ...question(1), type: 'match', matchWords: ['a', 'b'] }],
      total: 1,
    });
    useQuiz.setState({ result: answered });
    expect(spokenWord(state())).toBeNull();
    useQuiz.setState({ phase: 'summary' });
    expect(spokenWord(state())).toBeNull();
  });
});

describe('run quiz flow', () => {
  it('loadRun fetches run-summary and shows run-summary phase', async () => {
    await state().loadRun(1);
    expect(invoke).toHaveBeenCalledWith('quiz:run-summary', { runId: 1 });
    expect(state().phase).toBe('run-summary');
    expect(state().runId).toBe(1);
    expect(state().runQuizSummary).toMatchObject({ runId: 1, title: 'Corrida de 10/12/2026' });
  });

  it('startRunQuiz calls quiz:run-triage then quiz:run-get with the given senseIds', async () => {
    reply = { quizId: 20, questions: [question(1)], total: 1 };
    await state().loadRun(1);
    await state().startRunQuiz([7, 8]);
    expect(invoke).toHaveBeenCalledWith('quiz:run-triage', { runId: 1 });
    expect(invoke).toHaveBeenCalledWith('quiz:run-get', { runId: 1, senseIds: [7, 8] });
    expect(state().phase).toBe('question');
  });

  it('subsession quiz from the hub runs the per-session flow (triage then get) while keeping runId', async () => {
    // From the run hub a subsession quiz uses the existing per-session flow via load(sid, true):
    // quiz:triage first, then quiz:get through the summary/start path. runId stays set so finish
    // routes the result back to the run context.
    reply = { quizId: 21, questions: [question(1)], total: 1 };
    await state().loadRun(1);
    await state().load(10, true); // triage returns [] -> summarize -> summary phase
    expect(invoke).toHaveBeenCalledWith('quiz:triage', { sessionId: 10 });
    await state().start();
    expect(invoke).toHaveBeenCalledWith('quiz:get', { sessionId: 10, senseIds: [1] });
    expect(state().phase).toBe('question');
    expect(state().runId).toBe(1);
  });

  it('finishing a run quiz shows FinalView with the score and offers no review path', async () => {
    reply = { quizId: 22, questions: [question(1)], total: 1 };
    await state().loadRun(1);
    await state().startRunQuiz([7]);
    await state().answer('a');
    await state().next();
    // (a) the score is visible: FinalView renders on phase 'final' with state.final populated
    expect(state().phase).toBe('final');
    expect(state().final).toMatchObject({ quizId: 7, score: 1 });
    // (b) runId is still set, so App hides the throwing reviewMistakes action for run quizzes
    expect(state().runId).toBe(1);
  });

  it('backToRunSummary returns to the hub and clears the finished quiz', async () => {
    reply = { quizId: 23, questions: [question(1)], total: 1 };
    await state().loadRun(1);
    await state().startRunQuiz([7]);
    await state().answer('a');
    await state().next();
    state().backToRunSummary();
    expect(state().phase).toBe('run-summary');
    expect(state().final).toBeNull();
    expect(state().quiz).toBeNull();
    expect(state().runQuizSummary).toMatchObject({ runId: 1 });
  });
});
