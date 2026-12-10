import { z } from 'zod';
import {
  QuizQuestionDraftSchema,
  type QuizAnswerResult,
  type QuizMistake,
  type QuestionType,
  type QuizQuestionDraft,
  type QuizQuestionView,
  type QuizResult,
  type QuizSummary,
  type QuizView,
  type RunQuizSummary,
  type TriageWord,
} from '@melro/contracts';
import {
  answerQuality,
  buildFallbackQuiz,
  formatElapsed,
  gradeAnswer,
  nextReview,
  sanitizeDraft,
  selectWords,
  type FallbackWord,
  type Shuffle,
} from '@melro/core';
import type { LLMProvider } from '../ai/types';
import type { Repositories } from '../db/repositories';
import type { QuizQuestionRow } from '../db/repositories/quizzes';
import type { WordSense } from '../db/repositories/senses';
import type { SettingsService } from './settings';

const SUMMARY_WORDS = 12;
const SPOKEN = new Set<QuestionType>(['mc_en_pt', 'context_sense', 'true_false']);

const StoredQuestionSchema = QuizQuestionDraftSchema.extend({
  context: z.string().nullable(),
  pairSenses: z.record(z.string(), z.number()).nullable(),
});
type StoredQuestion = z.infer<typeof StoredQuestionSchema>;

export interface QuizEmitter {
  question(quizId: number, question: QuizQuestionView): void;
  complete(quizId: number, total: number): void;
}

export interface QuizDeps {
  repos: Repositories;
  getProvider: () => LLMProvider | null;
  now: () => number;
  shuffle: Shuffle;
  settings: Pick<SettingsService, 'get'>;
  emit: QuizEmitter;
}

type SessionInfo = { id: number; title: string; startedAt: number };
type MergedWord = { senseId: number; count: number; contextSentence: string; firstSeenAt: number };

export class QuizService {
  constructor(private readonly deps: QuizDeps) {}

  summary(sessionId: number): QuizSummary {
    const { repos } = this.deps;
    const session = repos.sessions.byId(sessionId);
    if (!session) throw new Error(`Sessão ${sessionId} não encontrada.`);

    const known = repos.known.all();
    const wrong = repos.quizzes.wrongCounts();
    const sessionWords = repos.sessionWords.listForSession(sessionId);
    const senses = new Map(
      repos.senses
        .byIds(sessionWords.map((word) => word.senseId))
        .map((sense) => [sense.id, sense]),
    );
    const isNew = (sense: WordSense | undefined) => sense !== undefined && !known.has(sense.lemma);

    const selectable = sessionWords
      .filter((word) => isNew(senses.get(word.senseId)))
      .map((word) => ({
        senseId: word.senseId,
        count: word.count,
        wrongBefore: wrong.get(word.senseId) ?? 0,
      }));
    const due = repos.reviews.dueSenseIds(this.deps.now());
    repos.senses.byIds(due).forEach((sense) => senses.set(sense.id, sense));
    const dueNew = due.filter((id) => isNew(senses.get(id)));

    const maxQuestions = this.maxQuestions();
    const shown = Math.max(SUMMARY_WORDS, maxQuestions);
    const words = selectWords(selectable, dueNew, { questions: maxQuestions, limit: shown }).map(
      (senseId, index) => {
        const sense = senses.get(senseId)!;
        return {
          senseId,
          word: sense.lemma,
          translation: sense.translation,
          selected: index < maxQuestions,
        };
      },
    );

    return {
      sessionId,
      title: session.title,
      durationMs: session.endedAt === null ? 0 : session.endedAt - session.startedAt,
      newWords: sessionWords.filter((word) => isNew(senses.get(word.senseId))).length,
      savedWords: repos.saved.countForSession(sessionId),
      maxQuestions,
      words,
    };
  }

  triage(sessionId: number): TriageWord[] {
    const { repos } = this.deps;
    const known = repos.known.all();
    const sessionWords = repos.sessionWords
      .listForSession(sessionId)
      .sort((a, b) => a.firstSeenAt - b.firstSeenAt);
    const senses = new Map(
      repos.senses
        .byIds(sessionWords.map((word) => word.senseId))
        .map((sense) => [sense.id, sense]),
    );
    const saved = new Set(
      sessionWords
        .filter((word) => repos.saved.isSaved(word.senseId))
        .map((word) => senses.get(word.senseId)?.lemma),
    );

    const words = new Map<string, TriageWord>();
    for (const { senseId, contextSentence } of sessionWords) {
      const sense = senses.get(senseId);
      if (!sense || words.has(sense.lemma) || known.has(sense.lemma) || saved.has(sense.lemma)) {
        continue;
      }
      words.set(sense.lemma, {
        senseId,
        word: sense.lemma,
        pos: sense.pos,
        cefr: sense.cefr as TriageWord['cefr'],
        translation: sense.translation,
        sentence: contextSentence,
      });
    }
    return [...words.values()];
  }

