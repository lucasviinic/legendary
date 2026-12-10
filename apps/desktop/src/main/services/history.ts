import type {
  HistoryList,
  HistoryWords,
  HistoryWordsRequest,
  PronunciationFill,
} from '@melro/contracts';
import type { Repositories } from '../db/repositories';
import type { SessionRow } from '../db/repositories/sessions';

export class HistoryService {
  constructor(private readonly deps: { repos: Repositories; now: () => number }) {}

  list(): HistoryList {
    const { repos } = this.deps;

    const mapSession = (session: SessionRow) => {
      const quiz = repos.quizzes.latestFinished(session.id);
      return {
        id: session.id,
        title: session.title,
        source: session.source,
        startedAt: session.startedAt,
        durationMs: session.endedAt === null ? 0 : session.endedAt - session.startedAt,
        wordCount: repos.history.wordCount(session.id),
        quiz:
          quiz?.score == null
            ? null
            : { score: quiz.score, total: repos.history.questionCount(quiz.id) },
      };
    };

    const runs = repos.runs.list().map((run) => {
      const subsessions = repos.sessions.listForRun(run.id).map(mapSession);
      const runQuiz = repos.quizzes.latestFinishedForRun(run.id);
      return {
        id: run.id,
        startedAt: run.startedAt,
        durationMs: run.endedAt != null ? run.endedAt - run.startedAt : 0,
        sources: [...new Set(subsessions.map((s) => s.source))],
        wordCount: repos.history.wordCountForRun(run.id),
        subsessions,
        quiz:
          runQuiz?.score == null
            ? null
            : { score: runQuiz.score, total: repos.history.questionCount(runQuiz.id) },
      };
    });

    return {
      counts: repos.history.counts(this.endOfToday()),
      sessions: repos.sessions.list().map(mapSession),
      runs,
    };
  }

  words(request: HistoryWordsRequest): HistoryWords {
    return this.deps.repos.history.words(request, this.endOfToday());
  }

  lemmas(request: PronunciationFill): string[] {
    return [...new Set(this.deps.repos.history.lemmas(request, this.endOfToday()))];
  }

  private endOfToday(): number {
    return new Date(this.deps.now()).setHours(23, 59, 59, 999);
  }
}
