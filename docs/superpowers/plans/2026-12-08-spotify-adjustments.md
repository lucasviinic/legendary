# Ajustes do Spotify — plano de implementação

> **Para agentes:** use superpowers:subagent-driven-development (recomendado) ou
> superpowers:executing-plans para executar este plano tarefa por tarefa. Os passos usam caixas
> (`- [ ]`) para acompanhar.

**Goal:** cada sessão lê só a própria origem, o Spotify ganha um switch próprio de "Todas as
palavras", e o quiz de palavras de uma sessão do Spotify usa a frase de exemplo no lugar do verso.

**Architecture:** o `SessionService` passa a saber quais fontes pertencem à origem da sessão e
descarta o resto; o `index.ts` usa a mesma regra antes de mover o overlay. O `VocabularyService`
guarda a origem recebida em `begin` e escolhe o switch de "Todas as palavras" por ela. O
`QuizService` escolhe a frase de cada palavra pela fonte da sessão.

**Tech Stack:** Electron (main em Node), TypeScript, Zod, Vitest, Playwright, React + Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-07-content-quiz-and-chat-design.md`, seções 1, 2, 3 e 11.
Este é o primeiro de três planos. Os outros são `2026-12-08-content-rounds.md` e
`2026-12-08-quiz-chat.md`.

## Global Constraints

- Sem comentários no código, nem nos testes.
- Commits sem `Co-authored-by` (o commitlint recusa). Tipos e escopos do `commitlint.config.ts`:
  escopos `overlay`, `quiz`, `history`, `settings`, `capture`, `extension`, `pipeline`, `ai`, `db`,
  `core`, `contracts`, `native`, `deps`. Cabeçalho até 72 caracteres, linhas do corpo até 100.
- Nomes dos testes em inglês, como nos arquivos atuais. Textos da interface em português.
- Textos novos da interface, iguais ao spec: "Vídeos", "Spotify". A dica da linha continua
  "Ignora o nível. As palavras repetidas só aparecem em resumo, sem nova tradução".
- Toda mudança de tela passa primeiro pelo mockup (`design/Legendary Mockups.dc.html` e o projeto do
  Claude Design `176db64f-20f3-4236-b34e-22baf21ccdf1`) e termina com `make test-visual` e uma
  olhada na janela real.
- Testes do desktop, a partir da raiz: `pnpm --filter desktop test <arquivo> -t "<nome>"`.
  Testes dos pacotes: `pnpm --filter @legendary/<pacote> test`.
- Branch: `feat/content-quiz` (já criada, com o spec).

## Mapa de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `apps/desktop/src/main/services/session.ts` | `accepts(source)` e o filtro de origem |
| `apps/desktop/src/main/index.ts` | só move o overlay para legendas aceitas |
| `packages/contracts/src/domain.ts` | `spotifyAllWords` em `SettingsSchema` e no padrão |
| `apps/desktop/src/main/services/settings.ts` | migração de `spotifyAllWords` |
| `apps/desktop/src/main/services/vocabulary.ts` | origem em `begin` e `allWords()` |
| `apps/desktop/src/main/services/quiz.ts` | frase de exemplo nas sessões do Spotify |
| `design/Legendary Mockups.dc.html`, `design/reference/1e.png` | frame 1e com dois switches |
| `apps/desktop/src/renderer/settings/SettingsView.tsx` | os switches "Vídeos" e "Spotify" |
| `apps/desktop/src/renderer/preview/frames.tsx` | `spotifyAllWords` nos dados do 1e |
| `README.md` | Spotify, LRCLIB na privacidade e contagem de testes |

---

### Task 1: uma origem por sessão

**Files:**
- Modify: `apps/desktop/src/main/services/session.ts`
- Modify: `apps/desktop/src/main/index.ts:180-184`
- Test: `apps/desktop/src/main/services/session.test.ts`

**Interfaces:**
- Produces: `SessionService.accepts(source: Source): boolean`, verdadeiro quando a fonte pertence à
  origem da sessão atual (ou da última, com a sessão parada). `browser` aceita `netflix` e
  `youtube`, `spotify` aceita `spotify` e `audio` aceita `audio`.

- [ ] **Step 1: escreva os testes que falham**

No fim de `apps/desktop/src/main/services/session.test.ts`:

```ts
describe('one origin per session', () => {
  const line = (text: string): CaptionEvent => ({
    text,
    startedAt: 1,
    source: 'spotify',
    mediaTitle: 'Song A · Artist',
  });

  it('ignores the captions of a video during a Spotify session', async () => {
    h.session.start('spotify');
    await h.session.handleSong();
    h.session.handleCaption(caption('I reckon so.'));
    expect(h.events.cards).toEqual([]);
    expect(h.repos.sessions.list()).toEqual([]);
  });

  it('ignores Spotify lines during a browser session', () => {
    h.session.start('browser');
    h.session.handleCaption(line('She is wary.'));
    expect(h.events.cards).toEqual([]);
    expect(h.repos.sessions.list()).toEqual([]);
  });

  it('does not let a video track replace the lyrics of a Spotify session', () => {
    h.session.start('spotify');
    const useTrack = vi.spyOn(h.vocabulary, 'useTrack');
    h.session.handleTrack({ source: 'youtube', cues: ['I reckon so.'] });
    expect(useTrack).not.toHaveBeenCalled();
  });

  it('tells which sources belong to the session', () => {
    h.session.start('spotify');
    expect(h.session.accepts('spotify')).toBe(true);
    expect(h.session.accepts('youtube')).toBe(false);
  });
});
```

- [ ] **Step 2: rode e veja falhar**

Run: `pnpm --filter desktop test src/main/services/session.test.ts -t "one origin per session"`
Expected: FAIL — os dois primeiros criam sessão e card, o terceiro chama `useTrack`, e o quarto
falha com `h.session.accepts is not a function`.

- [ ] **Step 3: implemente**

Em `apps/desktop/src/main/services/session.ts`, depois das constantes:

```ts
const ORIGIN_SOURCES: Record<CaptureOrigin, readonly Source[]> = {
  browser: ['netflix', 'youtube'],
  spotify: ['spotify'],
  audio: ['audio'],
};
```

Na classe, logo depois de `status()`:

```ts
  accepts(source: Source): boolean {
    return ORIGIN_SOURCES[this.origin].includes(source);
  }