  triageForRun(runId: number): TriageWord[] {
    const { repos } = this.deps;
    const known = repos.known.all();

    const merged = this.mergedWordsForRun(runId);
    const allSenseIds = merged.map((word) => word.senseId);
    const senses = new Map(repos.senses.byIds(allSenseIds).map((sense) => [sense.id, sense]));
    const saved = new Set(
      allSenseIds.filter((id) => repos.saved.isSaved(id)).map((id) => senses.get(id)?.lemma),
    );

    // Sort by firstSeenAt ascending (order of first appearance across the run)
    const sortedWords = [...merged].sort((a, b) => a.firstSeenAt - b.firstSeenAt);

    const result = new Map<string, TriageWord>();
    for (const word of sortedWords) {
      const sense = senses.get(word.senseId);
      if (!sense || result.has(sense.lemma) || known.has(sense.lemma) || saved.has(sense.lemma)) {
        continue;
      }
      result.set(sense.lemma, {
        senseId: word.senseId,
        word: sense.lemma,
        pos: sense.pos,
        cefr: sense.cefr as TriageWord['cefr'],
        translation: sense.translation,
        sentence: word.contextSentence,
      });
    }
    return [...result.values()];
  }

  summaryForRun(runId: number): RunQuizSummary {
    const { repos } = this.deps;
    const run = repos.runs.byId(runId);
    if (!run) throw new Error(`Corrida ${runId} não encontrada.`);

    const known = repos.known.all();
    const wrong = repos.quizzes.wrongCounts();

    const merged = this.mergedWordsForRun(runId);
    const allSenseIds = merged.map((w) => w.senseId);
    const senses = new Map(repos.senses.byIds(allSenseIds).map((sense) => [sense.id, sense]));
    const isNew = (senseId: number) => {
      const sense = senses.get(senseId);
      return sense !== undefined && !known.has(sense.lemma);
    };

    const selectable = merged
      .filter((word) => isNew(word.senseId))
      .map((word) => ({
        senseId: word.senseId,
        count: word.count,
        wrongBefore: wrong.get(word.senseId) ?? 0,
      }));
    const due = repos.reviews.dueSenseIds(this.deps.now());
    repos.senses.byIds(due).forEach((sense) => senses.set(sense.id, sense));
    const dueNew = due.filter((id) => isNew(id));

    const maxQuestions = this.maxQuestions();
    const shown = Math.max(SUMMARY_WORDS, maxQuestions);
    const words = selectWords(selectable, dueNew, { questions: maxQuestions, limit: shown }).map(
      (senseId, index) => {
        const sense = senses.get(senseId)!;
        return {
          senseId,
          word: sense.lemma,
          translation: sense.translation,
          selected: index < maxQuestions,
        };
      },
    );

    const durationMs = run.endedAt === null ? 0 : run.endedAt - run.startedAt;
    const runDate = new Date(run.startedAt).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });

    const subsessionRows = repos.sessions.listForRun(runId);
    const subsessions = subsessionRows.map((session) => {
      const sessionWords = repos.sessionWords.listForSession(session.id);
      const sessionSenseIds = sessionWords.map((w) => w.senseId);
      const sessionSenses = new Map(
        repos.senses.byIds(sessionSenseIds).map((sense) => [sense.id, sense]),
      );
      const newWordsForSession = sessionWords.filter((w) => {
        const sense = sessionSenses.get(w.senseId);
        return sense !== undefined && !known.has(sense.lemma);
      }).length;
      return {
        sessionId: session.id,
        title: session.title,
        source: session.source,
        durationMs: session.endedAt === null ? 0 : session.endedAt - session.startedAt,
        newWords: newWordsForSession,
      };
    });

    return {
      runId,
      title: `Corrida de ${runDate}`,
      startedAt: run.startedAt,
      durationMs,
      newWords: merged.filter((word) => isNew(word.senseId)).length,
      maxQuestions,
      words,
      subsessions,
    };
  }

  async createForRun(runId: number, senseIds: number[]): Promise<QuizView> {
    const { repos, now, shuffle } = this.deps;
    const run = repos.runs.byId(runId);
    if (!run) throw new Error(`Corrida ${runId} não encontrada.`);

    // Build a map from senseId to the earliest session word (for context)
    const earliestWord = this.earliestWordBySenseForRun(runId, senseIds);

    const senses = repos.senses.byIds(senseIds);
    const order = new Map(senseIds.map((id, index) => [id, index]));
    senses.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const words = senses.map((sense) =>
      this.toQuizWordFromContext(sense, earliestWord.get(sense.id)),
    );
    const bySense = new Map(senses.map((sense) => [sense.lemma.toLowerCase(), sense]));
    const quiz = repos.quizzes.createForRun(runId, now());
    const total = Math.min(this.maxQuestions(), words.length);

    const questions: QuizQuestionView[] = [];
    const covered = new Set<string>();
    let started: () => void = () => undefined;
    const firstQuestion = new Promise<void>((resolve) => {
      started = resolve;
    });

    const add = (draft: QuizQuestionDraft) => {
      if (questions.length >= total) return;
      const view = this.persist(quiz.id, draft, bySense, null);
      questions.push(view);
      covered.add(draft.word.toLowerCase());
      draft.pairs?.forEach((pair) => covered.add(pair.word.toLowerCase()));
      if (questions.length === 1) started();
      else this.deps.emit.question(quiz.id, view);
    };

    let finished = false;
    const generation = this.draftQuestions(words, total, bySense, add).then(() => {
      const missing = total - questions.length;
      if (missing > 0) {
        const isCovered = (word: FallbackWord) => covered.has(word.word.toLowerCase());
        const pool = [...words.filter((word) => !isCovered(word)), ...words.filter(isCovered)];
        buildFallbackQuiz(pool, missing, shuffle).forEach(add);
      }
      finished = true;
      this.deps.emit.complete(quiz.id, questions.length);
    });

    await Promise.race([firstQuestion, generation]);
    return {
      quizId: quiz.id,
      questions: [...questions],
      total: finished ? questions.length : total,
    };
  }

  async create(sessionId: number, senseIds: number[]): Promise<QuizView> {
    const { repos, now, shuffle } = this.deps;
    const session = repos.sessions.byId(sessionId);
    if (!session) throw new Error(`Sessão ${sessionId} não encontrada.`);

    const senses = repos.senses.byIds(senseIds);
    const order = new Map(senseIds.map((id, index) => [id, index]));
    senses.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const words = senses.map((sense) => this.toQuizWord(sense, sessionId));
    const bySense = new Map(senses.map((sense) => [sense.lemma.toLowerCase(), sense]));
    const quiz = repos.quizzes.create(sessionId, now());
    const total = Math.min(this.maxQuestions(), words.length);

    const questions: QuizQuestionView[] = [];
    const covered = new Set<string>();
    let started: () => void = () => undefined;
    const firstQuestion = new Promise<void>((resolve) => {
      started = resolve;
    });

    const add = (draft: QuizQuestionDraft) => {
      if (questions.length >= total) return;
      const view = this.persist(quiz.id, draft, bySense, session);
      questions.push(view);
      covered.add(draft.word.toLowerCase());
      draft.pairs?.forEach((pair) => covered.add(pair.word.toLowerCase()));
      if (questions.length === 1) started();
      else this.deps.emit.question(quiz.id, view);
    };

    let finished = false;
    const generation = this.draftQuestions(words, total, bySense, add).then(() => {
      const missing = total - questions.length;
      if (missing > 0) {
        const isCovered = (word: FallbackWord) => covered.has(word.word.toLowerCase());
        const pool = [...words.filter((word) => !isCovered(word)), ...words.filter(isCovered)];
        buildFallbackQuiz(pool, missing, shuffle).forEach(add);
      }
      finished = true;
      this.deps.emit.complete(quiz.id, questions.length);
    });

    await Promise.race([firstQuestion, generation]);
    return {
      quizId: quiz.id,
      questions: [...questions],
      total: finished ? questions.length : total,
    };
  }

  answer(questionId: number, answer: string): QuizAnswerResult {
    const { repos } = this.deps;
    const row = repos.quizzes.question(questionId);
    if (!row) throw new Error(`Questão ${questionId} não encontrada.`);
    const stored = StoredQuestionSchema.parse(JSON.parse(row.payloadJson));

    const given = row.userAnswer ?? answer;
    const graded = gradeAnswer(stored, given);
    if (row.userAnswer === null) repos.quizzes.recordAnswer(questionId, given, graded.correct);

    const sense = repos.senses.byId(row.senseId)!;
    return {
      correct: graded.correct,
      correctAnswer: stored.answer,
      word: sense.lemma,
      translation: sense.translation,
      explanation: stored.explanation,
      matchResults: graded.matchResults,
    };
  }

  finish(quizId: number): QuizResult {
    const { repos, now } = this.deps;
    const quiz = repos.quizzes.byId(quizId);
    if (!quiz) throw new Error(`Quiz ${quizId} não encontrado.`);

    const rows = repos.quizzes.questions(quizId);
    const parsed = rows.map((row) => ({
      row,
      stored: StoredQuestionSchema.parse(JSON.parse(row.payloadJson)),
    }));
    const score = rows.filter((row) => row.correct === true).length;

    if (quiz.finishedAt === null) {
      this.updateReviews(parsed);
      repos.quizzes.finish(quizId, score, now());
    }

    return {
      quizId,
      sessionId: quiz.sessionId ?? null,
      score,
      total: rows.length,
      mistakes: parsed
        .filter(({ row }) => row.correct === false)
        .map(({ row, stored }) => this.toMistake(row, stored)),
    };
  }

  async reviewMistakes(quizId: number): Promise<QuizView> {
    const { repos } = this.deps;
    const quiz = repos.quizzes.byId(quizId);
    if (!quiz) throw new Error(`Quiz ${quizId} não encontrado.`);
    if (quiz.sessionId === null) throw new Error(`Quiz ${quizId} não tem sessão associada.`);

    const senseIds = new Set<number>();
    for (const row of repos.quizzes.questions(quizId)) {
      if (row.correct !== false) continue;
      const stored = StoredQuestionSchema.parse(JSON.parse(row.payloadJson));
      if (stored.pairSenses) Object.values(stored.pairSenses).forEach((id) => senseIds.add(id));
      else senseIds.add(row.senseId);
    }
    return this.create(quiz.sessionId, [...senseIds]);
  }

  private async draftQuestions(
    words: FallbackWord[],
    total: number,
    bySense: Map<string, WordSense>,
    add: (draft: QuizQuestionDraft) => void,
  ): Promise<void> {
    const provider = this.deps.getProvider();
    if (!provider || total === 0) return;

    let delivered = 0;
    const accept = (draft: QuizQuestionDraft) => {
      delivered += 1;
      const usable = sanitizeDraft(draft, this.deps.shuffle);
      if (usable && this.refersToKnownWords(usable, bySense)) add(usable);
    };
    const drafts = await provider.generateQuiz(words, total, accept).catch(() => []);
    drafts.slice(delivered).forEach(accept);
  }

  private persist(
    quizId: number,
    draft: QuizQuestionDraft,
    bySense: Map<string, WordSense>,
    session: SessionInfo | null,
  ): QuizQuestionView {
    const sense = this.senseOf(draft, bySense)!;
    const stored: StoredQuestion = {
      ...draft,
      context: this.contextFor(draft, sense, session),
      pairSenses: draft.pairs
        ? Object.fromEntries(
            draft.pairs.map((pair) => [pair.word, bySense.get(pair.word.toLowerCase())!.id]),
          )
        : null,
    };
    const row = this.deps.repos.quizzes.addQuestion({
      quizId,
      senseId: sense.id,
      type: draft.type,
      payloadJson: JSON.stringify(stored),
    });
    return this.toView(row.id, stored);
  }

  private maxQuestions() {
    return this.deps.settings.get().quizQuestions;
  }

  private refersToKnownWords(draft: QuizQuestionDraft, bySense: Map<string, WordSense>) {
    if (draft.pairs) return draft.pairs.every((pair) => bySense.has(pair.word.toLowerCase()));
    return bySense.has(draft.word.toLowerCase());
  }

  private senseOf(draft: QuizQuestionDraft, bySense: Map<string, WordSense>) {
    const word = draft.pairs?.[0]?.word ?? draft.word;
    return bySense.get(word.toLowerCase());
  }

  private toQuizWord(sense: WordSense, sessionId: number): FallbackWord {
    const { sessionWords } = this.deps.repos;
    const context =
      sessionWords.forSense(sessionId, sense.id) ?? sessionWords.latestForSense(sense.id);
    return {
      word: sense.lemma,
      translation: sense.translation,
      explanation: sense.explanation,
      sentence: context?.contextSentence ?? sense.exampleEn,
      surface: sense.lemma,
    };
  }

  private contextFor(
    draft: QuizQuestionDraft,
    sense: WordSense,
    session: SessionInfo | null,
  ): string | null {
    if (draft.type !== 'cloze') return null;
    if (!session) return null;
    const seen = this.deps.repos.sessionWords.forSense(session.id, sense.id);
    if (!seen) return session.title;
    return `${session.title} · ${formatElapsed(seen.firstSeenAt - session.startedAt)}`;
  }

  private toView(id: number, stored: StoredQuestion): QuizQuestionView {
    return {
      id,
      type: stored.type,
      prompt: stored.prompt,
      options: stored.pairs
        ? this.deps.shuffle(stored.pairs.map((pair) => pair.meaning))
        : stored.options,
      matchWords: stored.pairs?.map((pair) => pair.word) ?? null,
      context: stored.context,
      spoken: SPOKEN.has(stored.type) ? stored.word : null,
    };
  }

  private updateReviews(parsed: { row: QuizQuestionRow; stored: StoredQuestion }[]) {
    const { repos, now } = this.deps;
    const outcomes = new Map<number, number>();
    const record = (senseId: number, quality: number) =>
      outcomes.set(senseId, Math.min(outcomes.get(senseId) ?? quality, quality));

    for (const { row, stored } of parsed) {
      if (row.correct === null) continue;
      if (stored.pairSenses && row.userAnswer !== null) {
        const { matchResults } = gradeAnswer(stored, row.userAnswer);
        for (const pair of matchResults ?? []) {
          const senseId = stored.pairSenses[pair.word];
          if (senseId !== undefined) record(senseId, answerQuality(stored, pair.correct));
        }
      } else {
        record(row.senseId, answerQuality(stored, row.correct));
      }
    }
    for (const [senseId, quality] of outcomes) {
      repos.reviews.upsert(senseId, nextReview(repos.reviews.get(senseId), quality, now()));
    }
  }

  private mergedWordsForRun(runId: number): MergedWord[] {
    const { repos } = this.deps;
    const sessions = repos.sessions.listForRun(runId);
    const merged = new Map<number, MergedWord>();
    for (const session of sessions) {
      for (const word of repos.sessionWords.listForSession(session.id)) {
        const existing = merged.get(word.senseId);
        if (!existing) {
          merged.set(word.senseId, { ...word });
        } else {
          existing.count += word.count;
          if (word.firstSeenAt < existing.firstSeenAt) {
            existing.firstSeenAt = word.firstSeenAt;
            existing.contextSentence = word.contextSentence;
          }
        }
      }
    }
    return [...merged.values()];
  }

  private earliestWordBySenseForRun(
    runId: number,
    senseIds: number[],
  ): Map<number, { contextSentence: string; firstSeenAt: number }> {
    const { repos } = this.deps;
    const sessions = repos.sessions.listForRun(runId);
    const result = new Map<number, { contextSentence: string; firstSeenAt: number }>();
    const wanted = new Set(senseIds);
    for (const session of sessions) {
      for (const word of repos.sessionWords.listForSession(session.id)) {
        if (!wanted.has(word.senseId)) continue;
        const existing = result.get(word.senseId);
        if (!existing || word.firstSeenAt < existing.firstSeenAt) {
          result.set(word.senseId, {
            contextSentence: word.contextSentence,
            firstSeenAt: word.firstSeenAt,
          });
        }
      }
    }
    return result;
  }

  private toQuizWordFromContext(
    sense: WordSense,
    context: { contextSentence: string } | undefined,
  ): FallbackWord {
    const sentence = context?.contextSentence ?? sense.exampleEn;
    return {
      word: sense.lemma,
      translation: sense.translation,
      explanation: sense.explanation,
      sentence,
      surface: sense.lemma,
    };
  }

  private toMistake(row: QuizQuestionRow, stored: StoredQuestion): QuizMistake {
    const sense = this.deps.repos.senses.byId(row.senseId)!;
    const given = row.userAnswer ?? '';
    if (stored.pairs) {
      const { matchResults } = gradeAnswer(stored, given);
      const wrong = (matchResults ?? []).filter((pair) => !pair.correct);
      const chosen = JSON.parse(given || '{}') as Record<string, string>;
      return {
        word: wrong[0]?.word ?? sense.lemma,
        type: stored.type,
        userAnswer: wrong.map((pair) => `${pair.word} = ${chosen[pair.word] ?? '—'}`).join(', '),
        correctAnswer: wrong.map((pair) => `${pair.word} = ${pair.meaning}`).join(', '),
        explanation: stored.explanation,
      };
    }
    return {
      word: sense.lemma,
      type: stored.type,
      userAnswer: given,
      correctAnswer: stored.answer,
      explanation: stored.explanation,
    };
  }
}
