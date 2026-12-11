import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { WebSocket } from 'ws';

const WS_PORT = 47699;
const TITLE = 'Northbound · T1E3';

let app: ElectronApplication;
let userData: string;
let socket: WebSocket | null = null;
const highlights: unknown[] = [];
const rewinds: unknown[] = [];
const handlerErrors: string[] = [];

async function windowOf(page: string): Promise<Page> {
  await expect
    .poll(() => app.windows().some((window) => window.url().includes(`/${page}/`)), {
      timeout: 20_000,
    })
    .toBe(true);
  return app.windows().find((window) => window.url().includes(`/${page}/`))!;
}

type LooseApi = { melro: { invoke(channel: string, payload: unknown): Promise<unknown> } };

const invoke = (page: Page, channel: string, payload?: unknown) =>
  page.evaluate(([name, body]) => (window as never as LooseApi).melro.invoke(name, body), [
    channel,
    payload,
  ] as const);

async function settledBox(locator: Locator) {
  const boxes: { x: number; y: number; width: number; height: number }[] = [];
  await expect
    .poll(async () => {
      boxes.push((await locator.boundingBox())!);
      const [previous, current] = boxes.slice(-2);
      return previous?.y === current?.y && previous?.height === current?.height;
    })
    .toBe(true);
  return boxes.at(-1)!;
}

async function connectExtension(token: string) {
  socket = new WebSocket(`ws://127.0.0.1:${WS_PORT}/?token=${token}`);
  await new Promise((resolve, reject) => {
    socket!.once('open', resolve);
    socket!.once('error', reject);
  });
  socket.on('message', (data) => {
    const message = JSON.parse(String(data)) as { type: string };
    if (message.type === 'highlight') highlights.push(message);
    if (message.type === 'rewind') rewinds.push(message);
  });
}

function sendCaption(text: string) {
  socket!.send(
    JSON.stringify({
      type: 'caption',
      caption: { text, startedAt: Date.now(), source: 'netflix', mediaTitle: TITLE },
    }),
  );
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'melro-e2e-'));
  const { ELECTRON_RUN_AS_NODE, ...inherited } = process.env as Record<string, string>;
  app = await electron.launch({
    args: ['.'],
    cwd: resolve(import.meta.dirname, '..'),
    env: {
      ...inherited,
      MELRO_E2E: '1',
      MELRO_USER_DATA: userData,
      MELRO_WS_PORT: String(WS_PORT),
    },
  });
  app.process().stderr?.on('data', (data) => {
    const text = String(data);
    if (text.includes('Error occurred in handler')) handlerErrors.push(text);
  });
});

test.afterAll(async () => {
  socket?.terminate();
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
});

test('first run asks for the setup', async () => {
  const onboarding = await windowOf('settings');
  expect(onboarding.url()).toContain('mode=onboarding');
  await expect(onboarding.getByText('Vamos configurar o Melro')).toBeVisible();
  await expect(onboarding.getByRole('button', { name: 'Começar' })).toBeDisabled();
  await onboarding.waitForTimeout(500);
  expect(handlerErrors).toEqual([]);
});

test('rejects a WebSocket without the token', async () => {
  const rejected = await new Promise<boolean>((resolve) => {
    const intruder = new WebSocket(`ws://127.0.0.1:${WS_PORT}/?token=wrong`);
    intruder.once('open', () => resolve(false));
    intruder.once('error', () => resolve(true));
  });
  expect(rejected).toBe(true);
});

test('never exposes Node or the API key to a window', async () => {
  const overlay = await windowOf('overlay');
  const globals = await overlay.evaluate(() => ({
    require: typeof (window as never as { require?: unknown }).require,
    process: typeof (window as never as { process?: unknown }).process,
  }));
  expect(globals).toEqual({ require: 'undefined', process: 'undefined' });
});

