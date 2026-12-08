# Pronúncia das palavras: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** dar a cada palavra capturada uma gravação humana da pronúncia, baixada em background, e um
ícone que a toca nas telas de revisão.

**Architecture:** uma função pura em `packages/core` escolhe a gravação no wikitext do Wiktionary.
No main, `WiktionaryClient` consulta o Wiktionary e o Commons, e `PronunciationService` é uma fila
serial que baixa os arquivos para `userData/pronunciations/` e grava a tabela `pronunciations`. Um
protocolo `pronunciation:` serve os arquivos às janelas. No renderer, um store do zustand sabe quais
lemas têm gravação, e o `SpeakButton` toca a gravação.

**Tech Stack:** TypeScript strict, Electron 45 (`protocol.handle`), drizzle + better-sqlite3, React
19, zustand 5, vitest 5, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-pronunciation-design.md`

## Global Constraints

- O código não tem comentários, nem nos testes (regra do projeto).
- Os commits não levam `Co-authored-by` (regra do projeto) e seguem o commitlint convencional.
- O texto para a pessoa fica em português do Brasil. Os nomes dos testes ficam em inglês, como nos
  outros testes.
- Sotaque: `us` primeiro e, sem ele, a primeira gravação da seção em inglês.
- Uma chamada ao Wikimedia por vez, até 25 lemas por `lookup` e 200 ms entre chamadas.
- Falha temporária: espera de 2 s, dobrando até 10 min. Com `Retry-After`, espera o que ele pede.
- `missing` é consultado de novo depois de 30 dias.
- Arquivo aceito: Ogg, WAV, MP3, FLAC ou WebM, até 1 MB. Timeout de 15 s por chamada.
- User-Agent `Legendary/<versão>`, o mesmo do LRCLIB.
- A URL do áudio é `pronunciation://audio/<encodeURIComponent(lema)>`.
- CSP: só acrescenta `media-src 'self' pronunciation:`.
- Toda mudança de UI é conferida contra o mockup e com `make test-visual`.

## Estrutura de arquivos

- Criar `packages/core/src/pronunciation/pick.ts` e `pick.test.ts`: `pickRecording(wikitext)`.
- Modificar `packages/contracts/src/common.ts`: `AccentSchema`.
- Modificar `packages/contracts/src/domain.ts`: `spoken` em `QuizQuestionViewSchema`.
- Modificar `packages/contracts/src/ipc.ts`: `pronunciation:get` e `pronunciation:ready`.
- Modificar `packages/db/src/schema.ts` e criar a migração `0002_pronunciations.sql`.
- Criar `apps/desktop/src/main/db/repositories/pronunciations.ts` e `.test.ts`.
- Criar `apps/desktop/src/main/pronunciation/client.ts` e `client.test.ts`: `WiktionaryClient`.
- Criar `apps/desktop/src/main/pronunciation/service.ts` e `service.test.ts`: `PronunciationService`.
- Criar `apps/desktop/src/main/pronunciation/protocol.ts` e `protocol.test.ts`: `servePronunciation`.
- Criar `apps/desktop/src/main/pronunciation/fakes.ts`: cliente falso do e2e.
- Modificar `apps/desktop/src/main/index.ts`, `services/vocabulary.ts`, `services/quiz.ts`,
  `test/harness.ts` e `electron.vite.config.ts`.
- Criar `apps/desktop/src/renderer/shared/pronunciation.ts` e `.test.ts`, mais `SpeakButton.tsx`.
- Criar `apps/desktop/src/renderer/quiz/spoken.ts` e `spoken.test.ts`: `splitAtWord`.
- Modificar as views `TriageView`, `QuestionView`, `QuizFrame` (`Verdict`), `MatchView`,
  `FinalView`, `SummaryView` e `HistoryView`, o `quiz/App.tsx`, o `quiz/store.ts` e
  `preview/frames.tsx`.
- Modificar `design/Legendary Mockups.dc.html` e `design/reference/*.png`.
- Modificar `apps/desktop/e2e/app.spec.ts` e o `README.md`.

---

### Task 1: Escolha da gravação no wikitext

**Files:**
- Modify: `packages/contracts/src/common.ts`
- Create: `packages/core/src/pronunciation/pick.ts`
- Test: `packages/core/src/pronunciation/pick.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Produces: `AccentSchema` e `type Accent = 'us' | 'uk' | 'au' | 'other'` em `@legendary/contracts`;
  `pickRecording(wikitext: string): { file: string; accent: Accent } | null` em `@legendary/core`.

- [ ] **Step 1: Escrever os testes**

```ts
import { describe, expect, it } from 'vitest';
import { pickRecording } from './pick';

const page = (english: string, rest = '') =>
  `{{also|Grumpy}}\n==English==\n\n===Etymology===\nfrom grump\n\n===Pronunciation===\n${english}\n\n===Adjective===\n# irritable\n${rest}`;

