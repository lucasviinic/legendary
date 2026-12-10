import { z } from 'zod';
import { AccentSchema, CardPlacementSchema, CaptureOriginSchema, ProviderSchema } from './common';
import {
  HistoryListSchema,
  HistoryWordsRequestSchema,
  HistoryWordsSchema,
  OverlayLayoutSchema,
  QuizAnswerResultSchema,
  QuizQuestionViewSchema,
  QuizResultSchema,
  QuizSummarySchema,
  QuizViewSchema,
  RunQuizSummarySchema,
  SessionStatusSchema,
  SettingsSchema,
  SettingsViewSchema,
  TriageWordSchema,
  WordCardSchema,
} from './domain';

const None = z.undefined();

export const PronunciationReadySchema = z.object({ lemma: z.string(), accent: AccentSchema });
export type PronunciationReady = z.infer<typeof PronunciationReadySchema>;

export const PronunciationFillSchema = HistoryWordsRequestSchema.pick({
  scope: true,
  filter: true,
  search: true,
});
export type PronunciationFill = z.infer<typeof PronunciationFillSchema>;

export const PronunciationProgressSchema = z.object({
  total: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  waiting: z.boolean(),
});
export type PronunciationProgress = z.infer<typeof PronunciationProgressSchema>;

export const WindowNameSchema = z.enum(['history', 'settings', 'onboarding']);
export type WindowName = z.infer<typeof WindowNameSchema>;

export const invokeChannels = {
  'session:start': { request: z.object({ source: CaptureOriginSchema }), response: None },
  'session:stop': { request: None, response: None },
  'session:toggle-pause': { request: None, response: None },
  'session:get-status': { request: None, response: SessionStatusSchema },

  'vocab:mark-known': { request: z.object({ lemma: z.string() }), response: None },
  'vocab:unmark-known': { request: z.object({ lemma: z.string() }), response: None },
  'vocab:save': {
    request: z.object({ lemma: z.string() }),
    response: z.object({ saved: z.boolean() }),
  },

  'overlay:set-interactive': { request: z.object({ interactive: z.boolean() }), response: None },
  'overlay:toggle': { request: None, response: None },
  'overlay:get-layout': { request: None, response: OverlayLayoutSchema },
  'overlay:set-placement': { request: CardPlacementSchema, response: None },

  'search:submit': { request: z.object({ query: z.string().min(1).max(60) }), response: None },
  'search:suggest': {
    request: z.object({ query: z.string().max(60) }),
    response: z.object({ words: z.array(z.string()) }),
  },
  'search:hide': { request: None, response: None },

  'quiz:triage': {
    request: z.object({ sessionId: z.number().int() }),
    response: z.array(TriageWordSchema),
  },
  'quiz:summary': {
    request: z.object({ sessionId: z.number().int() }),
    response: QuizSummarySchema,
  },
  'quiz:get': {
    request: z.object({ sessionId: z.number().int(), senseIds: z.array(z.number().int()) }),
    response: QuizViewSchema,
  },
  'quiz:run-triage': {
    request: z.object({ runId: z.number().int() }),
    response: z.array(TriageWordSchema),
  },
  'quiz:run-summary': {
    request: z.object({ runId: z.number().int() }),
    response: RunQuizSummarySchema,
  },
  'quiz:run-get': {
    request: z.object({ runId: z.number().int(), senseIds: z.array(z.number().int()) }),
    response: QuizViewSchema,
  },
  'quiz:review-mistakes': {
    request: z.object({ quizId: z.number().int() }),
    response: QuizViewSchema,
  },
  'quiz:answer': {
    request: z.object({ questionId: z.number().int(), answer: z.string().max(4000) }),
    response: QuizAnswerResultSchema,
  },
  'quiz:finish': { request: z.object({ quizId: z.number().int() }), response: QuizResultSchema },
  'quiz:open': {
    request: z.union([
      z.object({ runId: z.number().int() }),
      z.object({ sessionId: z.number().int() }),
    ]),
    response: None,
  },

  'pronunciation:get': {
    request: z.object({ lemmas: z.array(z.string().max(60)).max(200) }),
    response: z.object({ ready: z.array(PronunciationReadySchema) }),
  },
  'pronunciation:fill': {
    request: PronunciationFillSchema,
    response: PronunciationProgressSchema,
  },

  'history:list': { request: None, response: HistoryListSchema },
  'history:words': { request: HistoryWordsRequestSchema, response: HistoryWordsSchema },

  'settings:get': { request: None, response: SettingsViewSchema },
  'settings:set': { request: SettingsSchema.partial(), response: SettingsViewSchema },
  'settings:set-api-key': {
    request: z.object({ provider: ProviderSchema, key: z.string().min(1).max(500) }),
    response: SettingsViewSchema,
  },

  'window:open': { request: z.object({ window: WindowNameSchema }), response: None },
  'window:close-current': { request: None, response: None },
  'window:set-content-height': {
    request: z.object({ height: z.number().positive() }),
    response: None,
  },
  'menu:hide': { request: None, response: None },
  'app:quit': { request: None, response: None },
} as const;

export const eventChannels = {
  'session:status': SessionStatusSchema,
  'vocab:card': WordCardSchema,
  'vocab:card-update': WordCardSchema,
  'vocab:card-seen': WordCardSchema,
  'vocab:card-remove': z.object({ lemma: z.string() }),
  'overlay:visibility': z.object({ visible: z.boolean() }),
  'overlay:layout': OverlayLayoutSchema,
  'settings:changed': SettingsViewSchema,
  'quiz:question': z.object({ quizId: z.number().int(), question: QuizQuestionViewSchema }),
  'quiz:complete': z.object({ quizId: z.number().int(), total: z.number().int().nonnegative() }),
  'pronunciation:ready': PronunciationReadySchema,
  'pronunciation:progress': PronunciationProgressSchema,
} as const;

export type InvokeChannel = keyof typeof invokeChannels;
export type InvokeRequest<C extends InvokeChannel> = z.infer<(typeof invokeChannels)[C]['request']>;
export type InvokeResponse<C extends InvokeChannel> = z.infer<
  (typeof invokeChannels)[C]['response']
>;

export type EventChannel = keyof typeof eventChannels;
export type EventPayload<C extends EventChannel> = z.infer<(typeof eventChannels)[C]>;

export interface MelroApi {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...payload: InvokeRequest<C> extends undefined ? [] : [InvokeRequest<C>]
  ): Promise<InvokeResponse<C>>;
  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void): () => void;
}