test('captions become cards, and the session ends in a quiz and in the history', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');

  const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
  await connectExtension(view.pairing.token);
  await invoke(menu, 'settings:set', { cardsPerMinute: 4, level: 'B2', onboarded: true });
  await invoke(menu, 'session:start', { source: 'browser' });

  await expect(overlay.getByTestId('status-bar')).toContainText('Encerrar');

  const overlayVisible = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.getURL().includes('/overlay/'))!
        .isVisible(),
    );
  await expect.poll(overlayVisible).toBe(true);
  await invoke(menu, 'overlay:toggle');
  await expect.poll(overlayVisible).toBe(false);
  await menu.waitForTimeout(1_500);
  expect(await overlayVisible()).toBe(false);
  await invoke(menu, 'overlay:toggle');
  await expect.poll(overlayVisible).toBe(true);

  sendCaption('JOHN: I presume we should head out before it gets dark.');
  const firstCard = overlay.getByTestId('card-head out');
  await expect(firstCard).toContainText('phrasal verb');
  await expect(overlay.getByTestId('status-bar')).toContainText('1 palavra nova');
  await expect
    .poll(() => highlights)
    .toContainEqual({
      type: 'highlight',
      text: 'JOHN: I presume we should head out before it gets dark.',
      surfaces: ['head out'],
    });

  await expect(firstCard).toContainText('tradução de head out', { timeout: 2_000 });
  await expect(firstCard).toContainText('Explicação curta de head out', { timeout: 2_000 });

  const secondCard = overlay.getByTestId('card-presume');
  await expect(secondCard).toBeVisible({ timeout: 20_000 });
  await expect(secondCard).toContainText('tradução de presume', { timeout: 200 });
  await expect(overlay.getByTestId('status-bar')).toContainText('2 palavras novas');

  await expect(firstCard).toContainText('tradução de head out');
  await expect(firstCard).not.toContainText('Explicação curta');

  await invoke(menu, 'vocab:save', { lemma: 'presume' });

  const quizOpened = app.waitForEvent('window', (window) => window.url().includes('/quiz/'));
  await invoke(menu, 'session:stop');
  const quiz = await quizOpened;
  // session:stop now opens the run summary first
  await expect(quiz.getByText('Sprint encerrado')).toBeVisible();
  await quiz.getByRole('button', { name: /^Quiz$/ }).click();
  await expect(quiz.getByText('Você já sabe esta?')).toBeVisible();
  await expect(quiz.getByText('1 de 1')).toBeVisible();
  await expect(quiz.getByTestId('triage-word')).toHaveText('head out');
  await quiz.keyboard.press('Enter');
  await expect(quiz.getByText('Sessão encerrada')).toBeVisible();
  await expect(quiz.getByText(TITLE)).toBeVisible();
  await expect(quiz.getByRole('checkbox')).toHaveCount(2);

  await quiz.getByRole('button', { name: /Começar quiz/ }).click();

  for (let guard = 0; guard < 12; guard++) {
    if (
      await quiz
        .getByText('Para revisar')
        .or(quiz.getByText('Nenhum erro nesta rodada.'))
        .isVisible()
    )
      break;
    const next = quiz.getByRole('button', { name: /Próxima/ });
    await expect(quiz.getByText(/\d+ de \d+/).first()).toBeVisible();
    const typed = quiz.getByLabel('Sua resposta');
    if (await quiz.getByText('Associar').isVisible()) {
      for (const word of ['head out', 'presume']) {
        const from = (await quiz.getByTestId(`match-word-${word}`).boundingBox())!;
        const to = (await quiz.locator(`[data-meaning="tradução de ${word}"]`).boundingBox())!;
        await quiz.mouse.move(from.x + 20, from.y + from.height / 2);
        await quiz.mouse.down();
        await quiz.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 8 });
        await quiz.mouse.up();
      }
      await expect(quiz.getByText('2 de 2 pares certos.')).toBeVisible();
    } else if (await typed.isVisible()) {
      await typed.fill('head out');
      await typed.press('Enter');
    } else {
      await quiz.keyboard.press('1');
    }
    await expect(next).toBeVisible();
    await next.click();
    await expect(next).toBeHidden();
  }
  // quiz opened from a run: dismiss button says "Voltar" (back to run summary)
  await expect(quiz.getByRole('button', { name: 'Voltar' })).toBeVisible();

  const historyOpened = app.waitForEvent('window', (window) => window.url().includes('/history/'));
  await quiz.getByRole('button', { name: 'Ver histórico' }).click();
  const history = await historyOpened;
  await expect(history.getByRole('button', { name: new RegExp(TITLE) })).toBeVisible();
  const row = history.getByTestId('history-row-presume');
  await expect(row).toContainText('tradução de presume');
  await expect(row).toContainText('★');
  await expect(row).toContainText('B2');

  await expect(overlay.getByTestId('status-bar')).toHaveCount(0);
});