describe('pickRecording', () => {
  it('keeps the American recording', () => {
    const text = page(
      '* {{IPA|en|/ˈɡɹʌmpi/}}\n** {{audio|en|LL-Q1860 (eng)-Someone-grumpy.wav|a=Southern England}}\n** {{audio|en|en-us-grumpy.ogg|a=US}}',
    );
    expect(pickRecording(text)).toEqual({ file: 'en-us-grumpy.ogg', accent: 'us' });
  });

  it('takes the first recording when none is American', () => {
    const text = page('** {{audio|en|LL-Q1860 (eng)-Vealhurl-wary.wav|a=Southern England}}');
    expect(pickRecording(text)).toEqual({
      file: 'LL-Q1860 (eng)-Vealhurl-wary.wav',
      accent: 'uk',
    });
  });

  it('reads the accent from the file name when there is no a=', () => {
    expect(pickRecording(page('* {{audio|en|En-au-knack.ogg|Audio}}'))).toEqual({
      file: 'En-au-knack.ogg',
      accent: 'au',
    });
    expect(pickRecording(page('* {{audio|en|en-us-knack.ogg}}'))).toEqual({
      file: 'en-us-knack.ogg',
      accent: 'us',
    });
  });

  it('reads General American and RP from a=', () => {
    expect(pickRecording(page('* {{audio|en|Knack 1.ogg|a=GA}}'))?.accent).toBe('us');
    expect(pickRecording(page('* {{audio|en|Knack 2.ogg|a=RP}}'))?.accent).toBe('uk');
  });

  it('calls any other accent other', () => {
    expect(pickRecording(page('* {{audio|en|Knack-ie.ogg|a=Ireland}}'))).toEqual({
      file: 'Knack-ie.ogg',
      accent: 'other',
    });
  });

  it('only reads the English section', () => {
    const text = `==English==\n===Pronunciation===\n* {{IPA|en|/x/}}\n\n==Dutch==\n===Pronunciation===\n* {{audio|nl|Nl-wary.ogg|a=US}}\n* {{audio|en|En-us-wary.ogg}}`;
    expect(pickRecording(text)).toBeNull();
  });

  it('returns null without an English section or a recording', () => {
    expect(pickRecording('==French==\n* {{audio|fr|Fr-chat.ogg}}')).toBeNull();
    expect(pickRecording(page('* {{IPA|en|/ˈwɛəɹi/}}'))).toBeNull();
    expect(pickRecording('')).toBeNull();
  });

  it('trims the file name', () => {
    expect(pickRecording(page('* {{audio|en| en-us-hunch.ogg |a=US}}'))?.file).toBe(
      'en-us-hunch.ogg',
    );
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter @legendary/core exec vitest run src/pronunciation`
Expected: FAIL, `./pick` não existe.

- [ ] **Step 3: Implementar**

Em `packages/contracts/src/common.ts`:

```ts
export const AccentSchema = z.enum(['us', 'uk', 'au', 'other']);
export type Accent = z.infer<typeof AccentSchema>;
```

`packages/core/src/pronunciation/pick.ts`:

```ts
import type { Accent } from '@legendary/contracts';

export interface Recording {
  file: string;
  accent: Accent;
}

const ENGLISH = /^==\s*English\s*==\s*$/;
const LEVEL_TWO = /^==[^=].*==\s*$/;
const AUDIO = /\{\{\s*audio\s*\|\s*en\s*\|([^|}]+)((?:\|[^}]*)?)\}\}/g;

const LABELS: [Accent, RegExp][] = [
  ['us', /^(US|GA|General American|American)$/i],
  ['uk', /^(UK|RP|Received Pronunciation|Southern England|England|British)$/i],
  ['au', /^(AU|General Australian|Australia|Australian)$/i],
];
const PREFIXES: [Accent, RegExp][] = [
  ['us', /^en-us-/i],
  ['uk', /^en-uk-/i],
  ['au', /^en-au-/i],
];

function englishSection(wikitext: string): string {
  const lines = wikitext.split('\n');
  const start = lines.findIndex((line) => ENGLISH.test(line));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => LEVEL_TWO.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

function accentOf(file: string, params: string): Accent {
  const labels = params
    .split('|')
    .map((param) => param.trim())
    .filter((param) => param.startsWith('a='))
    .flatMap((param) => param.slice(2).split(','))
    .map((label) => label.trim());
  for (const [accent, pattern] of LABELS) {
    if (labels.some((label) => pattern.test(label))) return accent;
  }
  for (const [accent, pattern] of PREFIXES) {
    if (pattern.test(file)) return accent;
  }
  return 'other';
}

export function pickRecording(wikitext: string): Recording | null {
  const recordings = [...englishSection(wikitext).matchAll(AUDIO)].map(([, file, params]) => ({
    file: file!.trim(),
    accent: accentOf(file!.trim(), params ?? ''),
  }));
  return recordings.find((recording) => recording.accent === 'us') ?? recordings[0] ?? null;
}
```

Em `packages/core/src/index.ts`: `export * from './pronunciation/pick';`

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter @legendary/core test`
Expected: PASS, cobertura acima de 80%.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/common.ts packages/core/src
git commit -m "feat(core): pick the recording of a word from its Wiktionary page"
```

---

### Task 2: Tabela e repositório das pronúncias

**Files:**
- Modify: `packages/db/src/schema.ts`
- Create: `packages/db/migrations/0002_pronunciations.sql` (gerada pelo drizzle-kit)
- Create: `apps/desktop/src/main/db/repositories/pronunciations.ts`
- Test: `apps/desktop/src/main/db/repositories/pronunciations.test.ts`
- Modify: `apps/desktop/src/main/db/repositories/index.ts`

**Interfaces:**
- Consumes: `Accent` (Task 1).
- Produces: `repos.pronunciations` com:
  - `get(lemma): PronunciationRow | undefined`
  - `markReady(row: { lemma; file; source; accent; checkedAt }): void`
  - `markMissing(lemma: string, checkedAt: number): void`
  - `forget(lemma: string): void`
  - `pending(staleBefore: number): string[]`: lemas de `word_senses` sem registro, mais os
    `missing` com `checkedAt < staleBefore`
  - `readyFiles(): { lemma: string; file: string }[]`
  - `readyAmong(lemmas: string[]): { lemma: string; accent: Accent }[]`

- [ ] **Step 1: Schema**

```ts
const ACCENTS = ['us', 'uk', 'au', 'other'] as const;

export const pronunciations = sqliteTable('pronunciations', {
  lemma: text('lemma').primaryKey(),
  status: text('status', { enum: ['ready', 'missing'] }).notNull(),
  file: text('file'),
  source: text('source'),
  accent: text('accent', { enum: ACCENTS }),
  checkedAt: integer('checked_at').notNull(),
});
```

- [ ] **Step 2: Gerar a migração**

Run: `pnpm --filter @legendary/db drizzle-kit generate --name pronunciations`
Expected: `packages/db/migrations/0002_pronunciations.sql` com o `CREATE TABLE`, e o journal
atualizado.

- [ ] **Step 3: Escrever os testes**

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness } from '../../test/harness';

let h: ReturnType<typeof createHarness>;
const sense = (lemma: string) =>
  h.repos.senses.insert({
    lemma,
    pos: 'adj',
    translation: `t-${lemma}`,
    explanation: 'e',
    exampleEn: 'x',
    examplePt: 'y',
    cefr: 'B2',
    provider: 'gemini',
  });

beforeEach(() => {
  h = createHarness();
});
afterEach(() => h.close());

describe('pronunciations repository', () => {
  it('lists the lemmas without a record once, and the old misses', () => {
    sense('wary');
    sense('grumpy');
    h.repos.senses.insert({ ...h.repos.senses.findByLemma('wary')!, translation: 'outra' });
    sense('knack');
    h.repos.pronunciations.markReady({
      lemma: 'grumpy',
      file: 'a.ogg',
      source: 'File:En-us-grumpy.ogg',
      accent: 'us',
      checkedAt: 10,
    });
    h.repos.pronunciations.markMissing('knack', 10);
    expect(h.repos.pronunciations.pending(5).sort()).toEqual(['wary']);
    expect(h.repos.pronunciations.pending(11).sort()).toEqual(['knack', 'wary']);
  });

  it('replaces a miss with a recording and forgets it', () => {
    h.repos.pronunciations.markMissing('wary', 1);
    h.repos.pronunciations.markReady({
      lemma: 'wary',
      file: 'b.wav',
      source: 'File:Wary.wav',
      accent: 'uk',
      checkedAt: 2,
    });
    expect(h.repos.pronunciations.get('wary')).toMatchObject({ status: 'ready', file: 'b.wav' });
    expect(h.repos.pronunciations.readyFiles()).toEqual([{ lemma: 'wary', file: 'b.wav' }]);
    expect(h.repos.pronunciations.readyAmong(['wary', 'knack'])).toEqual([
      { lemma: 'wary', accent: 'uk' },
    ]);
    h.repos.pronunciations.forget('wary');
    expect(h.repos.pronunciations.get('wary')).toBeUndefined();
  });

  it('answers an empty list without asking the database', () => {
    expect(h.repos.pronunciations.readyAmong([])).toEqual([]);
  });
});
```

- [ ] **Step 4: Rodar e ver falhar**

Run: `pnpm --filter desktop test -- src/main/db/repositories/pronunciations.test.ts`
Expected: FAIL, `repos.pronunciations` não existe.

- [ ] **Step 5: Implementar**

```ts
import type { Accent } from '@legendary/contracts';
import { pronunciations, wordSenses } from '@legendary/db';
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../client';

export type PronunciationRow = typeof pronunciations.$inferSelect;

export interface ReadyPronunciation {
  lemma: string;
  file: string;
  source: string;
  accent: Accent;
  checkedAt: number;
}

export function pronunciationsRepository(db: Db) {
  const upsert = (row: typeof pronunciations.$inferInsert) =>
    db
      .insert(pronunciations)
      .values(row)
      .onConflictDoUpdate({ target: pronunciations.lemma, set: row })
      .run();

  return {
    get: (lemma: string): PronunciationRow | undefined =>
      db.select().from(pronunciations).where(eq(pronunciations.lemma, lemma)).get(),
    markReady(row: ReadyPronunciation) {
      upsert({ ...row, status: 'ready' });
    },
    markMissing(lemma: string, checkedAt: number) {
      upsert({ lemma, status: 'missing', file: null, source: null, accent: null, checkedAt });
    },
    forget(lemma: string) {
      db.delete(pronunciations).where(eq(pronunciations.lemma, lemma)).run();
    },
    pending: (staleBefore: number): string[] =>
      db
        .selectDistinct({ lemma: wordSenses.lemma })
        .from(wordSenses)
        .leftJoin(pronunciations, eq(pronunciations.lemma, wordSenses.lemma))
        .where(
          or(
            isNull(pronunciations.lemma),
            and(eq(pronunciations.status, 'missing'), lt(pronunciations.checkedAt, staleBefore)),
          ),
        )
        .all()
        .map((row) => row.lemma),
    readyFiles: (): { lemma: string; file: string }[] =>
      db
        .select({ lemma: pronunciations.lemma, file: pronunciations.file })
        .from(pronunciations)
        .where(eq(pronunciations.status, 'ready'))
        .all()
        .flatMap(({ lemma, file }) => (file ? [{ lemma, file }] : [])),
    readyAmong: (lemmas: string[]): { lemma: string; accent: Accent }[] =>
      lemmas.length
        ? db
            .select({ lemma: pronunciations.lemma, accent: pronunciations.accent })
            .from(pronunciations)
            .where(and(eq(pronunciations.status, 'ready'), inArray(pronunciations.lemma, lemmas)))
            .all()
            .flatMap(({ lemma, accent }) => (accent ? [{ lemma, accent }] : []))
        : [],
  };
}
```

Em `repositories/index.ts`: `pronunciations: pronunciationsRepository(db),`.

- [ ] **Step 6: Rodar e ver passar**

Run: `pnpm --filter desktop test -- src/main/db/repositories/pronunciations.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/db apps/desktop/src/main/db
git commit -m "feat(db): keep the pronunciation of each lemma"
```

---

### Task 3: Cliente do Wiktionary e do Commons

**Files:**
- Create: `apps/desktop/src/main/pronunciation/client.ts`
- Test: `apps/desktop/src/main/pronunciation/client.test.ts`
- Create: `apps/desktop/src/main/pronunciation/fakes.ts`

**Interfaces:**
- Consumes: `pickRecording` (Task 1).
- Produces:
  - `interface FoundRecording { url: string; title: string; accent: Accent; mime: string; size: number }`
  - `interface PronunciationClient { lookup(lemmas: string[]): Promise<Map<string, FoundRecording | null>>; download(url: string): Promise<Uint8Array> }`
  - `class TemporaryError extends Error { retryAfterMs: number | null }`
  - `class WiktionaryClient implements PronunciationClient`, com
    `constructor({ userAgent, fetch? })`
  - `const MAX_BYTES = 1_048_576` e `extensionOf(mime): string | null`
  - `class FakePronunciationClient implements PronunciationClient`, com
    `constructor(missing: readonly string[])`

Detalhes:
- O `lookup` devolve uma entrada para cada lema pedido: a gravação ou `null`.
- Consulta ao Wiktionary: `https://en.wiktionary.org/w/api.php?action=query&format=json&formatversion=2&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles=<a|b>`. Segue o `continue` (com
  todos os campos que ele trouxer) até 5 vezes e junta as páginas. Cada lema vai ao título final por
  `normalized` e depois por `redirects`.
- Consulta ao Commons: `https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&prop=imageinfo&iiprop=url|size|mime&titles=File:<a>|File:<b>`. Cada arquivo vai à página por
  `normalized`. A URL perde a query string.
- Um arquivo de tipo fora de `extensionOf` ou com mais de `MAX_BYTES` vira `null`.
- Erro de rede, timeout, resposta não-ok ou JSON com `error` lançam `TemporaryError`. Com `429` ou
  `503` e `Retry-After` em segundos, `retryAfterMs` é esse valor vezes 1000.

- [ ] **Step 1: Escrever os testes**

```ts
import { describe, expect, it, vi } from 'vitest';
import { TemporaryError, WiktionaryClient, type Fetch } from './client';

type Reply = { status: number; body?: unknown; bytes?: Uint8Array; retryAfter?: string };
const reply = (body: unknown, status = 200): Reply => ({ status, body });

function clientWith(...replies: (Reply | Error)[]) {
  const fetch = vi.fn<Fetch>(async () => {
    const next = replies.shift();
    if (!next) throw new Error('sem resposta');
    if (next instanceof Error) throw next;
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      headers: { get: (name: string) => (name === 'retry-after' ? (next.retryAfter ?? null) : null) },
      json: async () => next.body,
      arrayBuffer: async () => (next.bytes ?? new Uint8Array()).buffer as ArrayBuffer,
    };
  });
  return { client: new WiktionaryClient({ userAgent: 'Legendary/1.0', fetch }), fetch };
}

const wikt = (pages: unknown[], extra: Record<string, unknown> = {}) =>
  reply({ batchcomplete: true, query: { pages, ...extra } });
const content = (title: string, text: string) => ({
  title,
  revisions: [{ slots: { main: { content: text } } }],
});
const english = (audio: string) => `==English==\n===Pronunciation===\n* ${audio}\n`;
const commons = (pages: unknown[], extra: Record<string, unknown> = {}) =>
  reply({ query: { pages, ...extra } });
const file = (title: string, mime = 'application/ogg', size = 18_000) => ({
  title,
  imageinfo: [{ url: `https://upload.wikimedia.org/x/${title.slice(5)}?utm_source=x`, mime, size }],
});

describe('WiktionaryClient', () => {
  it('looks up several lemmas in one call and finds their files on Commons', async () => {
    const { client, fetch } = clientWith(
      wikt([
        content('grumpy', english('{{audio|en|en-us-grumpy.ogg|a=US}}')),
        content('wary', english('{{audio|en|LL-Q1860 (eng)-V-wary.wav|a=Southern England}}')),
        { title: 'zzz', missing: true },
      ]),
      commons(
        [file('File:En-us-grumpy.ogg'), file('File:LL-Q1860 (eng)-V-wary.wav', 'audio/wav')],
        { normalized: [{ from: 'File:en-us-grumpy.ogg', to: 'File:En-us-grumpy.ogg' }] },
      ),
    );
    const found = await client.lookup(['grumpy', 'wary', 'zzz']);
    expect(found.get('grumpy')).toEqual({
      url: 'https://upload.wikimedia.org/x/En-us-grumpy.ogg',
      title: 'File:En-us-grumpy.ogg',
      accent: 'us',
      mime: 'application/ogg',
      size: 18_000,
    });
    expect(found.get('wary')?.accent).toBe('uk');
    expect(found.get('zzz')).toBeNull();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toContain('https://en.wiktionary.org/w/api.php?');
    expect(new URL(url).searchParams.get('titles')).toBe('grumpy|wary|zzz');
    expect(new URL(url).searchParams.get('redirects')).toBe('1');
    expect(init.headers).toEqual({ 'User-Agent': 'Legendary/1.0' });
    expect(new URL(fetch.mock.calls[1]![0]).searchParams.get('titles')).toBe(
      'File:en-us-grumpy.ogg|File:LL-Q1860 (eng)-V-wary.wav',
    );
  });

  it('follows normalized titles and redirects back to the lemma', async () => {
    const { client } = clientWith(
      wikt([content('head out', english('{{audio|en|en-us-head out.ogg}}'))], {
        normalized: [{ from: 'head_out', to: 'head out' }],
        redirects: [{ from: 'head out ', to: 'head out' }],
      }),
      commons([file('File:En-us-head out.ogg')], {
        normalized: [{ from: 'File:en-us-head out.ogg', to: 'File:En-us-head out.ogg' }],
      }),
    );
    expect((await client.lookup(['head_out'])).get('head_out')?.title).toBe(
      'File:En-us-head out.ogg',
    );
  });

  it('follows continue until every page has its content', async () => {
    const { client, fetch } = clientWith(
      reply({
        continue: { rvcontinue: '123|456', continue: '||' },
        query: { pages: [content('grumpy', english('{{audio|en|en-us-grumpy.ogg}}')), { title: 'wary' }] },
      }),
      wikt([{ title: 'grumpy' }, content('wary', english('{{audio|en|en-us-wary.ogg}}'))]),
      commons([file('File:En-us-grumpy.ogg'), file('File:En-us-wary.ogg')], {
        normalized: [
          { from: 'File:en-us-grumpy.ogg', to: 'File:En-us-grumpy.ogg' },
          { from: 'File:en-us-wary.ogg', to: 'File:En-us-wary.ogg' },
        ],
      }),
    );
    const found = await client.lookup(['grumpy', 'wary']);
    expect(found.get('grumpy')).not.toBeNull();
    expect(found.get('wary')).not.toBeNull();
    expect(new URL(fetch.mock.calls[1]![0]).searchParams.get('rvcontinue')).toBe('123|456');
  });

  it('skips the Commons call when no lemma has a recording', async () => {
    const { client, fetch } = clientWith(wikt([content('wary', english('{{IPA|en|/x/}}'))]));
    expect((await client.lookup(['wary'])).get('wary')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('leaves out files too big, of another type or missing on Commons', async () => {
    const { client } = clientWith(
      wikt([
        content('a', english('{{audio|en|A.ogg}}')),
        content('b', english('{{audio|en|B.mid}}')),
        content('c', english('{{audio|en|C.ogg}}')),
      ]),
      commons([
        file('File:A.ogg', 'application/ogg', 2_000_000),
        file('File:B.mid', 'audio/midi'),
        { title: 'File:C.ogg', missing: true },
      ]),
    );
    const found = await client.lookup(['a', 'b', 'c']);
    expect([...found.values()]).toEqual([null, null, null]);
  });

  it('treats network errors, server errors and API errors as temporary', async () => {
    await expect(clientWith(new Error('offline')).client.lookup(['a'])).rejects.toBeInstanceOf(
      TemporaryError,
    );
    await expect(clientWith(reply({}, 502)).client.lookup(['a'])).rejects.toBeInstanceOf(
      TemporaryError,
    );
    await expect(
      clientWith(reply({ error: { code: 'maxlag' } })).client.lookup(['a']),
    ).rejects.toBeInstanceOf(TemporaryError);
  });

  it('reads Retry-After in seconds', async () => {
    const { client } = clientWith({ status: 429, body: {}, retryAfter: '30' });
    await expect(client.lookup(['a'])).rejects.toMatchObject({ retryAfterMs: 30_000 });
  });

  it('downloads the bytes of a file', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const { client, fetch } = clientWith({ status: 200, bytes });
    await expect(client.download('https://upload.wikimedia.org/x/a.ogg')).resolves.toEqual(bytes);
    expect(fetch.mock.calls[0]![1].headers).toEqual({ 'User-Agent': 'Legendary/1.0' });
    await expect(clientWith(reply({}, 404)).client.download('x')).rejects.toBeInstanceOf(
      TemporaryError,
    );
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test -- src/main/pronunciation/client.test.ts`
Expected: FAIL, `./client` não existe.

- [ ] **Step 3: Implementar `client.ts`**

```ts
import type { Accent } from '@legendary/contracts';
import { pickRecording } from '@legendary/core';

export interface FoundRecording {
  url: string;
  title: string;
  accent: Accent;
  mime: string;
  size: number;
}

export interface PronunciationClient {
  lookup(lemmas: string[]): Promise<Map<string, FoundRecording | null>>;
  download(url: string): Promise<Uint8Array>;
}

export type Fetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export class TemporaryError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

export const MAX_BYTES = 1_048_576;
const TIMEOUT_MS = 15_000;
const MAX_CONTINUES = 5;
const WIKTIONARY = 'https://en.wiktionary.org/w/api.php';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';

const EXTENSIONS: Record<string, string> = {
  'application/ogg': 'ogg',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/webm': 'webm',
};

export const extensionOf = (mime: string): string | null => EXTENSIONS[mime] ?? null;

interface Rename {
  from: string;
  to: string;
}

interface Page {
  title: string;
  missing?: boolean;
  revisions?: { slots?: { main?: { content?: string } } }[];
  imageinfo?: { url?: string; mime?: string; size?: number }[];
}

interface QueryReply {
  error?: unknown;
  continue?: Record<string, string>;
  query?: { pages?: Page[]; normalized?: Rename[]; redirects?: Rename[] };
}

const follow = (renames: readonly Rename[], title: string) =>
  renames.find((rename) => rename.from === title)?.to ?? title;

export class WiktionaryClient implements PronunciationClient {
  constructor(private readonly options: { userAgent: string; fetch?: Fetch }) {}

  async lookup(lemmas: string[]): Promise<Map<string, FoundRecording | null>> {
    const pages = await this.pages(lemmas);
    const picked = new Map(
      lemmas.map((lemma) => {
        const text = pages.get(lemma)?.revisions?.[0]?.slots?.main?.content ?? '';
        return [lemma, pickRecording(text)] as const;
      }),
    );
    const files = [...new Set([...picked.values()].flatMap((pick) => (pick ? [pick.file] : [])))];
    const infos = files.length > 0 ? await this.files(files) : new Map<string, Page>();
    return new Map(
      lemmas.map((lemma) => {
        const pick = picked.get(lemma);
        const page = pick ? infos.get(pick.file) : undefined;
        const info = page?.imageinfo?.[0];
        if (!pick || !page || !info?.url || !info.mime || info.size === undefined) {
          return [lemma, null];
        }
        if (!extensionOf(info.mime) || info.size > MAX_BYTES) return [lemma, null];
        return [
          lemma,
          {
            url: info.url.split('?')[0]!,
            title: page.title,
            accent: pick.accent,
            mime: info.mime,
            size: info.size,
          },
        ];
      }),
    );
  }

  async download(url: string): Promise<Uint8Array> {
    const response = await this.request(url);
    return new Uint8Array(await response.arrayBuffer());
  }

  private async pages(lemmas: string[]): Promise<Map<string, Page>> {
    const byTitle = new Map<string, Page>();
    const normalized: Rename[] = [];
    const redirects: Rename[] = [];
    let next: Record<string, string> = {};
    for (let round = 0; round <= MAX_CONTINUES; round++) {
      const reply = await this.query(WIKTIONARY, {
        prop: 'revisions',
        rvprop: 'content',
        rvslots: 'main',
        redirects: '1',
        titles: lemmas.join('|'),
        ...next,
      });
      normalized.push(...(reply.query?.normalized ?? []));
      redirects.push(...(reply.query?.redirects ?? []));
      for (const page of reply.query?.pages ?? []) {
        if (page.revisions || page.missing || !byTitle.has(page.title)) {
          byTitle.set(page.title, page);
        }
      }
      if (!reply.continue) break;
      next = reply.continue;
    }
    return new Map(
      lemmas.flatMap((lemma) => {
        const page = byTitle.get(follow(redirects, follow(normalized, lemma)));
        return page ? [[lemma, page] as const] : [];
      }),
    );
  }

  private async files(files: string[]): Promise<Map<string, Page>> {
    const reply = await this.query(COMMONS, {
      prop: 'imageinfo',
      iiprop: 'url|size|mime',
      titles: files.map((file) => `File:${file}`).join('|'),
    });
    const normalized = reply.query?.normalized ?? [];
    const byTitle = new Map((reply.query?.pages ?? []).map((page) => [page.title, page]));
    return new Map(
      files.flatMap((file) => {
        const page = byTitle.get(follow(normalized, `File:${file}`));
        return page && !page.missing ? [[file, page] as const] : [];
      }),
    );
  }

  private async query(base: string, params: Record<string, string>): Promise<QueryReply> {
    const search = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      ...params,
    });
    const response = await this.request(`${base}?${search}`);
    const reply = (await response.json()) as QueryReply;
    if (reply.error) throw new TemporaryError('O Wikimedia respondeu com erro.');
    return reply;
  }

  private async request(url: string) {
    const fetcher = this.options.fetch ?? (globalThis.fetch as unknown as Fetch);
    let response: Awaited<ReturnType<Fetch>>;
    try {
      response = await fetcher(url, {
        headers: { 'User-Agent': this.options.userAgent },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new TemporaryError(error instanceof Error ? error.message : 'Falha de rede.');
    }
    if (!response.ok) {
      const seconds = Number(response.headers.get('retry-after'));
      throw new TemporaryError(
        `O Wikimedia respondeu ${response.status}.`,
        Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
      );
    }
    return response;
  }
}
```

- [ ] **Step 4: Implementar `fakes.ts`**

O cliente falso do e2e gera um WAV mudo de 1,5 s para cada lema, menos os de `missing`.

```ts
import type { FoundRecording, PronunciationClient } from './client';

const RATE = 8_000;

export function silentWav(seconds: number): Uint8Array {
  const samples = Math.round(RATE * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(RATE, 24);
  buffer.writeUInt32LE(RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return new Uint8Array(buffer);
}

export class FakePronunciationClient implements PronunciationClient {
  constructor(private readonly missing: readonly string[]) {}

  async lookup(lemmas: string[]): Promise<Map<string, FoundRecording | null>> {
    return new Map(
      lemmas.map((lemma) => [
        lemma,
        this.missing.includes(lemma)
          ? null
          : {
              url: `fake://${encodeURIComponent(lemma)}`,
              title: `File:En-us-${lemma}.wav`,
              accent: 'us' as const,
              mime: 'audio/wav',
              size: 0,
            },
      ]),
    );
  }

  async download(): Promise<Uint8Array> {
    return silentWav(1.5);
  }
}
```

- [ ] **Step 5: Rodar e ver passar**

Run: `pnpm --filter desktop test -- src/main/pronunciation/client.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/main/pronunciation
git commit -m "feat(pronunciation): find the recordings on Wiktionary and Commons"
```

---

### Task 4: Fila das pronúncias

**Files:**
- Create: `apps/desktop/src/main/pronunciation/service.ts`
- Test: `apps/desktop/src/main/pronunciation/service.test.ts`

**Interfaces:**
- Consumes: `repos.pronunciations` (Task 2), `PronunciationClient`, `TemporaryError`,
  `extensionOf` (Task 3).
- Produces: `class PronunciationService` com
  - `constructor(deps: { repo; client; dir: string; now: () => number; sleep: (ms: number) => Promise<void>; emit: (ready: { lemma: string; accent: Accent }) => void })`
  - `start(): void`: enfileira o atraso e começa;
  - `request(lemma: string): void`: prioridade alta;
  - `stop(): void`;
  - `idle(): Promise<void>`: resolve quando a fila esvazia (para os testes);
  - `ready(lemmas: string[]): { lemma: string; accent: Accent }[]`;
  - `fileFor(lemma: string): { path: string; mime: string } | null`.
- Constantes: `BATCH = 25`, `GAP_MS = 200`, `FIRST_WAIT_MS = 2_000`, `MAX_WAIT_MS = 600_000`,
  `RECHECK_MS = 30 * DAY_MS`.

- [ ] **Step 1: Escrever os testes**

```ts
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '@legendary/core';
import { createHarness } from '../test/harness';
import { TemporaryError, type FoundRecording, type PronunciationClient } from './client';
import { PronunciationService } from './service';

let h: ReturnType<typeof createHarness>;
let dir: string;
let sleeps: number[];
let ready: { lemma: string; accent: string }[];

const found = (lemma: string, accent: FoundRecording['accent'] = 'us'): FoundRecording => ({
  url: `https://upload.wikimedia.org/${lemma}.ogg`,
  title: `File:${lemma}.ogg`,
  accent,
  mime: 'application/ogg',
  size: 3,
});

function fakeClient(recordings: Record<string, FoundRecording | null>) {
  return {
    lookup: vi.fn(async (lemmas: string[]) => new Map(lemmas.map((l) => [l, recordings[l] ?? null]))),
    download: vi.fn(async (url: string) => new TextEncoder().encode(url.slice(-8))),
  } satisfies PronunciationClient;
}

function service(client: PronunciationClient) {
  return new PronunciationService({
    repo: h.repos.pronunciations,
    client,
    dir,
    now: () => h.clock.now,
    sleep: async (ms) => void sleeps.push(ms),
    emit: (event) => ready.push(event),
  });
}

const sense = (lemma: string) =>
  h.repos.senses.insert({
    lemma,
    pos: 'adj',
    translation: `t-${lemma}`,
    explanation: 'e',
    exampleEn: 'x',
    examplePt: 'y',
    cefr: 'B2',
    provider: 'gemini',
  });

beforeEach(() => {
  h = createHarness();
  dir = mkdtempSync(join(tmpdir(), 'legendary-pron-'));
  sleeps = [];
  ready = [];
});
afterEach(() => {
  h.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('PronunciationService', () => {
  it('downloads a requested word, keeps the file and tells the windows', async () => {
    const client = fakeClient({ wary: found('wary', 'uk') });
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    expect(ready).toEqual([{ lemma: 'wary', accent: 'uk' }]);
    const file = pron.fileFor('wary')!;
    expect(file.mime).toBe('application/ogg');
    expect(readFileSync(file.path, 'utf8')).toBe('wary.ogg');
    expect(pron.ready(['wary', 'knack'])).toEqual([{ lemma: 'wary', accent: 'uk' }]);
    expect(h.repos.pronunciations.get('wary')).toMatchObject({
      source: 'File:wary.ogg',
      checkedAt: h.clock.now,
    });
  });

  it('marks a word without a recording as missing', async () => {
    const pron = service(fakeClient({}));
    pron.request('knack');
    await pron.idle();
    expect(h.repos.pronunciations.get('knack')?.status).toBe('missing');
    expect(ready).toEqual([]);
    expect(pron.fileFor('knack')).toBeNull();
  });

  it('asks in batches of 25, the requested words first, each word once', async () => {
    const lemmas = Array.from({ length: 30 }, (_, i) => `w${i}`);
    lemmas.forEach(sense);
    const client = fakeClient({});
    const pron = service(client);
    pron.start();
    pron.request('urgent');
    pron.request('urgent');
    pron.request('w29');
    await pron.idle();
    const batches = client.lookup.mock.calls.map(([batch]) => batch);
    expect(batches[0]!.slice(0, 2)).toEqual(['urgent', 'w29']);
    expect(batches[0]).toHaveLength(25);
    expect(batches.flat().sort()).toEqual([...lemmas, 'urgent'].sort());
  });

  it('skips words already checked, and checks misses again after 30 days', async () => {
    h.repos.pronunciations.markMissing('knack', h.clock.now - 31 * DAY_MS);
    h.repos.pronunciations.markMissing('hunch', h.clock.now - DAY_MS);
    sense('knack');
    sense('hunch');
    const client = fakeClient({});
    const pron = service(client);
    pron.start();
    pron.request('hunch');
    await pron.idle();
    expect(client.lookup.mock.calls.map(([batch]) => batch)).toEqual([['knack']]);
  });

  it('waits longer after each failure and starts over after a success', async () => {
    const client = fakeClient({ wary: found('wary') });
    client.lookup
      .mockRejectedValueOnce(new TemporaryError('offline'))
      .mockRejectedValueOnce(new TemporaryError('offline'))
      .mockRejectedValueOnce(new TemporaryError('busy', 30_000));
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    expect(sleeps.filter((ms) => ms !== 200)).toEqual([2_000, 4_000, 30_000]);
    expect(ready).toEqual([{ lemma: 'wary', accent: 'us' }]);
  });

  it('never waits more than 10 minutes', async () => {
    const client = fakeClient({});
    for (let i = 0; i < 12; i++) client.lookup.mockRejectedValueOnce(new TemporaryError('x'));
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    expect(Math.max(...sleeps)).toBe(600_000);
  });

  it('keeps the words already saved when a later download fails', async () => {
    const client = fakeClient({ wary: found('wary'), knack: found('knack') });
    client.download
      .mockImplementationOnce(async () => new Uint8Array([1]))
      .mockRejectedValueOnce(new TemporaryError('offline'));
    const pron = service(client);
    pron.request('wary');
    pron.request('knack');
    await pron.idle();
    expect(client.lookup.mock.calls.map(([batch]) => batch)).toEqual([['wary', 'knack'], ['knack']]);
    expect(ready.map(({ lemma }) => lemma)).toEqual(['wary', 'knack']);
  });

  it('downloads again a file that left the disk', async () => {
    const client = fakeClient({ wary: found('wary') });
    const pron = service(client);
    pron.request('wary');
    await pron.idle();
    unlinkSync(pron.fileFor('wary')!.path);
    expect(pron.fileFor('wary')).toBeNull();
    await pron.idle();
    expect(existsSync(pron.fileFor('wary')!.path)).toBe(true);
    expect(client.download).toHaveBeenCalledTimes(2);
  });

  it('finds at start the ready files that are gone', async () => {
    h.repos.pronunciations.markReady({
      lemma: 'wary',
      file: 'gone.ogg',
      source: 'File:wary.ogg',
      accent: 'us',
      checkedAt: h.clock.now,
    });
    const client = fakeClient({ wary: found('wary') });
    const pron = service(client);
    pron.start();
    await pron.idle();
    expect(client.lookup).toHaveBeenCalledWith(['wary']);
  });

  it('stops between calls', async () => {
    ['a', 'b'].forEach(sense);
    const client = fakeClient({ a: found('a'), b: found('b') });
    const pron = service(client);
    client.download.mockImplementationOnce(async () => {
      pron.stop();
      return new Uint8Array([1]);
    });
    pron.start();
    await pron.idle();
    expect(client.download).toHaveBeenCalledTimes(1);
    expect(h.repos.pronunciations.get('b')).toBeUndefined();
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test -- src/main/pronunciation/service.test.ts`
Expected: FAIL, `./service` não existe.

- [ ] **Step 3: Implementar**

```ts
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Accent } from '@legendary/contracts';
import { DAY_MS } from '@legendary/core';
import type { Repositories } from '../db/repositories';
import { extensionOf, TemporaryError, type PronunciationClient } from './client';

const BATCH = 25;
const GAP_MS = 200;
const FIRST_WAIT_MS = 2_000;
const MAX_WAIT_MS = 600_000;
const RECHECK_MS = 30 * DAY_MS;

const MIMES: Record<string, string> = {
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

export interface PronunciationDeps {
  repo: Repositories['pronunciations'];
  client: PronunciationClient;
  dir: string;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  emit: (ready: { lemma: string; accent: Accent }) => void;
}

export class PronunciationService {
  private readonly high: string[] = [];
  private readonly low: string[] = [];
  private readonly queued = new Set<string>();
  private running: Promise<void> | null = null;
  private stopped = false;
  private failures = 0;

  constructor(private readonly deps: PronunciationDeps) {}

  start(): void {
    const { repo, now, dir } = this.deps;
    for (const { lemma, file } of repo.readyFiles()) {
      if (!existsSync(join(dir, file))) this.enqueue(lemma, this.low);
    }
    for (const lemma of repo.pending(now() - RECHECK_MS)) this.enqueue(lemma, this.low);
    this.kick();
  }

  request(lemma: string): void {
    if (this.checked(lemma)) return;
    const waiting = this.low.indexOf(lemma);
    if (waiting >= 0) {
      this.low.splice(waiting, 1);
      this.queued.delete(lemma);
    }
    this.enqueue(lemma, this.high);
    this.kick();
  }

  stop(): void {
    this.stopped = true;
  }

  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  ready(lemmas: string[]): { lemma: string; accent: Accent }[] {
    return this.deps.repo.readyAmong(lemmas);
  }

  fileFor(lemma: string): { path: string; mime: string } | null {
    const row = this.deps.repo.get(lemma);
    if (row?.status !== 'ready' || !row.file) return null;
    const path = join(this.deps.dir, row.file);
    if (!existsSync(path)) {
      this.deps.repo.forget(lemma);
      this.request(lemma);
      return null;
    }
    const extension = row.file.slice(row.file.lastIndexOf('.') + 1);
    return { path, mime: MIMES[extension] ?? 'application/octet-stream' };
  }

  private checked(lemma: string): boolean {
    const row = this.deps.repo.get(lemma);
    if (!row) return false;
    if (row.status === 'missing') return row.checkedAt >= this.deps.now() - RECHECK_MS;
    return row.file !== null && existsSync(join(this.deps.dir, row.file));
  }

  private enqueue(lemma: string, queue: string[]) {
    if (this.queued.has(lemma)) return;
    this.queued.add(lemma);
    queue.push(lemma);
  }

  private kick() {
    if (this.running || this.stopped) return;
    this.running = this.drain().finally(() => {
      this.running = null;
    });
  }

  private async drain() {
    while (!this.stopped) {
      const batch = [...this.high.splice(0, BATCH)];
      batch.push(...this.low.splice(0, BATCH - batch.length));
      if (batch.length === 0) return;
      const left = [...batch];
      try {
        await this.process(left);
        this.failures = 0;
      } catch (error) {
        if (this.stopped) return;
        this.high.unshift(...left);
        this.failures += 1;
        const retryAfter = error instanceof TemporaryError ? error.retryAfterMs : null;
        await this.deps.sleep(
          retryAfter ?? Math.min(FIRST_WAIT_MS * 2 ** (this.failures - 1), MAX_WAIT_MS),
        );
      }
    }
  }

  private async process(left: string[]) {
    const { client, repo, now, sleep, emit, dir } = this.deps;
    const found = await client.lookup([...left]);
    await sleep(GAP_MS);
    while (left.length > 0) {
      if (this.stopped) return;
      const lemma = left[0]!;
      const recording = found.get(lemma) ?? null;
      const extension = recording ? extensionOf(recording.mime) : null;
      if (!recording || !extension) {
        repo.markMissing(lemma, now());
      } else {
        const bytes = await client.download(recording.url);
        if (this.stopped) return;
        mkdirSync(dir, { recursive: true });
        const file = `${createHash('sha1').update(lemma).digest('hex')}.${extension}`;
        const temporary = join(dir, `${file}.part`);
        writeFileSync(temporary, bytes);
        renameSync(temporary, join(dir, file));
        repo.markReady({
          lemma,
          file,
          source: recording.title,
          accent: recording.accent,
          checkedAt: now(),
        });
        emit({ lemma, accent: recording.accent });
        await sleep(GAP_MS);
      }
      left.shift();
      this.queued.delete(lemma);
    }
  }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test -- src/main/pronunciation/service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/pronunciation
git commit -m "feat(pronunciation): download the recordings in a queue of their own"
```

---

### Task 5: Protocolo, IPC e ligação no main

**Files:**
- Create: `apps/desktop/src/main/pronunciation/protocol.ts`
- Test: `apps/desktop/src/main/pronunciation/protocol.test.ts`
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `apps/desktop/src/main/services/vocabulary.ts` (`VocabularyEmitter.newSense`)
- Modify: `apps/desktop/src/main/test/harness.ts` (`events.newSenses`)
- Test: `apps/desktop/src/main/services/session.test.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/electron.vite.config.ts`

**Interfaces:**
- Consumes: `PronunciationService` (Task 4), `WiktionaryClient`, `FakePronunciationClient`
  (Task 3).
- Produces:
  - `PRONUNCIATION_SCHEME = 'pronunciation'`;
  - `servePronunciation(url: string, find: (lemma: string) => { path: string; mime: string } | null): Promise<Response>`;
  - canal `pronunciation:get`: `{ lemmas: string[] }` (até 200, cada um até 60 caracteres) →
    `{ ready: { lemma: string; accent: Accent }[] }`;
  - evento `pronunciation:ready`: `{ lemma: string; accent: Accent }`.

- [ ] **Step 1: Testes do protocolo**

```ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { servePronunciation } from './protocol';

const dir = mkdtempSync(join(tmpdir(), 'legendary-proto-'));
afterEach(() => undefined);

describe('servePronunciation', () => {
  it('serves the file of the lemma with its type', async () => {
    const path = join(dir, 'a.ogg');
    writeFileSync(path, 'audio');
    const find = vi.fn(() => ({ path, mime: 'audio/ogg' }));
    const response = await servePronunciation('pronunciation://audio/head%20out', find);
    expect(find).toHaveBeenCalledWith('head out');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('audio/ogg');
    expect(await response.text()).toBe('audio');
  });

  it('answers 404 without a recording or for another host', async () => {
    expect((await servePronunciation('pronunciation://audio/wary', () => null)).status).toBe(404);
    const find = vi.fn(() => null);
    expect((await servePronunciation('pronunciation://other/wary', find)).status).toBe(404);
    expect((await servePronunciation('pronunciation://audio/', find)).status).toBe(404);
    expect(find).not.toHaveBeenCalled();
    rmSync(dir, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Implementar `protocol.ts`**

```ts
import { readFile } from 'node:fs/promises';

export const PRONUNCIATION_SCHEME = 'pronunciation';

const lemmaOf = (url: string): string | null => {
  const parsed = new URL(url);
  if (parsed.host !== 'audio') return null;
  return decodeURIComponent(parsed.pathname.slice(1)) || null;
};

export async function servePronunciation(
  url: string,
  find: (lemma: string) => { path: string; mime: string } | null,
): Promise<Response> {
  const lemma = lemmaOf(url);
  const file = lemma ? find(lemma) : null;
  if (!file) return new Response(null, { status: 404 });
  const bytes = await readFile(file.path);
  return new Response(bytes, { headers: { 'Content-Type': file.mime } });
}
```

- [ ] **Step 3: Contratos de IPC**

Em `invokeChannels`:

```ts
  'pronunciation:get': {
    request: z.object({ lemmas: z.array(z.string().max(60)).max(200) }),
    response: z.object({ ready: z.array(PronunciationReadySchema) }),
  },
```

Em `eventChannels`: `'pronunciation:ready': PronunciationReadySchema,` com
`const PronunciationReadySchema = z.object({ lemma: z.string(), accent: AccentSchema });` no
`ipc.ts`.

- [ ] **Step 4: Teste da palavra nova**

No `session.test.ts`, um teste que inicia a sessão, manda uma legenda com `wary` e espera
`h.events.newSenses` conter `wary` uma vez, depois que o card recebe a explicação.

- [ ] **Step 5: `newSense` no `VocabularyService`**

`VocabularyEmitter` ganha `newSense(lemma: string): void`. Em `handleEnriched`, logo depois do
`senses.insert`: `this.deps.emit.newSense(request.lemma);`. O harness ganha
`newSenses: [] as string[]` e `newSense: (lemma) => events.newSenses.push(lemma)`.

- [ ] **Step 6: Ligação no `index.ts`**

- No topo, antes de `app.whenReady`:
  `protocol.registerSchemesAsPrivileged([{ scheme: PRONUNCIATION_SCHEME, privileges: { standard: true, secure: true, stream: true } }]);`
- No `bootstrap`, antes do `VocabularyService`:

```ts
  const pronunciations = new PronunciationService({
    repo: repos.pronunciations,
    client: isE2E
      ? new FakePronunciationClient(E2E_MISSING_PRONUNCIATIONS)
      : new WiktionaryClient({ userAgent: `Legendary/${app.getVersion()}` }),
    dir: join(userData, 'pronunciations'),
    now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    emit: (ready) => broadcast('pronunciation:ready', ready),
  });
  protocol.handle(PRONUNCIATION_SCHEME, (request) =>
    servePronunciation(request.url, (lemma) => pronunciations.fileFor(lemma)),
  );
```

  (`now` passa a ser declarado antes do `pronunciations`.)
- `emit.newSense: (lemma) => pronunciations.request(lemma)` no `VocabularyService`.
- `'pronunciation:get': ({ lemmas }) => ({ ready: pronunciations.ready(lemmas) })` nos handlers.
- `pronunciations.start()` depois de criar as janelas; `pronunciations.stop()` no `will-quit`, antes
  do `close()`.
- `fakes.ts` exporta `E2E_MISSING_PRONUNCIATIONS = ['shrug']`.

- [ ] **Step 7: CSP**

Nas duas políticas do `electron.vite.config.ts`, depois de `img-src 'self' data:;`:
`media-src 'self' pronunciation:;`.

- [ ] **Step 8: Rodar tudo**

Run: `pnpm --filter desktop test && pnpm -r typecheck`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add packages/contracts apps/desktop
git commit -m "feat(pronunciation): ask for the recording of each new word and serve it to the windows"
```

---

### Task 6: Store e botão de som no renderer

**Files:**
- Create: `apps/desktop/src/renderer/shared/pronunciation.ts`
- Test: `apps/desktop/src/renderer/shared/pronunciation.test.ts`
- Create: `apps/desktop/src/renderer/shared/SpeakButton.tsx`

**Interfaces:**
- Consumes: `pronunciation:get`, `pronunciation:ready` (Task 5).
- Produces:
  - `usePronunciations` (zustand): `{ ready: Record<string, Accent>; playing: string | null }`;
  - `seedPronunciations(ready: Record<string, Accent>): void`;
  - `askPronunciation(lemma: string): void`;
  - `usePronunciation(lemma: string): Accent | null`;
  - `playPronunciation(lemma: string): void`;
  - `pronunciationUrl(lemma: string): string`;
  - `SpeakButton({ lemma, size?, className? })`.

- [ ] **Step 1: Testes do store**

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askPronunciation,
  playPronunciation,
  pronunciationUrl,
  resetPronunciations,
  seedPronunciations,
  usePronunciations,
} from './pronunciation';

const invoke = vi.fn(async (_channel: string, { lemmas }: { lemmas: string[] }) => ({
  ready: lemmas.filter((lemma) => lemma !== 'knack').map((lemma) => ({ lemma, accent: 'us' })),
}));
let readyListener: ((payload: { lemma: string; accent: string }) => void) | null = null;
const audios: FakeAudio[] = [];

class FakeAudio {
  src = '';
  currentTime = 0;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async () => this.onplaying?.());
  pause = vi.fn();
  constructor() {
    audios.push(this);
  }
}

beforeEach(() => {
  invoke.mockClear();
  audios.length = 0;
  readyListener = null;
  vi.stubGlobal('window', {
    legendary: {
      invoke,
      on: (_channel: string, listener: typeof readyListener) => {
        readyListener = listener;
        return () => undefined;
      },
    },
  });
  vi.stubGlobal('Audio', FakeAudio);
  resetPronunciations();
});

describe('pronunciation store', () => {
  it('asks for the words of the same moment in one call, once each', async () => {
    askPronunciation('wary');
    askPronunciation('knack');
    askPronunciation('wary');
    await vi.waitFor(() => expect(usePronunciations.getState().ready).toEqual({ wary: 'us' }));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('pronunciation:get', { lemmas: ['wary', 'knack'] });
  });

  it('learns about a recording that arrives later', async () => {
    askPronunciation('knack');
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());
    readyListener!({ lemma: 'knack', accent: 'uk' });
    expect(usePronunciations.getState().ready.knack).toBe('uk');
  });

  it('plays one word at a time and starts it over', async () => {
    seedPronunciations({ wary: 'us', knack: 'uk' });
    playPronunciation('wary');
    await vi.waitFor(() => expect(usePronunciations.getState().playing).toBe('wary'));
    playPronunciation('knack');
    expect(audios).toHaveLength(1);
    expect(audios[0]!.src).toBe(pronunciationUrl('knack'));
    expect(audios[0]!.currentTime).toBe(0);
    await vi.waitFor(() => expect(usePronunciations.getState().playing).toBe('knack'));
    audios[0]!.onended!();
    expect(usePronunciations.getState().playing).toBeNull();
  });

  it('does nothing for a word without a recording', () => {
    playPronunciation('knack');
    expect(audios).toHaveLength(0);
  });

  it('builds the URL of the protocol', () => {
    expect(pronunciationUrl('head out')).toBe('pronunciation://audio/head%20out');
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test -- src/renderer/shared/pronunciation.test.ts`
Expected: FAIL, `./pronunciation` não existe.

- [ ] **Step 3: Implementar `pronunciation.ts`**

```ts
import type { Accent } from '@legendary/contracts';
import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from './api';

interface PronunciationState {
  ready: Record<string, Accent>;
  playing: string | null;
}

export const usePronunciations = create<PronunciationState>(() => ({ ready: {}, playing: null }));

let asked = new Set<string>();
let waiting: string[] = [];
let stopListening: (() => void) | null = null;
let audio: HTMLAudioElement | null = null;

export const pronunciationUrl = (lemma: string) =>
  `pronunciation://audio/${encodeURIComponent(lemma)}`;

export function seedPronunciations(ready: Record<string, Accent>): void {
  usePronunciations.setState((state) => ({ ready: { ...state.ready, ...ready } }));
}

export function resetPronunciations(): void {
  stopListening?.();
  stopListening = null;
  asked = new Set();
  waiting = [];
  audio = null;
  usePronunciations.setState({ ready: {}, playing: null });
}

const connected = () => typeof window !== 'undefined' && 'legendary' in window;

async function flush() {
  const lemmas = waiting;
  waiting = [];
  try {
    const { ready } = await api().invoke('pronunciation:get', { lemmas });
    seedPronunciations(Object.fromEntries(ready.map(({ lemma, accent }) => [lemma, accent])));
  } catch {
    lemmas.forEach((lemma) => asked.delete(lemma));
  }
}

export function askPronunciation(lemma: string): void {
  if (asked.has(lemma) || !connected()) return;
  asked.add(lemma);
  stopListening ??= api().on('pronunciation:ready', ({ lemma: word, accent }) =>
    seedPronunciations({ [word]: accent }),
  );
  waiting.push(lemma);
  if (waiting.length === 1) queueMicrotask(() => void flush());
}

export function usePronunciation(lemma: string): Accent | null {
  useEffect(() => askPronunciation(lemma), [lemma]);
  return usePronunciations((state) => state.ready[lemma] ?? null);
}

export function playPronunciation(lemma: string): void {
  if (!usePronunciations.getState().ready[lemma]) return;
  const player = (audio ??= new Audio());
  const stop = () => {
    if (usePronunciations.getState().playing === lemma) usePronunciations.setState({ playing: null });
  };
  player.onplaying = () => usePronunciations.setState({ playing: lemma });
  player.onended = stop;
  player.onerror = stop;
  player.src = pronunciationUrl(lemma);
  player.currentTime = 0;
  void player.play().catch(stop);
}
```

- [ ] **Step 4: Implementar `SpeakButton.tsx`**

```tsx
import type { Accent } from '@legendary/contracts';
import { playPronunciation, usePronunciation, usePronunciations } from './pronunciation';

const LABELS: Record<Accent, string> = {
  us: 'Pronúncia americana',
  uk: 'Pronúncia britânica',
  au: 'Pronúncia australiana',
  other: 'Pronúncia',
};

export function SpeakButton({
  lemma,
  size = 16,
  className = '',
}: {
  lemma: string;
  size?: number;
  className?: string;
}) {
  const accent = usePronunciation(lemma);
  const playing = usePronunciations((state) => state.playing === lemma);
  if (!accent) return null;
  return (
    <button
      type="button"
      aria-label={`Ouvir ${lemma}`}
      title={`${LABELS[accent]} · Wikimedia Commons`}
      data-testid={`speak-${lemma}`}
      data-playing={playing}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        playPronunciation(lemma);
      }}
      className={`inline-flex flex-none items-center justify-center rounded-md align-middle transition-colors ${
        playing ? 'text-accent' : 'text-white/55 hover:text-white'
      } ${className}`}
      style={{ width: size + 8, height: size + 8 }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M11 5 6 9H3v6h3l5 4V5Z" fill="currentColor" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7" />
        <path d="M18.5 5.5a9 9 0 0 1 0 13" />
      </svg>
    </button>
  );
}
```

- [ ] **Step 5: Rodar e ver passar**

Run: `pnpm --filter desktop test -- src/renderer/shared/pronunciation.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/renderer/shared
git commit -m "feat(renderer): know which words have a recording and play them"
```

---

### Task 7: `spoken` no quiz e a tecla P

**Files:**
- Modify: `packages/contracts/src/domain.ts`
- Modify: `apps/desktop/src/main/services/quiz.ts`
- Test: `apps/desktop/src/main/services/quiz.test.ts`
- Create: `apps/desktop/src/renderer/quiz/spoken.ts`
- Test: `apps/desktop/src/renderer/quiz/spoken.test.ts`
- Modify: `apps/desktop/src/renderer/quiz/store.ts`, `store.test.ts` e `App.tsx`
- Modify: `apps/desktop/src/renderer/preview/frames.tsx` (só os fixtures, `spoken: null`)

**Interfaces:**
- Produces:
  - `QuizQuestionViewSchema.spoken: z.string().nullable()`;
  - `splitAtWord(prompt: string, word: string): { before: string; word: string; after: string } | null`;
  - `spokenWord(state): string | null` exportado do `quiz/store.ts`.

- [ ] **Step 1: Teste do `QuizService`**

No `quiz.test.ts`, um teste em que a IA devolve `mc_en_pt`, `context_sense`, `true_false`, `cloze`,
`mc_pt_en` e `type_word` para `reckon`. O `spoken` das três primeiras é `'reckon'` e o das outras é
`null`.

- [ ] **Step 2: Testes de `splitAtWord`**

```ts
import { describe, expect, it } from 'vitest';
import { splitAtWord } from './spoken';

describe('splitAtWord', () => {
  it('splits at the first whole word, ignoring case', () => {
    expect(splitAtWord('O que significa “Wary”? Wary mesmo.', 'wary')).toEqual({
      before: 'O que significa “',
      word: 'Wary',
      after: '”? Wary mesmo.',
    });
  });

  it('finds expressions and leaves out parts of other words', () => {
    expect(splitAtWord('Is “head out” rude? I headed out.', 'head out')?.before).toBe('Is “');
    expect(splitAtWord('She is unwary.', 'wary')).toBeNull();
  });

  it('escapes the word', () => {
    expect(splitAtWord('a (b) c', '(b)')).toEqual({ before: 'a ', word: '(b)', after: ' c' });
  });
});
```

- [ ] **Step 3: Testes de `spokenWord`**

No `store.test.ts`, os fixtures de questão ganham `spoken: null`, e um `describe('spokenWord')`
cobre: na triagem, a palavra da vez; numa questão sem resposta, o `spoken`; depois da resposta, a
palavra do resultado; no `match`, `null`; no resumo, `null`.

- [ ] **Step 4: Implementar**

- `domain.ts`: `spoken: z.string().nullable(),` em `QuizQuestionViewSchema`.
- `quiz.ts`: `const SPOKEN = new Set<QuestionType>(['mc_en_pt', 'context_sense', 'true_false']);` e,
  em `toView`, `spoken: SPOKEN.has(stored.type) ? stored.word : null`.
- `spoken.ts`:

```ts
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, (char) => `\\${char}`);

export function splitAtWord(
  prompt: string,
  word: string,
): { before: string; word: string; after: string } | null {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'iu');
  const match = pattern.exec(prompt);
  if (!match) return null;
  return {
    before: prompt.slice(0, match.index),
    word: match[0],
    after: prompt.slice(match.index + match[0].length),
  };
}
```

- `store.ts`:

```ts
export function spokenWord(state: Pick<QuizState, 'phase' | 'triage' | 'triageIndex' | 'quiz' | 'index' | 'result'>): string | null {
  if (state.phase === 'triage') return state.triage[state.triageIndex]?.word ?? null;
  if (state.phase !== 'question') return null;
  const question = state.quiz?.questions[state.index];
  if (!question || question.type === 'match') return null;
  return state.result ? state.result.word : question.spoken;
}
```

- `App.tsx`: no `onKey`, logo depois do teste do campo de texto:

```ts
      if (event.key.toLowerCase() === 'p' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const word = spokenWord(useQuiz.getState());
        if (word) {
          event.preventDefault();
          playPronunciation(word);
        }
        return;
      }
```

- `frames.tsx`: `spoken: null` nos fixtures `cloze`, `typeWord` e `match`.

- [ ] **Step 5: Rodar e ver passar**

Run: `pnpm --filter desktop test && pnpm -r typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/contracts apps/desktop
git commit -m "feat(quiz): say which word a question can play without giving the answer"
```

---

### Task 8: Mockup

**Files:**
- Modify: `design/Legendary Mockups.dc.html`
- Modify: `design/reference/2a.png`, `1f.png`, `1h.png`, `1i.png`
- Modify: `design/README.md`

- [ ] **Step 1: Conferir o remoto**

Ler `Legendary Mockups.dc.html` pelo `claude_design` e comparar com a cópia local. Se o remoto tiver
mudado, trazer a mudança antes de editar.

- [ ] **Step 2: Desenhar o ícone**

Um SVG de alto-falante, igual ao do `SpeakButton`, em `rgba(255,255,255,.55)`, com o tamanho e o
espaçamento usados no app:
- 2a: 18 px, entre "reckon" e o selo;
- 1f: 13 px, depois de cada palavra dos quadradinhos;
- 1g: 14 px, depois de "reckon" no resultado (estado `answered`);
- 1h: 14 px, depois de cada palavra da coluna da esquerda;
- 1i: 15 px, depois de cada palavra errada;
- 1j: 13 px, depois da estrela, com `opacity:0` e visível no `:hover` da linha.

- [ ] **Step 3: Regenerar os PNGs**

Run: `pnpm --filter desktop design:capture`
Expected: os 15 PNGs regravados. Só 2a, 1f, 1h e 1i mudam (`git status`).

- [ ] **Step 4: Subir ao Claude Design**

`get_claude_design_prompt`, `finalize_plan` e `write_files` com o arquivo inteiro e o etag lido no
Step 1 como `if_match`. Conferir o tamanho remoto depois.

- [ ] **Step 5: Commit**

```bash
git add design
git commit -m "docs(design): add the pronunciation button to the review screens"
```

---

### Task 9: O ícone nas telas

**Files:**
- Modify: `apps/desktop/src/renderer/quiz/TriageView.tsx`, `QuestionView.tsx`, `QuizFrame.tsx`,
  `MatchView.tsx`, `FinalView.tsx`, `SummaryView.tsx`
- Modify: `apps/desktop/src/renderer/history/HistoryView.tsx`
- Modify: `apps/desktop/src/renderer/preview/frames.tsx` e `preview/main.tsx`

**Interfaces:**
- Consumes: `SpeakButton`, `seedPronunciations` (Task 6), `splitAtWord` (Task 7).

- [ ] **Step 1: Triagem**

Entre o `<span data-testid="triage-word">` e o selo: `<SpeakButton lemma={word.word} size={18} />`.

- [ ] **Step 2: Pergunta**

No `Prompt`, quando não há lacuna e `question.spoken` existe:

```tsx
  if (after === undefined) {
    const spoken = question.spoken;
    const split = spoken ? splitAtWord(question.prompt, spoken) : null;
    if (!spoken) return <div className={className}>{question.prompt}</div>;
    if (!split) {
      return (
        <div className={className}>
          {question.prompt} <SpeakButton lemma={spoken} size={20} />
        </div>
      );
    }
    return (
      <div className={className}>
        {split.before}
        {split.word}
        <SpeakButton lemma={spoken} size={20} className="mx-0.5" />
        {split.after}
      </div>
    );
  }
```

- [ ] **Step 3: Resultado**

No `Verdict`, depois de `<b className="font-bold text-white">{result.word}</b>`:
`<SpeakButton lemma={result.word} size={14} className="-my-1 mx-0.5" />`.

- [ ] **Step 4: Associar**

Na linha da palavra: `<span className="flex items-center gap-1">{word}<SpeakButton lemma={word} size={14} /></span>`
no lugar de `{word}`.

- [ ] **Step 5: Tela final**

Depois de `<span className="text-[16px] font-semibold">{mistake.word}</span>`:
`<SpeakButton lemma={mistake.word} size={15} className="self-center" />`.

- [ ] **Step 6: Resumo**

O quadradinho vira `<div role="checkbox" aria-checked={on} tabIndex={0}>`, com `onClick` e
`onKeyDown` (Espaço alterna, só quando `event.target === event.currentTarget`) e `cursor-default`.
Depois da palavra: `<SpeakButton lemma={word.word} size={13} />`, numa linha com a palavra.

- [ ] **Step 7: Histórico**

A linha ganha `group`. Depois da estrela:
`<SpeakButton lemma={word.lemma} size={13} className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100" />`.

- [ ] **Step 8: Preview**

`preview/main.tsx` chama `seedPronunciations` com as palavras dos frames (`reckon`, `head out`,
`grumpy`, `wary`, `get by`, `stumble upon`, `hunch`, `knack`, `bail on`, `fed up`, `wonder`,
`figure out`, `mess up`), todas `us`.

- [ ] **Step 9: Conferir**

Run: `make test-visual` e `pnpm --filter desktop test && pnpm -r typecheck && pnpm -r lint`
Expected: PASS. Olhar cada tela no preview do navegador também.

- [ ] **Step 10: Commit**

```bash
git add apps/desktop/src/renderer
git commit -m "feat(quiz): play the word in the triage, the quiz, the summary and the history"
```

---

### Task 10: e2e e README

**Files:**
- Modify: `apps/desktop/e2e/app.spec.ts`
- Modify: `README.md`

- [ ] **Step 1: Teste e2e**

Um teste novo, depois dos de quiz:
- inicia uma sessão, manda uma legenda com duas palavras novas e `shrug`, espera os cards;
- encerra a sessão; na triagem, `speak-<palavra>` aparece nas duas palavras novas e não em `shrug`;
- clica no ícone e espera `data-playing="true"`, o que prova que o protocolo serviu o áudio e o
  Chromium o tocou;
- a tecla P também toca;
- segue até a primeira questão de lacuna: sem `speak-` na pergunta; depois de responder, o ícone
  aparece no resultado.

- [ ] **Step 2: Rodar**

Run: `make test-e2e`
Expected: PASS.

- [ ] **Step 3: README**

- em Highlights ou Features, uma linha sobre a pronúncia gravada por pessoas;
- em Security and privacy: só o lema vai ao Wikimedia;
- créditos: gravações de voluntários do Wiktionary e do Wikimedia Commons, sob CC BY-SA e outras
  licenças livres.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/e2e README.md
git commit -m "test(e2e): play the pronunciation in the triage and after a cloze"
```
