import { app, BrowserWindow } from 'electron';
import { loadPage, normalWindowOptions } from './common';

let current: BrowserWindow | null = null;

export type QuizWindowArgs = { runId: number } | { sessionId: number; triage?: boolean };

/** Pure helper: builds the URL query params for the quiz window. Exported for testing. */
export function quizWindowQuery(args: QuizWindowArgs): Record<string, string> {
  if ('runId' in args) {
    return { runId: String(args.runId) };
  }
  return { sessionId: String(args.sessionId), ...(args.triage && { triage: '1' }) };
}

export function openQuizWindow(args: QuizWindowArgs): void {
  current?.close();
  const window = new BrowserWindow({
    ...normalWindowOptions,
    width: 760,
    height: 580,
    useContentSize: true,
    resizable: false,
    title: 'Quiz',
  });
  window.on('closed', () => {
    if (current === window) current = null;
  });
  window.once('ready-to-show', () => {
    window.show();
    app.focus({ steal: true });
  });
  loadPage(window, 'quiz', quizWindowQuery(args));
  current = window;
}