test('the cards can be dragged anywhere on the screen, and the position is remembered', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');

  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  await invoke(menu, 'session:start', { source: 'browser' });
  sendCaption('He was a grumpy old man.');
  const stack = overlay.getByTestId('card-stack');
  const card = overlay.getByTestId('card-grumpy');
  await expect(card).toBeVisible();

  const box = async () => (await stack.boundingBox())!;
  const dragBy = async (x: number, y: number) => {
    const from = await box();
    await overlay.mouse.move(from.x + 30, from.y + 12);
    await overlay.mouse.down();
    await overlay.mouse.move(from.x + 30 + x, from.y + 12 + y, { steps: 6 });
    await overlay.mouse.up();
  };
  const placements = async () =>
    Object.values(
      ((await invoke(menu, 'settings:get')) as { settings: { cardPlacements: object } }).settings
        .cardPlacements,
    );

  const geometry = await app.evaluate(({ BrowserWindow, screen }) => {
    const display = screen.getPrimaryDisplay();
    const overlayWindow = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().includes('/overlay/'),
    )!;
    return {
      bounds: display.bounds,
      window: overlayWindow.getBounds(),
      safeTop: display.workArea.y - display.bounds.y,
      screenWidth: display.bounds.width,
    };
  });
  expect(geometry.window).toEqual(geometry.bounds);
  const start = await box();
  expect(start.y).toBe(geometry.safeTop + 20);
  expect(start.x + start.width).toBe(geometry.screenWidth - 20);
  const bar = (await overlay.getByTestId('status-bar').boundingBox())!;
  expect(bar.y).toBe(geometry.safeTop + 18);

  await expect.poll(async () => (await card.boundingBox())!.x).toBe(start.x);
  await dragBy(-300, 40);
  for (let sample = 0; sample < 6; sample++) {
    const dropped = (await card.boundingBox())!;
    expect(dropped.x).toBeCloseTo(start.x - 300, 0);
    expect(dropped.y).toBeCloseTo(start.y + 40, 0);
    await overlay.waitForTimeout(40);
  }
  await expect.poll(placements).toEqual([{ corner: 'tr', x: 320, y: geometry.safeTop + 60 }]);

  await dragBy(0, -2_000);
  expect((await box()).y).toBe(0);
  await expect.poll(placements).toEqual([{ corner: 'tr', x: 320, y: 0 }]);

  await expect(card).toContainText('Explicação curta', { timeout: 2_000 });
  const save = card.getByRole('button', { name: 'Salvar' });
  await save.hover();
  await expect(card.getByText('Outro exemplo')).toBeVisible();
  const saveBox = await settledBox(save);
  const before = await box();
  await overlay.mouse.move(saveBox.x + 5, saveBox.y + 5);
  await overlay.mouse.down();
  await overlay.mouse.move(saveBox.x + 60, saveBox.y + 60, { steps: 3 });
  await overlay.mouse.up();
  expect(await box()).toMatchObject({ x: before.x, y: before.y });

  const clickFrom = await box();
  await overlay.mouse.click(clickFrom.x + 30, clickFrom.y + 12);
  expect(await box()).toMatchObject({ x: clickFrom.x, y: clickFrom.y });
  await expect.poll(placements).toEqual([{ corner: 'tr', x: 320, y: 0 }]);

  const screenHeight = await overlay.evaluate(() => window.innerHeight);
  await dragBy(-600, screenHeight - 400);
  await expect.poll(async () => ((await placements())[0] as { corner: string }).corner).toBe('bl');
  const settings = (await invoke(menu, 'settings:get')) as { settings: { corner: string } };
  expect(settings.settings.corner).toBe('bl');

  await invoke(menu, 'settings:set', { corner: 'tr' });
  await expect.poll(async () => (await box()).y).toBe(geometry.safeTop + 20);
  await expect
    .poll(async () => {
      const { x, width } = await box();
      return x + width;
    })
    .toBe(geometry.screenWidth - 20);
  await expect.poll(placements).toEqual([]);
});

