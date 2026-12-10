import { describe, expect, it } from 'vitest';
import { quizWindowQuery } from './quiz';

describe('quizWindowQuery', () => {
  it('passes runId as a URL param when opening a run summary', () => {
    expect(quizWindowQuery({ runId: 42 })).toEqual({ runId: '42' });
  });

  it('passes sessionId as a URL param when opening a per-session quiz', () => {
    expect(quizWindowQuery({ sessionId: 7 })).toEqual({ sessionId: '7' });
  });

  it('adds triage param when triage is true', () => {
    expect(quizWindowQuery({ sessionId: 7, triage: true })).toEqual({
      sessionId: '7',
      triage: '1',
    });
  });

  it('omits triage param when triage is false or missing', () => {
    expect(quizWindowQuery({ sessionId: 7, triage: false })).toEqual({ sessionId: '7' });
    expect(quizWindowQuery({ sessionId: 7 })).toEqual({ sessionId: '7' });
  });

  it('does not include sessionId when given a runId', () => {
    const query = quizWindowQuery({ runId: 1 });
    expect(query).not.toHaveProperty('sessionId');
    expect(query).not.toHaveProperty('triage');
  });
});
