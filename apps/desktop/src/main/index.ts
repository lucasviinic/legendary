import { randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, nativeTheme, protocol } from 'electron';
import type {
  CaptionEvent,
  CaptionTrack,
  CaptureOrigin,
  Provider,
  SettingsView,
} from '@melro/contracts';
import { createPipeline, createWordLookup } from '@melro/core/pipeline';
import { fakeProvider } from './ai/fake-provider';
import { createProvider } from './ai/provider-factory';
import type { LLMProvider } from './ai/types';
import { setApplicationMenu } from './app/app-menu';
import { registerShortcuts } from './app/shortcuts';
import { AppTray } from './app/tray';
import { E2E_SONGS, FakeLyricsClient, FakeSpotifyPlayer } from './capture/spotify/fakes';
import { LrclibClient } from './capture/spotify/lyrics';
import { AppleScriptPlayer, type SpotifyState } from './capture/spotify/player';
import { SpotifySource, type SpotifyNotice } from './capture/spotify/source';
import { ExtensionSource } from './capture/ws-server';
import { openDatabase } from './db/client';
import { createRepositories } from './db/repositories';
import { broadcast, registerHandlers } from './ipc/handlers';
import { migrationsDir, resourcesDir } from './paths';
import { wikimediaUserAgent, WiktionaryClient } from './pronunciation/client';
import { E2E_MISSING_PRONUNCIATIONS, FakePronunciationClient } from './pronunciation/fakes';
import { PRONUNCIATION_SCHEME, servePronunciation } from './pronunciation/protocol';
import { PronunciationService } from './pronunciation/service';
import { HistoryService } from './services/history';
import { loadLexicon } from './services/lexicon';
import { QuizService } from './services/quiz';
import { createSafeStorageSecrets } from './services/secrets-electron';
import { SessionService } from './services/session';
import { SettingsService } from './services/settings';
import { VocabularyService } from './services/vocabulary';
import { openHistoryWindow } from './windows/history';
import { MenuWindow } from './windows/menu';
import { OverlayWindow } from './windows/overlay';
import { displayKey, overlayLayout } from './windows/overlay-layout';
import { openQuizWindow } from './windows/quiz';
import { SearchWindow } from './windows/search';
import { openSettingsWindow } from './windows/settings';

const STATUS_TICK_MS = 1_000;
const REWIND_SECONDS = 10;
const isE2E = !app.isPackaged && process.env.MELRO_E2E === '1';

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomBytes(4).readUInt32LE(0) % (i + 1);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function configurePaths() {
  app.setName('Melro');
  const userData = process.env.MELRO_USER_DATA;
  app.setPath(
    'userData',
    !app.isPackaged && userData ? userData : join(app.getPath('appData'), 'Melro'),
  );
}