test('the settings control the pace of the cards and how many summaries stay', async () => {
  const menu = await windowOf('menu');
  await invoke(menu, 'window:open', { window: 'settings' });
  const isSettings = (window: Page) => window.url().includes('mode=settings');
  await expect.poll(() => app.windows().some(isSettings)).toBe(true);
  const settings = app.windows().find(isSettings)!;

  const saved = async () =>
    (
      (await invoke(menu, 'settings:get')) as {
        settings: { cardsPerMinute: number; maxSummaries: number };
      }
    ).settings;

  await settings.getByRole('button', { name: 'Cards', exact: true }).click();
  const rate = settings.getByLabel('Cards por minuto');
  const expectRate = async (value: number, position: string) => {
    await expect(rate).toHaveAttribute('aria-valuetext', `até ${value}`);
    await expect(rate).toHaveValue(position);
    await expect.poll(async () => (await saved()).cardsPerMinute).toBe(value);
  };
  await rate.focus();
  await settings.keyboard.press('Home');
  await expectRate(1, '0');
  await settings.keyboard.press('ArrowRight');
  await expectRate(2, '33');
  for (const [value, position] of [
    [4, '46'],
    [6, '60'],
    [8, '73'],
    [10, '87'],
    [15, '100'],
    [15, '100'],
  ] as const) {
    await settings.keyboard.press('ArrowRight');
    await expectRate(value, position);
  }
  await settings.keyboard.press('ArrowLeft');
  await expectRate(10, '87');

  await invoke(menu, 'settings:set', { cardsPerMinute: 3 });
  await expect(settings.getByText('até 3', { exact: true })).toBeVisible();
  await expect(rate).toHaveValue('46');

  const summaries = settings.getByLabel('Resumos na tela');
  const expectSummaries = async (value: number) => {
    await expect(summaries).toHaveAttribute('aria-valuetext', `até ${value}`);
    await expect.poll(async () => (await saved()).maxSummaries).toBe(value);
  };
  await expectSummaries(6);
  await summaries.focus();
  await settings.keyboard.press('End');
  await expectSummaries(12);
  await settings.keyboard.press('ArrowLeft');
  await expectSummaries(11);
  await settings.keyboard.press('Home');
  await expectSummaries(1);
  await invoke(menu, 'settings:set', { maxSummaries: 6 });

  const time = settings.getByLabel('Tempo de cada card');
  await expect(time).toHaveAttribute('aria-valuetext', '10 s');
  await time.focus();
  await settings.keyboard.press('Home');
  await expect(time).toHaveAttribute('aria-valuetext', '3 s');
  await settings.keyboard.press('ArrowRight');
  await expect(time).toHaveAttribute('aria-valuetext', '4 s');
  await settings.keyboard.press('End');
  await expect(time).toHaveAttribute('aria-valuetext', '30 s');
  await invoke(menu, 'settings:set', { cardSeconds: 10 });

  await settings.getByRole('button', { name: '2', exact: true }).click();
  await expect
    .poll(
      async () =>
        ((await invoke(menu, 'settings:get')) as { settings: { cardsAtOnce: number } }).settings
          .cardsAtOnce,
    )
    .toBe(2);
  await invoke(menu, 'settings:set', { cardsAtOnce: 1 });

  await settings.getByRole('button', { name: 'Sessão', exact: true }).click();
  const quizQuestions = async () =>
    ((await invoke(menu, 'settings:get')) as { settings: { quizQuestions: number } }).settings
      .quizQuestions;
  expect(await quizQuestions()).toBe(10);
  await settings.getByRole('button', { name: '15', exact: true }).click();
  await expect.poll(quizQuestions).toBe(15);
  await invoke(menu, 'settings:set', { quizQuestions: 10 });

  const rewind = settings.getByRole('switch', { name: 'Voltar o vídeo ao buscar' });
  await expect(rewind).toHaveAttribute('aria-checked', 'false');
  await rewind.click();
  await expect(rewind).toHaveAttribute('aria-checked', 'true');
  await rewind.click();
  await expect(rewind).toHaveAttribute('aria-checked', 'false');
});