```

Troque a primeira linha de `handleCaption`:

```ts
  handleCaption(caption: CaptionEvent): void {
    if (this.state !== 'active' || !this.accepts(caption.source)) return;
```

E a última linha de `handleTrack`:

```ts
    if (this.state !== 'idle' && this.accepts(track.source)) {
      this.deps.vocabulary.useTrack(track.cues);
    }
```

Em `apps/desktop/src/main/index.ts`, troque o ouvinte de legendas da extensão:

```ts
  source.on('caption', (caption: CaptionEvent) => {
    if (!session.accepts(caption.source)) return;
    if (caption.bounds) overlay.follow(caption.bounds);
    session.handleCaption(caption);
  });
```

- [ ] **Step 4: rode e veja passar**

Run: `pnpm --filter desktop test src/main/services/session.test.ts`
Expected: PASS, incluindo os testes antigos de "Spotify songs" e "song changes outside Spotify".

- [ ] **Step 5: commit**

```bash
git add apps/desktop/src/main/services/session.ts apps/desktop/src/main/index.ts \
  apps/desktop/src/main/services/session.test.ts
git commit -m "fix(capture): keep each session to the captions of its origin" \
  -m "A YouTube tab left open during a Spotify session no longer adds its
captions, its track or the position of its window to the session."
```

---

### Task 2: switch próprio de "Todas as palavras" no Spotify

**Files:**
- Modify: `packages/contracts/src/domain.ts` (`SettingsSchema` e `defaultSettings`)
- Test: `packages/contracts/src/contracts.test.ts:163`
- Modify: `apps/desktop/src/main/services/settings.ts` (`get`)
- Test: `apps/desktop/src/main/services/settings.test.ts`
- Modify: `apps/desktop/src/main/services/vocabulary.ts`
- Modify: `apps/desktop/src/main/services/session.ts` (`start`)
- Modify: `apps/desktop/src/renderer/preview/frames.tsx:130`
- Test: `apps/desktop/src/main/services/session.test.ts`

**Interfaces:**
- Consumes: `SessionService.start(origin)` da Task 1.
- Produces:
  - `Settings.spotifyAllWords: boolean`, padrão `false`;
  - `VocabularyService.begin(options?: { keepShown?: boolean; origin?: CaptureOrigin })`. Sem
    `origin`, mantém a última.

- [ ] **Step 1: escreva os testes que falham**

Em `packages/contracts/src/contracts.test.ts`, logo depois da linha
`expect(defaultSettings.translateAllWords).toBe(false);`:

```ts
    expect(defaultSettings.spotifyAllWords).toBe(false);
```

Em `apps/desktop/src/main/services/settings.test.ts`, dentro de `describe('SettingsService')`:

```ts
  it('starts the Spotify switch from the old one, so nobody changes behavior', () => {
    const { spotifyAllWords: _spotify, ...older } = defaultSettings;
    repo.set('app', { ...older, translateAllWords: true });
    expect(service.get()).toMatchObject({ translateAllWords: true, spotifyAllWords: true });
  });

  it('keeps the Spotify switch once it was saved', () => {
    repo.set('app', { ...defaultSettings, translateAllWords: true, spotifyAllWords: false });
    expect(service.get().spotifyAllWords).toBe(false);
  });
```

No fim de `apps/desktop/src/main/services/session.test.ts`:

```ts
describe('translating every word by origin', () => {
  const line = (text: string): CaptionEvent => ({
    text,
    startedAt: 1,
    source: 'spotify',
    mediaTitle: 'Song A · Artist',
  });

  it('follows the Spotify switch in a Spotify session', async () => {
    h.settings.update({ translateAllWords: false, spotifyAllWords: true });
    h.session.start('spotify');
    await h.session.handleSong();
    h.session.handleCaption(line('The house is here.'));
    expect(h.events.cards[0]?.lemma).toBe('house');
  });

  it('keeps following it after the song changes', async () => {
    h.settings.update({ translateAllWords: false, spotifyAllWords: true });
    h.session.start('spotify');
    await h.session.handleSong();
    await h.session.handleSong();
    h.session.handleCaption(line('The house is here.'));
    expect(h.events.cards[0]?.lemma).toBe('house');
  });

  it('ignores the video switch in a Spotify session', async () => {
    h.settings.update({ translateAllWords: true, spotifyAllWords: false });
    h.session.start('spotify');
    await h.session.handleSong();
    h.session.handleCaption(line('The house is here.'));
    expect(h.events.cards).toEqual([]);
  });

  it('follows the video switch in a browser session', () => {
    h.settings.update({ translateAllWords: false, spotifyAllWords: true });
    h.session.start('browser');
    h.session.handleCaption(caption('The house is here.'));
    expect(h.events.cards).toEqual([]);
  });
});
```

- [ ] **Step 2: rode e veja falhar**

Run: `pnpm --filter @legendary/contracts test`
Expected: FAIL — `expected undefined to be false`.

Run: `pnpm --filter desktop test src/main/services/settings.test.ts src/main/services/session.test.ts -t "Spotify switch|by origin"`
Expected: FAIL — `spotifyAllWords` não existe, e a sessão do Spotify segue `translateAllWords`.

- [ ] **Step 3: implemente o contrato**

Em `packages/contracts/src/domain.ts`, no `SettingsSchema`, logo depois de
`translateAllWords: z.boolean(),`:

```ts
  spotifyAllWords: z.boolean(),
```

Em `defaultSettings`, logo depois de `translateAllWords: false,`:

```ts
  spotifyAllWords: false,
```

Em `apps/desktop/src/renderer/preview/frames.tsx`, nos dados de ajustes, logo depois de
`translateAllWords: false,`:

```ts
    spotifyAllWords: false,
```

- [ ] **Step 4: implemente a migração**

Em `apps/desktop/src/main/services/settings.ts`, antes da classe:

```ts
const withSpotifySwitch = (stored: Partial<Settings> | undefined) =>
  stored?.spotifyAllWords === undefined && stored?.translateAllWords !== undefined
    ? { ...stored, spotifyAllWords: stored.translateAllWords }
    : stored;
```

E troque `get()`:

```ts
  get(): Settings {
    if (!this.cached) {
      const stored = this.deps.repo.get(SETTINGS_KEY) as Partial<Settings> | undefined;
      this.cached = SettingsSchema.parse({ ...defaultSettings, ...withSpotifySwitch(stored) });
    }
    return this.cached;
  }
```

- [ ] **Step 5: implemente a escolha por origem no vocabulário**

Em `apps/desktop/src/main/services/vocabulary.ts`:

1. Acrescente `CaptureOrigin` ao `import type` de `@legendary/contracts`.
2. Acrescente o campo, junto dos outros campos privados:

```ts
  private origin: CaptureOrigin = 'browser';
```

3. Troque a assinatura e a primeira linha de `begin`:

```ts
  begin(options: { keepShown?: boolean; origin?: CaptureOrigin } = {}): void {
    if (options.origin) this.origin = options.origin;
```

4. Acrescente, logo depois de `useTrack`:

```ts
  private allWords(): boolean {
    const { translateAllWords, spotifyAllWords } = this.deps.settings.get();
    return this.origin === 'spotify' ? spotifyAllWords : translateAllWords;
  }
```

5. Em `handleCaption`, troque o início até o fim do `for`:

```ts
  handleCaption(sessionId: number, text: string): void {
    this.enterSession(sessionId);
    this.recentCaptions = [...this.recentCaptions, text].slice(-RECENT_CAPTIONS);
    this.confirmTrack(text);
    const { level } = this.deps.settings.get();
    const allWords = this.allWords();
    const now = this.deps.now();
    const candidates = this.deps.pipeline(text, {
      cut: this.cutFor(level),
      known: this.known,
      sessionCounts: this.counts,
      mediaCounts: this.mediaCounts,
      allWords,
    });

    for (const found of this.countSearched(text, candidates)) {
      const candidate = this.withReview(allWords ? this.withKnownClass(found) : found, allWords);
      if (!candidate) continue;
      const key = wordKey(candidate.lemma, candidate.pos);
      this.counts.set(key, candidate.count);
      const entry = this.entries.get(key);
      if (entry?.shownAt != null) {
        entry.count = candidate.count;
        this.persistCount(entry);
        this.announceReturn(entry);
      } else if (entry) {
        Object.assign(entry, candidate, { queuedAt: now });
      } else {
        const fresh = newEntry(candidate, now);
        this.entries.set(key, fresh);
        if (allWords && this.deps.repos.senses.findByLemmaPos(fresh.lemma, fresh.pos)) {
          this.showAsSummary(fresh, now);
        }
      }
    }
    this.drain(now, text);
  }
```

6. Em `prepareTrack`, troque as primeiras linhas:

```ts
    const { level } = this.deps.settings.get();
    const context = {
      cut: this.cutFor(level),
      known: this.known,
      sessionCounts: new Map<string, number>(),
      allWords: this.allWords(),
    };
```

7. Em `announceReturn`, troque as duas primeiras linhas por:

```ts
    const climbs = this.allWords() && !this.known.has(entry.lemma);
```

8. Em `drain`, troque o começo e a chamada final:

```ts
    const { cardsAtOnce, highlightSubtitles } = this.deps.settings.get();
    const allWords = this.allWords();
    const patience = allWords ? ALL_WORDS_WAITING_MS : WAITING_TTL_MS;
    const waiting: Entry[] = [];
    for (const [key, entry] of this.entries) {
      if (entry.shownAt != null) continue;
      if (now - entry.queuedAt <= patience) waiting.push(entry);
      else if (allWords) this.showAsSummary(entry, now);
      else this.entries.delete(key);
    }
```

```ts
    this.translateAhead(allWords ? waiting : waiting.slice(0, AHEAD_WORDS + cardsAtOnce - 1));
```

9. Confira que não sobrou `translateAllWords` em `vocabulary.ts` fora de `allWords()`:

Run: `grep -n translateAllWords apps/desktop/src/main/services/vocabulary.ts`
Expected: só a linha de `allWords()`.

Em `apps/desktop/src/main/services/session.ts`, em `start`, troque `this.deps.vocabulary.begin();`
por:

```ts
    this.deps.vocabulary.begin({ origin });
```

- [ ] **Step 6: rode e veja passar**

Run: `pnpm --filter @legendary/contracts test && pnpm --filter desktop test`
Expected: PASS em tudo, incluindo `translating every word` e `translating only the words of the
level`.

Run: `pnpm -r typecheck`
Expected: sem erros.

- [ ] **Step 7: commit**

```bash
git add packages/contracts/src/domain.ts packages/contracts/src/contracts.test.ts \
  apps/desktop/src/main/services/settings.ts apps/desktop/src/main/services/settings.test.ts \
  apps/desktop/src/main/services/vocabulary.ts apps/desktop/src/main/services/session.ts \
  apps/desktop/src/main/services/session.test.ts apps/desktop/src/renderer/preview/frames.tsx
git commit -m "feat(settings): choose every word for Spotify on its own" \
  -m "The current switch now applies to Netflix and YouTube. The Spotify switch starts
from its saved value, so nobody changes behavior."
```

---

### Task 3: frase de exemplo no quiz de palavras do Spotify

**Files:**
- Modify: `apps/desktop/src/main/services/quiz.ts` (`SessionInfo`, `create`, `toQuizWord`,
  `contextFor`)
- Test: `apps/desktop/src/main/services/quiz.test.ts`

**Interfaces:**
- Produces: `SessionInfo` passa a ter `source: Source`.

- [ ] **Step 1: escreva os testes que falham**

Em `apps/desktop/src/main/services/quiz.test.ts`, troque a assinatura e o `create` de `seedSession`:

```ts
function seedSession(
  harness: Harness,
  words: readonly string[] = WORDS,
  source: 'netflix' | 'spotify' = 'netflix',
): number {
  const sessionId = harness.repos.sessions.create({
    title: source === 'spotify' ? 'Song A · Artist' : 'Northbound · T1E3',
    source,
    startedAt: harness.clock.now,
  }).id;
```

Acrescente aos imports `import type { LLMProvider } from '../ai/types';` e, no fim do arquivo:

```ts
describe('a Spotify session', () => {
  it('sends the example of each word to the AI, not the verse', async () => {
    const generateQuiz = vi.fn<LLMProvider['generateQuiz']>(async () => []);
    h.close();
    h = createHarness({ provider: fakeProvider({ generateQuiz }) });
    const sessionId = seedSession(h, WORDS, 'spotify');
    await h.quiz.create(sessionId, senseIds(h, sessionId));
    const [words] = generateQuiz.mock.calls[0]!;
    expect(words.map((word) => word.sentence)).toEqual(WORDS.map((lemma) => `Example ${lemma}.`));
  });

  it('fills the gap in the example and does not credit the song for it', async () => {
    const sessionId = seedSession(h, WORDS, 'spotify');
    const quiz = await h.quiz.create(sessionId, senseIds(h, sessionId));
    const cloze = quiz.questions.find((question) => question.type === 'cloze');
    expect(cloze?.prompt).toContain('Example ____.');
    expect(cloze?.context).toBeNull();
  });

  it('keeps the scene sentence in a video session', async () => {
    const sessionId = seedSession(h);
    const quiz = await h.quiz.create(sessionId, senseIds(h, sessionId));
    const cloze = quiz.questions.find((question) => question.type === 'cloze');
    expect(cloze?.prompt).toContain('They said ____ today.');
  });
});
```

- [ ] **Step 2: rode e veja falhar**

Run: `pnpm --filter desktop test src/main/services/quiz.test.ts -t "a Spotify session"`
Expected: FAIL — as frases vêm de `They said … today.` e o contexto é `Song A · Artist · 00:12`.

- [ ] **Step 3: implemente**

Em `apps/desktop/src/main/services/quiz.ts`:

1. Acrescente `type Source` ao import de `@legendary/contracts`.
2. Troque o tipo:

```ts
type SessionInfo = { id: number; title: string; startedAt: number; source: Source };
```

3. Em `create`, troque a linha das palavras:

```ts
    const words = senses.map((sense) => this.toQuizWord(sense, session));
```

4. Troque `toQuizWord` e acrescente `sentenceFor` logo depois dele:

```ts
  private toQuizWord(sense: WordSense, session: SessionInfo): FallbackWord {
    return {
      word: sense.lemma,
      translation: sense.translation,
      explanation: sense.explanation,
      sentence: this.sentenceFor(sense, session),
      surface: sense.lemma,
    };
  }

  private sentenceFor(sense: WordSense, session: SessionInfo): string {
    if (session.source === 'spotify') return sense.exampleEn;
    const { sessionWords } = this.deps.repos;
    const context =
      sessionWords.forSense(session.id, sense.id) ?? sessionWords.latestForSense(sense.id);
    return context?.contextSentence ?? sense.exampleEn;
  }
```

5. Em `contextFor`, troque a primeira linha:

```ts
    if (draft.type !== 'cloze' || session.source === 'spotify') return null;
```

- [ ] **Step 4: rode e veja passar**

Run: `pnpm --filter desktop test src/main/services/quiz.test.ts`
Expected: PASS, incluindo `adds where the sentence came from to a cloze question`.

- [ ] **Step 5: commit**

```bash
git add apps/desktop/src/main/services/quiz.ts apps/desktop/src/main/services/quiz.test.ts
git commit -m "fix(quiz): quiz Spotify words with their example, not the verse" \
  -m "The word quiz is about the word. Quizzing it with the verse turned the question
into remembering the song."
```

---

### Task 4: frame 1e e a tela de Ajustes

**Files:**
- Modify: `design/Legendary Mockups.dc.html` (frame 1e e o estado do componente)
- Modify: `design/reference/1e.png` (gerado)
- Modify: `apps/desktop/src/renderer/settings/SettingsView.tsx:176-187`

**Interfaces:**
- Consumes: `Settings.spotifyAllWords` da Task 2.

- [ ] **Step 1: mockup local**

Em `design/Legendary Mockups.dc.html`, no frame 1e, troque o bloco que fica à direita do rótulo
"Todas as palavras" (começa em `<div style="display:flex;align-items:center;gap:10px"><span
onClick="{{ toggleAll }}"` e termina na dica "…sem nova tradução</span></div>`) por:

```html
<div style="display:flex;flex-direction:column;gap:8px"><div style="display:flex;align-items:center;gap:18px"><div style="display:flex;align-items:center;gap:8px"><span onClick="{{ toggleAll }}" style="flex:none;width:32px;height:19px;border-radius:10px;cursor:pointer;position:relative;background:{{ allTrack }};transition:background .2s"><span style="position:absolute;top:2px;left:{{ allKnob }};width:15px;height:15px;border-radius:50%;background:#fff;transition:left .2s"></span></span><span style="color:rgba(255,255,255,.85)">Vídeos</span></div><div style="display:flex;align-items:center;gap:8px"><span onClick="{{ toggleSpotifyAll }}" style="flex:none;width:32px;height:19px;border-radius:10px;cursor:pointer;position:relative;background:{{ spotifyAllTrack }};transition:background .2s"><span style="position:absolute;top:2px;left:{{ spotifyAllKnob }};width:15px;height:15px;border-radius:50%;background:#fff;transition:left .2s"></span></span><span style="color:rgba(255,255,255,.85)">Spotify</span></div></div><span style="font-size:12px;color:rgba(255,255,255,.55)">Ignora o nível. As palavras repetidas só aparecem em resumo, sem nova tradução</span></div>
```

No `state` do componente, troque `all: false, rewind: false,` por
`all: false, spotifyAll: false, rewind: false,`. No objeto devolvido ao template, logo depois de
`allKnob: s.all ? '15px' : '2px',`, acrescente:

```js
      toggleSpotifyAll: () => this.setState({ spotifyAll: !s.spotifyAll }), spotifyAllTrack: s.spotifyAll ? '#32D74B' : 'rgba(255,255,255,.2)', spotifyAllKnob: s.spotifyAll ? '15px' : '2px',
```

Abra o arquivo no Chrome e confira o frame 1e: os dois switches lado a lado, cada um com o nome à
direita, e a dica embaixo. Clique nos dois e veja cada um mudar sozinho.

- [ ] **Step 2: gere o PNG de referência**

Run: `pnpm --filter desktop design:capture`
Expected: termina sem erro e `git status` mostra só `design/reference/1e.png` alterado entre os
PNGs. Se outro PNG mudar, pare e descubra por quê antes de seguir.

- [ ] **Step 3: veja o teste visual falhar**

Run: `make test-visual`
Expected: FAIL só no `frame 1e matches the mockup`.

- [ ] **Step 4: implemente a tela**

Em `apps/desktop/src/renderer/settings/SettingsView.tsx`, troque o `Row` "Todas as palavras":

```tsx
        <Row label="Todas as palavras">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-[18px]">
              <div className="flex items-center gap-2">
                <Toggle
                  on={settings.translateAllWords}
                  label="Traduzir todas as palavras dos vídeos"
                  onChange={(translateAllWords) => onChange?.({ translateAllWords })}
                />
                <span className="text-white/85">Vídeos</span>
              </div>
              <div className="flex items-center gap-2">
                <Toggle
                  on={settings.spotifyAllWords}
                  label="Traduzir todas as palavras do Spotify"
                  onChange={(spotifyAllWords) => onChange?.({ spotifyAllWords })}
                />
                <span className="text-white/85">Spotify</span>
              </div>
            </div>
            <span className="text-[12px] text-white/55">
              Ignora o nível. As palavras repetidas só aparecem em resumo, sem nova tradução
            </span>
          </div>
        </Row>
```

- [ ] **Step 5: rode o teste visual**

Run: `make test-visual`
Expected: PASS nos 15 frames. Se o 1e passar do limite, compare o PNG do teste com o de referência
e ajuste espaçamentos no componente, nunca no mockup.

- [ ] **Step 6: olhe a janela real**

Run: `make dev`, abra Ajustes pelo menu e confira os dois switches: cada um muda só o próprio
valor, a janela cresce o necessário e nada fica cortado. Feche o app.

- [ ] **Step 7: commit**

```bash
git add "design/Legendary Mockups.dc.html" design/reference/1e.png \
  apps/desktop/src/renderer/settings/SettingsView.tsx
git commit -m "feat(settings): show the switches for videos and for Spotify"
```

---

### Task 5: Claude Design, README e verificação final

**Files:**
- Remote: projeto do Claude Design `176db64f-20f3-4236-b34e-22baf21ccdf1`,
  `Legendary Mockups.dc.html`
- Modify: `README.md`

- [ ] **Step 1: confira o remoto antes de enviar**

Leia o remoto com `mcp__claude_design__read_file` e compare com
`git show f933df1:"design/Legendary Mockups.dc.html"`. Eles precisam ser iguais (etag esperado
`1795483675465776`). Se forem diferentes, pare e mostre a diferença ao usuário: alguém mudou o
mockup no Claude Design, e a mudança precisa entrar na cópia local antes.

- [ ] **Step 2: envie o mockup**

Chame `mcp__claude_design__get_claude_design_prompt`, depois `mcp__claude_design__finalize_plan`
com `writes: ["Legendary Mockups.dc.html"]` e `mcp__claude_design__write_files` com o arquivo local
inteiro e `if_match` igual ao etag lido. Leia de volta e confira que o SHA-256 do remoto é igual ao
de `design/Legendary Mockups.dc.html`. Atualize a memória `legendary-design-source` com o etag novo.

- [ ] **Step 3: README**

Em `README.md`:

1. No subtítulo, troque "reads Netflix and YouTube subtitles in real time" por "reads Netflix and
   YouTube subtitles, and the lyrics of songs playing in Spotify, in real time".
2. Em "How it works", acrescente ao fim da lista:

```markdown
5. In Spotify, pick "Spotify" in the menu and play a song in English. Each line becomes a subtitle
   when it is sung, with the synced lyrics from LRCLIB, and each song gets its own session.
```

3. Em "Security and privacy", depois do item sobre o YouTube:

```markdown
- In a Spotify session, the app reads the song playing through AppleScript and sends its name,
  artist, album and length to LRCLIB to fetch the synced lyrics. Nothing else about you goes along.
```

4. Na seção "Every word, and more than one card at a time", depois da primeira frase:

```markdown
Videos and Spotify have separate switches, so you can see every word of a song and keep only the
words of your level in a show.
```

5. Atualize os totais de testes no "Highlights" e na tabela de "Testing" com o que o
   `make test` mostrar: some os `Tests N passed` dos quatro pacotes.

- [ ] **Step 4: verificação**

Run: `make ci && make test-visual && make test-e2e`
Expected: tudo passa.

- [ ] **Step 5: commit**

```bash
git add README.md
git commit -m "docs: describe Spotify sessions and their switch in the readme"
```

- [ ] **Step 6: teste real com o usuário**

Peça ao usuário: `make dev`, ligar só o switch "Spotify" em Ajustes, escolher "Spotify" no menu,
tocar uma música em inglês e conferir que palavras abaixo do nível viram card. Depois, com uma aba
do YouTube tocando com legenda, conferir que nenhuma legenda do vídeo entra na sessão. No fim,
encerrar e conferir que a lacuna do quiz usa uma frase de exemplo, não o verso.