async function bootstrap() {
  nativeTheme.themeSource = 'dark';
  app.dock?.hide();

  const userData = app.getPath('userData');
  const { db, close } = openDatabase(join(userData, 'melro.db'), migrationsDir());
  const repos = createRepositories(db);
  const secrets = createSafeStorageSecrets(join(userData, 'secrets.json'));
  const settings = new SettingsService({ repo: repos.settings, secrets });

  const providers = new Map<string, LLMProvider>();
  const getProvider = (): LLMProvider | null => {
    if (isE2E) return fakeProvider;
    const { provider } = settings.get();
    const key = settings.apiKey(provider);
    if (!key) return null;
    const cacheKey = `${provider}:${key}`;
    let instance = providers.get(cacheKey);
    if (!instance) {
      instance = createProvider(provider, key);
      providers.clear();
      providers.set(cacheKey, instance);
    }
    return instance;
  };

  const source = new ExtensionSource({
    token: settings.pairingToken(),
    port: Number(process.env.MELRO_WS_PORT) || settings.get().wsPort,
  });
  try {
    await source.start();
  } catch (error) {
    console.error('Não foi possível abrir o WebSocket local:', error);
  }

  const now = () => Date.now();
  const pronunciations = new PronunciationService({
    repo: repos.pronunciations,
    client: isE2E
      ? new FakePronunciationClient(E2E_MISSING_PRONUNCIATIONS)
      : new WiktionaryClient({ userAgent: wikimediaUserAgent(app.getVersion()) }),
    dir: join(userData, 'pronunciations'),
    now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    emit: (ready) => broadcast('pronunciation:ready', ready),
    progress: (progress) => broadcast('pronunciation:progress', progress),
  });
  protocol.handle(PRONUNCIATION_SCHEME, (request) =>
    servePronunciation(request.url, (lemma) => pronunciations.fileFor(lemma)),
  );

  const lexicon = loadLexicon(resourcesDir());
  const vocabulary = new VocabularyService({
    repos,
    pipeline: createPipeline(lexicon),
    lookup: createWordLookup(lexicon),
    ranks: lexicon.ranks,
    settings,
    getProvider,
    now,
    emit: {
      card: (card) => broadcast('vocab:card', card),
      cardUpdate: (card) => broadcast('vocab:card-update', card),
      cardSeen: (card) => broadcast('vocab:card-seen', card),
      cardRemove: (lemma) => broadcast('vocab:card-remove', { lemma }),
      highlight: (text, surfaces) => source.sendHighlight(text, surfaces),
      newSense: (lemma) => pronunciations.request(lemma),
    },
  });

  const overlay = new OverlayWindow();
  const menu = new MenuWindow();
  const searchBar = new SearchWindow();

  let tray: AppTray | null = null;
  const session = new SessionService({
    repos,
    vocabulary,
    now,
    emitStatus: (status) => {
      broadcast('session:status', status);
      overlay.setSessionActive(status.state !== 'idle');
      tray?.setState(status.state === 'idle' ? 'idle' : status.notice ? 'attention' : 'active');
      if (status.state === 'idle') searchBar.hide();
    },
  });
  const quiz = new QuizService({
    repos,
    getProvider,
    now,
    shuffle,
    settings,
    emit: {
      question: (quizId, question) => broadcast('quiz:question', { quizId, question }),
      complete: (quizId, total) => broadcast('quiz:complete', { quizId, total }),
    },
  });
  const history = new HistoryService({ repos, now });

  const fakeSpotify = new FakeSpotifyPlayer(now);
  const spotify = new SpotifySource({
    player: isE2E ? fakeSpotify : new AppleScriptPlayer(),
    lyrics: isE2E
      ? new FakeLyricsClient(E2E_SONGS)
      : new LrclibClient({ userAgent: `Melro/${app.getVersion()}` }),
    ranks: lexicon.ranks,
    now,
  });
  spotify.on('song', () => void session.handleSong());
  spotify.on('track', (track: CaptionTrack) => session.handleTrack(track));
  spotify.on('caption', (caption: CaptionEvent) => session.handleCaption(caption));
  spotify.on('notice', (notice: SpotifyNotice | null) => session.setSourceNotice(notice));
  if (isE2E) {
    app.on('melro:spotify' as never, ((state: SpotifyState) => fakeSpotify.set(state)) as never);
  }

  const settingsView = (): SettingsView => ({
    settings: settings.get(),
    keys: settings.keyInfo(),
    pairing: { token: settings.pairingToken(), port: source.port, connected: source.connected },
  });
  const publishSettings = () => broadcast('settings:changed', settingsView());
  const currentLayout = () => overlayLayout(settings.get(), overlay.display);
  const publishLayout = () => broadcast('overlay:layout', currentLayout());
  settings.onChange(publishSettings);
  settings.onChange(publishLayout);
  source.on('connection-change', publishSettings);
  source.on('caption', (caption: CaptionEvent) => {
    if (caption.bounds) overlay.follow(caption.bounds);
    session.handleCaption(caption);
  });
  source.on('track', (track: CaptionTrack) => session.handleTrack(track));

  const checkKey = async (provider: Provider) => {
    const key = settings.apiKey(provider);
    if (!key) return;
    try {
      await (isE2E ? fakeProvider : createProvider(provider, key)).check();
      settings.setKeyStatus(provider, 'ok');
    } catch {
      settings.setKeyStatus(provider, 'invalid');
    }
  };

  const startSession = (origin: CaptureOrigin) => {
    session.start(origin);
    if (origin === 'spotify') spotify.start();
  };
  const stopSession = async () => {
    spotify.stop();
    const runId = await session.stop();
    if (runId !== null) openQuizWindow({ runId });
  };
  const toggleSession = () => {
    if (session.status().state === 'idle') startSession(settings.get().origin);
    else session.togglePause();
  };

  const toggleOverlay = () => {
    overlay.toggle();
    broadcast('overlay:visibility', { visible: !overlay.hiddenByUser });
  };
  const logShortcut = (line: string) =>
    appendFileSync(join(userData, 'shortcuts.log'), `${new Date().toISOString()} ${line}\n`);
  const toggleSearch = () => {
    logShortcut(`barra de busca: sessão ${session.status().state}`);
    if (searchBar.toggle(overlay.display)) session.openSearch();
  };
  source.on('open-search', () => {
    logShortcut('extensão: apertou o atalho no player');
    toggleSearch();
  });
  const searchWord = (query: string) => {
    searchBar.hide();
    if (!session.search(query)) return;
    if (overlay.hiddenByUser) toggleOverlay();
    if (settings.get().rewindOnSearch) source.sendRewind(REWIND_SECONDS);
  };

  registerHandlers({
    'session:start': ({ source: origin }) => startSession(origin),
    'session:stop': () => stopSession(),
    'session:toggle-pause': () => session.togglePause(),
    'session:get-status': () => session.status(),
    'vocab:mark-known': ({ lemma }) => vocabulary.markKnown(lemma),
    'vocab:unmark-known': ({ lemma }) => vocabulary.unmarkKnown(lemma),
    'vocab:save': ({ lemma }) => ({ saved: vocabulary.toggleSaved(lemma) }),
    'overlay:set-interactive': ({ interactive }) => overlay.setInteractive(interactive),
    'overlay:toggle': toggleOverlay,
    'overlay:get-layout': () => currentLayout(),
    'overlay:set-placement': (placement) =>
      settings.placeCards(displayKey(overlay.display), placement),
    'search:submit': ({ query }) => searchWord(query),
    'search:suggest': ({ query }) => ({ words: session.suggest(query) }),
    'search:hide': () => searchBar.hide(),
    'quiz:triage': ({ sessionId }) => quiz.triage(sessionId),
    'quiz:summary': ({ sessionId }) => quiz.summary(sessionId),
    'quiz:get': ({ sessionId, senseIds }) => quiz.create(sessionId, senseIds),
    'quiz:run-triage': ({ runId }) => quiz.triageForRun(runId),
    'quiz:run-summary': ({ runId }) => quiz.summaryForRun(runId),
    'quiz:run-get': ({ runId, senseIds }) => quiz.createForRun(runId, senseIds),
    'quiz:review-mistakes': ({ quizId }) => quiz.reviewMistakes(quizId),
    'quiz:answer': ({ questionId, answer }) => quiz.answer(questionId, answer),
    'quiz:finish': ({ quizId }) => quiz.finish(quizId),
    'quiz:open': (args) => openQuizWindow(args),
    'pronunciation:get': ({ lemmas }) => ({ ready: pronunciations.ready(lemmas) }),
    'history:list': () => history.list(),
    'history:words': (request) => history.words(request),
    'pronunciation:fill': (request) => pronunciations.fill(history.lemmas(request)),
    'settings:get': () => settingsView(),
    'settings:set': (patch) => {
      settings.update(patch);
      return settingsView();
    },
    'settings:set-api-key': ({ provider, key }) => {
      settings.setApiKey(provider, key);
      void checkKey(provider);
      return settingsView();
    },
    'window:open': ({ window }) => {
      menu.hide();
      if (window === 'history') openHistoryWindow();
      else openSettingsWindow(window);
    },
    'window:close-current': (_request, sender) => BrowserWindow.fromWebContents(sender)?.close(),
    'window:set-content-height': ({ height }, sender) => {
      const window = BrowserWindow.fromWebContents(sender);
      if (!window) return;
      const [width = 0] = window.getContentSize();
      window.setContentSize(width, Math.ceil(height));
    },
    'menu:hide': () => menu.hide(),
    'app:quit': () => app.quit(),
  });

  setApplicationMenu(() => openSettingsWindow());
  registerShortcuts(
    {
      toggleSession,
      stopSession: () => void stopSession(),
      markCurrentKnown: () => vocabulary.markCurrentKnown(),
      toggleOverlay,
      toggleSearch,
    },
    logShortcut,
  );
  if (isE2E) app.on('melro:toggle-search' as never, toggleSearch);

  overlay.create(publishLayout);
  menu.create();
  searchBar.create();
  tray = new AppTray(join(resourcesDir(), 'icons'), (bounds) => menu.toggle(bounds));
  pronunciations.start();

  const ticker = setInterval(() => session.tick(), STATUS_TICK_MS);
  app.on('will-quit', () => {
    clearInterval(ticker);
    spotify.stop();
    pronunciations.stop();
    void source.stop();
    close();
  });

  if (!settings.get().onboarded) openSettingsWindow('onboarding');
}

configurePaths();
protocol.registerSchemesAsPrivileged([
  { scheme: PRONUNCIATION_SCHEME, privileges: { standard: true, secure: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('window-all-closed', () => undefined);
  void app.whenReady().then(bootstrap);
}