test('a word typed in the search bar becomes a card, and can rewind the video', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');
  const search = await windowOf('search');
  const field = search.getByLabel('Buscar palavra');

  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  const searchState = () =>
    app.evaluate(({ BrowserWindow, screen }) => {
      const window = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().includes('/search/'),
      )!;
      return {
        visible: window.isVisible(),
        focused: window.isFocused(),
        bounds: window.getBounds(),
        display: screen.getPrimaryDisplay().bounds,
      };
    });
  const searchVisible = async () => (await searchState()).visible;
  const toggleSearch = async () => {
    await overlay.waitForTimeout(250);
    await app.evaluate(({ app: electronApp }) => electronApp.emit('melro:toggle-search' as never));
  };

  expect(
    await app.evaluate(({ globalShortcut }) =>
      globalShortcut.isRegistered('CommandOrControl+Shift+B'),
    ),
  ).toBe(true);

  await invoke(menu, 'session:stop');
  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  await expect(field).toHaveAttribute('placeholder', /Inicie uma sessão/);
  await field.fill('knack');
  await field.press('Enter');
  await expect.poll(searchVisible).toBe(false);
  await expect(overlay.getByTestId('card-knack')).toHaveCount(0);

  await invoke(menu, 'session:start', { source: 'browser' });
  await invoke(menu, 'settings:set', { cardsPerMinute: 1, rewindOnSearch: false });
  sendCaption('She is wary of him.');
  const wary = overlay.getByTestId('card-wary');
  await expect(wary).toBeVisible();

  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  const opened = await searchState();
  expect(opened.focused).toBe(true);
  expect(opened.bounds.x + opened.bounds.width / 2).toBeCloseTo(opened.display.width / 2, 0);
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('placeholder', 'Buscar palavra em inglês');

  await app.evaluate(({ app: electronApp }) => electronApp.emit('melro:toggle-search' as never));
  await overlay.waitForTimeout(100);
  expect(await searchVisible()).toBe(true);

  const suggestions = search.getByRole('option');
  await field.fill('w');
  await expect(suggestions).toHaveText(['wary']);
  await expect
    .poll(async () => (await searchState()).bounds.height)
    .toBeGreaterThan(opened.bounds.height);
  await field.fill('knack');
  await expect(suggestions).toHaveCount(0);
  await expect.poll(async () => (await searchState()).bounds.height).toBe(opened.bounds.height);
  await field.press('Enter');
  await expect.poll(searchVisible).toBe(false);
  const knack = overlay.getByTestId('card-knack');
  await expect(knack).toContainText('tradução de knack', { timeout: 2_000 });
  await expect(knack).toContainText('Explicação curta de knack', { timeout: 2_000 });
  await expect(wary).not.toContainText('Explicação curta');
  await overlay.waitForTimeout(100);
  expect(rewinds).toEqual([]);

  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  await field.fill('wa');
  await expect(suggestions).toHaveText(['wary']);
  await field.press('ArrowDown');
  await expect(suggestions.first()).toHaveAttribute('aria-selected', 'true');
  await field.press('Enter');
  await expect.poll(searchVisible).toBe(false);

  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  await expect(field).toHaveValue('');
  await expect(suggestions).toHaveCount(0);
  await field.fill('w');
  await suggestions.first().click();
  await expect.poll(searchVisible).toBe(false);
  await expect(overlay.getByTestId('card-wa')).toHaveCount(0);
  await expect(overlay.getByTestId('card-w')).toHaveCount(0);

  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  await expect(field).toHaveValue('');
  await field.fill('hunch');
  await field.press('Escape');
  await expect.poll(searchVisible).toBe(false);
  await expect(overlay.getByTestId('card-hunch')).toHaveCount(0);

  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  await expect(field).toHaveValue('');
  await field.press('Enter');
  await expect.poll(searchVisible).toBe(false);
  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  await toggleSearch();
  await expect.poll(searchVisible).toBe(false);

  await invoke(menu, 'settings:set', { rewindOnSearch: true });
  await invoke(menu, 'search:submit', { query: '123' });
  await overlay.waitForTimeout(100);
  expect(rewinds).toEqual([]);
  await invoke(menu, 'search:submit', { query: 'hunch' });
  await expect.poll(() => rewinds).toEqual([{ type: 'rewind', seconds: 10 }]);

  await invoke(menu, 'overlay:toggle');
  await invoke(menu, 'search:submit', { query: 'grumpy' });
  await expect(overlay.getByTestId('card-grumpy')).toBeVisible();
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.getURL().includes('/overlay/'))!
        .isVisible(),
    ),
  ).toBe(true);

  const cards = overlay.locator('[data-testid^="card-"]:not([data-testid="card-stack"])');
  await expect(cards).toHaveCount(4);
  await invoke(menu, 'settings:set', { maxSummaries: 1 });
  await expect(cards).toHaveCount(2);
  await invoke(menu, 'settings:set', { maxSummaries: 6, rewindOnSearch: false });

  await toggleSearch();
  await expect.poll(searchVisible).toBe(true);
  await invoke(menu, 'session:stop');
  await expect.poll(searchVisible).toBe(false);
});

test('more than one card stays open when the settings allow it', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');
  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  await invoke(menu, 'session:stop');
  await invoke(menu, 'settings:set', { cardsAtOnce: 2, cardsPerMinute: 10, cardSeconds: 3 });
  await invoke(menu, 'session:start', { source: 'browser' });

  sendCaption('A grumpy and wary man had a hunch.');
  await expect(overlay.getByText('Explicação curta')).toHaveCount(2, { timeout: 5_000 });

  await invoke(menu, 'settings:set', { cardsAtOnce: 1, cardSeconds: 10 });
  await invoke(menu, 'session:stop');
});

test('with every word on, one that comes back is only a summary with its count', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');
  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  await invoke(menu, 'session:stop');
  await invoke(menu, 'settings:set', {
    translateAllWords: true,
    cardsPerMinute: 10,
    cardSeconds: 3,
  });
  await invoke(menu, 'session:start', { source: 'browser' });

  sendCaption('The table is here.');
  const table = overlay.getByTestId('card-table');
  await expect(table).toContainText('Explicação curta de table', { timeout: 5_000 });
  await expect(table).not.toContainText('Explicação curta', { timeout: 10_000 });
  await expect(table).not.toContainText('2x');

  sendCaption('What a table.');
  await expect(table).toContainText('2x');
  await expect(table).toContainText('tradução de table');
  await expect(table).not.toContainText('Explicação curta');

  await table.hover();
  await expect(table).toContainText('Explicação curta de table');
  await overlay.mouse.move(5, 5);

  await invoke(menu, 'settings:set', { translateAllWords: false, cardSeconds: 10 });
  await invoke(menu, 'session:stop');
});

test('a word marked as known stays out of the cards, and a search shows it marked', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');
  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  await invoke(menu, 'session:stop');
  await invoke(menu, 'settings:set', { cardsPerMinute: 15 });
  await invoke(menu, 'session:start', { source: 'browser' });

  sendCaption('He was a gloomy man.');
  const gloomy = overlay.getByTestId('card-gloomy');
  await expect(gloomy).toContainText('Explicação curta de gloomy', { timeout: 5_000 });
  const known = gloomy.getByRole('button', { name: 'Já sei', exact: true });
  await known.click();
  await expect(gloomy).toHaveCount(0);
  await overlay.mouse.move(5, 5);

  await invoke(menu, 'session:stop');
  await invoke(menu, 'session:start', { source: 'browser' });
  sendCaption('The gloomy and weary man.');
  await expect(overlay.getByTestId('card-weary')).toBeVisible();
  await expect(gloomy).toHaveCount(0);

  await invoke(menu, 'search:submit', { query: 'gloomy' });
  await expect(gloomy).toContainText('Explicação curta de gloomy', { timeout: 2_000 });
  const marked = gloomy.getByRole('button', { name: 'Já sei ✓' });
  await expect(marked).toBeVisible();

  await marked.click();
  await expect(known).toBeVisible();
  await expect(marked).toHaveCount(0);

  await known.click();
  await expect(gloomy).toHaveCount(0);
  await overlay.mouse.move(5, 5);
  await invoke(menu, 'session:stop');
});

test('at the end, the arrows mark the words already known before the quiz', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');
  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  await invoke(menu, 'session:stop');
  await invoke(menu, 'settings:set', { cardsPerMinute: 15, cardsAtOnce: 3 });
  await invoke(menu, 'session:start', { source: 'browser' });

  sendCaption('A bleak frown and a shrug.');
  for (const word of ['bleak', 'frown', 'shrug']) {
    await expect(overlay.getByTestId(`card-${word}`)).toContainText(`Explicação curta de ${word}`, {
      timeout: 5_000,
    });
  }

  const quizOpened = app.waitForEvent('window', (window) => window.url().includes('/quiz/'));
  await invoke(menu, 'session:stop');
  const quiz = await quizOpened;
  // session:stop now opens the run summary first
  await expect(quiz.getByText('Sprint encerrado')).toBeVisible();
  await quiz.getByRole('button', { name: /^Quiz$/ }).click();
  const word = quiz.getByTestId('triage-word');
  await expect(quiz.getByText('Você já sabe esta?')).toBeVisible();
  await expect(quiz.getByText('1 de 3')).toBeVisible();
  const first = await word.innerText();

  await quiz.keyboard.down('ArrowDown');
  await quiz.keyboard.down('ArrowDown');
  await quiz.keyboard.up('ArrowDown');
  await expect(quiz.getByText('2 de 3')).toBeVisible();
  const second = await word.innerText();

  await quiz.keyboard.press('ArrowUp');
  await expect(quiz.getByText('3 de 3')).toBeVisible();
  const third = await word.innerText();
  await quiz.keyboard.press('ArrowLeft');
  await expect(word).toHaveText(second);
  await quiz.keyboard.press('ArrowDown');
  await expect(word).toHaveText(third);

  await quiz.keyboard.press('ArrowUp');
  await expect(quiz.getByText('Sessão encerrada')).toBeVisible();
  await expect(quiz.getByText(/· 2 palavras novas ·/)).toBeVisible();
  const chips = quiz.getByRole('checkbox');
  await expect(chips).toHaveCount(2);
  await expect(chips.filter({ hasText: first })).toHaveCount(1);
  await expect(chips.filter({ hasText: second })).toHaveCount(1);
  await expect(chips.filter({ hasText: third })).toHaveCount(0);

  // quiz:open { runId } reopens the run summary
  const runId = Number(new URL(quiz.url()).searchParams.get('runId'));
  const reopened = app.waitForEvent('window', (window) => window.url().includes('/quiz/'));
  await invoke(menu, 'quiz:open', { runId });
  const retake = await reopened;
  await expect(retake.getByText('Sprint encerrado')).toBeVisible();

  const retakeClosed = retake.waitForEvent('close');
  await retake.getByRole('button', { name: /Agora não/ }).click();
  await retakeClosed;
  const again = app.waitForEvent('window', (window) => window.url().includes('/quiz/'));
  await invoke(menu, 'quiz:open', { runId });
  const another = await again;
  await expect(another.getByText('Sprint encerrado')).toBeVisible();
  const anotherClosed = another.waitForEvent('close');
  await another.keyboard.down('Escape');
  await anotherClosed;

  await invoke(menu, 'session:start', { source: 'browser' });
  sendCaption('He felt drowsy.');
  await expect(overlay.getByTestId('card-drowsy')).toContainText('Explicação curta de drowsy', {
    timeout: 5_000,
  });
  const lastOpened = app.waitForEvent('window', (window) => window.url().includes('/quiz/'));
  await invoke(menu, 'session:stop');
  const last = await lastOpened;
  // run summary opens; navigate to triage via subsession Quiz button
  await expect(last.getByText('Sprint encerrado')).toBeVisible();
  await last.getByRole('button', { name: /^Quiz$/ }).click();
  await expect(last.getByTestId('triage-word')).toHaveText('drowsy');
  await last.keyboard.press('ArrowUp');
  await expect(last.getByText('Nenhuma palavra para o quiz')).toBeVisible();
  const closed = last.waitForEvent('close');
  await last.keyboard.down('Enter');
  await closed;

  await invoke(menu, 'settings:set', { cardsAtOnce: 1 });
});

test('the menu hides only the status bar, the cards keep coming, and the choice is remembered', async () => {
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');
  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  const bar = overlay.getByTestId('status-bar');
  await invoke(menu, 'session:stop');
  await invoke(menu, 'session:start', { source: 'browser' });
  await expect(bar).toContainText('Encerrar');

  await menu.getByRole('button', { name: 'Esconder barra de status' }).click();
  await expect(bar).toHaveCount(0);
  sendCaption('He was a clumsy man.');
  await expect(overlay.getByTestId('card-clumsy')).toBeVisible();
  await expect(bar).toHaveCount(0);

  await invoke(menu, 'session:stop');
  await invoke(menu, 'session:start', { source: 'browser' });
  await expect(menu.getByRole('button', { name: 'Mostrar barra de status' })).toBeVisible();
  await expect(bar).toHaveCount(0);

  await menu.getByRole('button', { name: 'Mostrar barra de status' }).click();
  await expect(bar).toContainText('Encerrar');
  await invoke(menu, 'session:stop');
});

test('each new word gets its recording, played only where it gives no answer away', async () => {
  test.setTimeout(120_000);
  const menu = await windowOf('menu');
  const overlay = await windowOf('overlay');
  if (!socket) {
    const view = (await invoke(menu, 'settings:get')) as { pairing: { token: string } };
    await connectExtension(view.pairing.token);
  }
  await invoke(menu, 'session:stop');
  await invoke(menu, 'settings:set', { cardsPerMinute: 15, cardsAtOnce: 3 });
  await invoke(menu, 'session:start', { source: 'browser' });

  sendCaption('Do not sulk or grumble, it is eerie.');
  const words = ['sulk', 'grumble', 'eerie'];
  const stored = async () => {
    const reply = (await invoke(menu, 'history:words', {
      scope: { kind: 'all' },
      filter: 'all',
      search: '',
      limit: 500,
      offset: 0,
    })) as { rows: { lemma: string }[] };
    return words.filter((word) => reply.rows.some((row) => row.lemma === word));
  };
  await expect.poll(stored, { timeout: 70_000 }).toEqual(words);
  const ready = async () => {
    const reply = (await invoke(menu, 'pronunciation:get', { lemmas: words })) as {
      ready: { lemma: string; accent: string }[];
    };
    return reply.ready.map(({ lemma, accent }) => `${lemma}:${accent}`).sort();
  };
  await expect.poll(ready, { timeout: 10_000 }).toEqual(['eerie:us', 'sulk:us']);
  await expect(overlay.getByTestId('card-sulk')).toBeVisible();
  await expect(overlay.getByTestId('speak-sulk')).toHaveCount(0);

  const quizOpened = app.waitForEvent('window', (window) => window.url().includes('/quiz/'));
  await invoke(menu, 'session:stop');
  const quiz = await quizOpened;
  // session:stop now opens the run summary first
  await expect(quiz.getByText('Sprint encerrado')).toBeVisible();
  await quiz.getByRole('button', { name: /^Quiz$/ }).click();
  await expect(quiz.getByText('Você já sabe esta?')).toBeVisible();
  const word = quiz.getByTestId('triage-word');
  for (let position = 1; position <= 3; position++) {
    await expect(quiz.getByText(`${position} de 3`)).toBeVisible();
    const current = await word.innerText();
    const speak = quiz.getByTestId(`speak-${current}`);
    if (current === 'grumble') {
      await expect(speak).toHaveCount(0);
    } else {
      await expect(speak).toBeVisible({ timeout: 5_000 });
      await expect(speak).toHaveAttribute('title', 'Pronúncia americana · Wikimedia Commons');
      await speak.click();
      await expect(speak).toHaveAttribute('data-playing', 'true');
      await expect(speak).toHaveAttribute('data-playing', 'false', { timeout: 5_000 });
      await quiz.keyboard.press('p');
      await expect(speak).toHaveAttribute('data-playing', 'true');
    }
    await quiz.keyboard.press('ArrowDown');
  }

  await expect(quiz.getByText('Sessão encerrada')).toBeVisible();
  const chip = (name: string) => quiz.getByRole('checkbox').filter({ hasText: name });
  await expect(chip('grumble').getByTestId('speak-grumble')).toHaveCount(0);
  await chip('sulk').getByTestId('speak-sulk').click();
  await expect(chip('sulk')).toHaveAttribute('aria-checked', 'true');
  await chip('sulk').click();
  await chip('grumble').click();
  await expect(chip('sulk')).toHaveAttribute('aria-checked', 'false');
  await expect(chip('grumble')).toHaveAttribute('aria-checked', 'false');
  await expect(chip('eerie')).toHaveAttribute('aria-checked', 'true');

  await quiz.getByRole('button', { name: /Começar quiz/ }).click();
  const typed = quiz.getByLabel('Sua resposta');
  await expect(typed).toBeVisible();
  await expect(quiz.getByTestId('speak-eerie')).toHaveCount(0);
  await quiz.keyboard.press('p');
  await expect(typed).toHaveValue('p');
  await typed.fill('eerie');
  await typed.press('Enter');
  const answered = quiz.getByTestId('speak-eerie');
  await expect(answered).toBeVisible();
  await quiz.keyboard.press('p');
  await expect(answered).toHaveAttribute('data-playing', 'true');

  const closed = quiz.waitForEvent('close');
  await quiz.keyboard.down('Escape');
  await closed;
  await invoke(menu, 'settings:set', { cardsAtOnce: 1 });
});

test('the history fills the recordings of the open list, then offers it again', async () => {
  test.setTimeout(90_000);
  const menu = await windowOf('menu');
  await invoke(menu, 'window:open', { window: 'history' });
  const history = await windowOf('history');
  await history.getByRole('button', { name: /^Todas as palavras/ }).click();
  const fill = history.getByTestId('audio-fill');
  await expect(fill).toHaveText('Baixar áudios');
  await fill.click();
  await expect(fill).toHaveText('Áudios prontos', { timeout: 60_000 });
  await expect(fill).toHaveText('Baixar áudios', { timeout: 10_000 });
  const row = history.getByTestId('history-row-sulk');
  await row.hover();
  await expect(row.getByTestId('speak-sulk')).toBeVisible();
});
