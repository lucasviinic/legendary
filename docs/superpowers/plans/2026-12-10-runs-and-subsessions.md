# Corridas e subsessões — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transformar uma sessão em uma "corrida" longa (⌘⇧L → ⌘⇧E) que contém várias subsessões (uma por conteúdo/plataforma), com histórico agrupado e escolha de quiz do dia × por subsessão.

**Architecture:** Nova tabela `runs`; cada linha de `sessions` vira uma subsessão com `runId`. O `SessionService` passa a fatiar por título/fonte no navegador (generalizando o `closeSong` do Spotify). Quiz e histórico ganham variantes de nível de corrida reaproveitando o que já existe. Ajustes de UX (barra/tray/abas) ao final.

**Tech Stack:** TypeScript strict, Electron 45, better-sqlite3 + Drizzle ORM, Zod 4 (contracts), React 19 (renderers), Vitest (unidade/integração), Playwright (e2e/visual).

**Spec:** `docs/superpowers/specs/2026-12-10-runs-and-subsessions-design.md`

## Global Constraints

- TypeScript 6 em `strict`. Sem `any` não justificado.
- Toda mensagem IPC / resposta de IA / protocolo é validada por Zod em `packages/contracts`.
- Só o main process toca banco, rede e chave; renderers falam por IPC tipado.
- Migrações: editar o schema em `packages/db/src/schema.ts`, gerar com `make db-generate`, aplicar com `make db-migrate`. Nunca editar SQL gerado à mão a menos que a migração precise de passo de dados (data migration) — nesse caso, completar o `.sql` gerado.
- Commits em Conventional Commits. **O repo proíbe trailer `Co-authored-by`** (commitlint `no-co-authored-by`) — não incluir.
- Rodar `make ci` (lint + types + unit/integration) antes de cada commit de tarefa lógica.
- UI é verificada por regressão visual contra `design/reference` (`make test-visual`); a fonte de verdade é o mockup do Claude Design em `design/`.

---

## File Structure

**Banco / contratos**
- `packages/db/src/schema.ts` — tabela `runs`, `sessions.runId`, `quizzes.runId` (+ `sessionId` nullable).
- `packages/db/migrations/0003_runs.sql` — gerada + passo de dados (backfill).
- `packages/contracts/src/domain.ts` — `HistoryRun`, `HistoryList.runs`, escopo `run`, `RunSummary`.
- `packages/contracts/src/ipc.ts` — canais de corrida (`quiz:run-*`, `session:stop` devolve runId, `run:summary`).

**Main**
- `apps/desktop/src/main/db/repositories/runs.ts` — novo repositório de corridas.
- `apps/desktop/src/main/db/repositories/sessions.ts` — `create` recebe `runId`; `listForRun`.
- `apps/desktop/src/main/db/repositories/quizzes.ts` — `createForRun`, `latestFinishedForRun`.
- `apps/desktop/src/main/db/repositories/history.ts` — agregação por corrida (escopo `run`).
- `apps/desktop/src/main/services/session.ts` — corrida + fatiamento de subsessão.
- `apps/desktop/src/main/services/quiz.ts` — `summaryForRun`, `triageForRun`, `createForRun`.
- `apps/desktop/src/main/services/history.ts` — `list()` agrupado.
- `apps/desktop/src/main/app/tray.ts` — estado de atenção (vermelho).
- `apps/desktop/src/main/index.ts` — `stopSession` abre resumo da corrida; ligação da tray ao `notice`.
- `apps/desktop/src/main/windows/quiz.ts` — abrir o resumo da corrida.

**Renderer**
- `apps/desktop/src/renderer/quiz/RunSummaryView.tsx` — resumo da corrida (hub de escolha).
- `apps/desktop/src/renderer/quiz/App.tsx` / `store.ts` — fluxo de corrida × subsessão.
- `apps/desktop/src/renderer/history/HistoryView.tsx` — lista agrupada corrida → subsessões.
- `apps/desktop/src/renderer/overlay/status-bar-mode.ts` — "oculta" totalmente oculta.
- `apps/desktop/src/renderer/settings/SettingsView.tsx` — abas IA/Cards/Sessão/Avançado + toggle da barra.

---

## Phase 0 — Modelo de dados

### Task 1: Tabela `runs`, `sessions.runId`, `quizzes.runId` + migração com backfill

**Files:**
- Modify: `packages/db/src/schema.ts:34-78`
- Create: `packages/db/migrations/0003_runs.sql` (via `make db-generate`, depois completar o backfill)
- Test: `apps/desktop/src/main/db/repositories/runs.test.ts`
- Create: `apps/desktop/src/main/db/repositories/runs.ts`
- Modify: `apps/desktop/src/main/db/repositories/sessions.ts`, `apps/desktop/src/main/db/repositories/index.ts`

**Interfaces:**
- Produces:
  - `runs` table: `{ id, startedAt, endedAt }`.
  - `runsRepository(db)` → `{ create(startedAt: number): RunRow; end(id: number, endedAt: number): void; byId(id: number): RunRow | undefined; list(): RunRow[] }` com `RunRow = { id: number; startedAt: number; endedAt: number | null }`.
  - `sessionsRepository(db).create({ runId, title, source, startedAt })` — assinatura ganha `runId`.
  - `sessionsRepository(db).listForRun(runId: number): SessionRow[]`.

- [ ] **Step 1: Escrever schema das colunas novas**

Em `packages/db/src/schema.ts`, adicionar antes de `sessions`:

```ts
export const runs = sqliteTable('runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  startedAt: integer('started_at').notNull(),
  endedAt: integer('ended_at'),
});
```

Em `sessions`, adicionar:

```ts
  runId: integer('run_id')
    .notNull()
    .references(() => runs.id, { onDelete: 'cascade' }),
```

Em `quizzes`, trocar `sessionId` para nullable e adicionar `runId`:

```ts
  sessionId: integer('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
  runId: integer('run_id').references(() => runs.id, { onDelete: 'cascade' }),
```

- [ ] **Step 2: Gerar a migração**

Run: `make db-generate`
Expected: cria `packages/db/migrations/0003_<nome>.sql` com `CREATE TABLE runs`, `ALTER TABLE sessions ADD run_id`, e a recriação da tabela `quizzes` (SQLite recria a tabela ao mudar nullability).

- [ ] **Step 3: Completar o backfill na migração**

SQLite não permite `ADD COLUMN ... NOT NULL` sem default em tabela com linhas. Ajustar o `.sql` gerado para a ordem: (a) `CREATE TABLE runs`; (b) inserir uma corrida por sessão existente preservando tempos; (c) adicionar `run_id` e popular. Padrão seguro (recriação de tabela):

```sql
CREATE TABLE runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);

INSERT INTO runs (id, started_at, ended_at)
  SELECT id, started_at, ended_at FROM sessions;

ALTER TABLE sessions ADD COLUMN run_id INTEGER REFERENCES runs(id) ON DELETE CASCADE;
UPDATE sessions SET run_id = id;
```

(Como cada sessão vira sua própria corrida, reusar o `id` da sessão como `id` da corrida é lícito e torna o backfill trivial. Confirmar que o `AUTOINCREMENT` de `runs` continua a partir do maior id — o `sqlite_sequence` é atualizado pelos INSERTs.)

Para `quizzes`, manter o bloco de recriação que o drizzle-kit gerou (tabela nova com `session_id` nullable + `run_id`), copiando os dados antigos com `run_id = NULL`.

- [ ] **Step 4: Escrever o repositório de corridas + teste**

Criar `apps/desktop/src/main/db/repositories/runs.ts` seguindo o padrão de `sessions.ts`:

```ts
import { desc, eq } from 'drizzle-orm';
import { runs } from '@melro/db';
import type { Db } from './index';

export type RunRow = typeof runs.$inferSelect;

export function runsRepository(db: Db) {
  return {
    create: (startedAt: number): RunRow =>
      db.insert(runs).values({ startedAt }).returning().get(),
    end(id: number, endedAt: number) {
      db.update(runs).set({ endedAt }).where(eq(runs.id, id)).run();
    },
    byId: (id: number) => db.select().from(runs).where(eq(runs.id, id)).get(),
    list: (): RunRow[] => db.select().from(runs).orderBy(desc(runs.startedAt)).all(),
  };
}
```

Teste `runs.test.ts` (seguir o setup de banco em memória dos outros `*.test.ts` de repositório):

```ts
it('cria, busca e encerra uma corrida', () => {
  const run = repos.runs.create(1000);
  expect(run.endedAt).toBeNull();
  repos.runs.end(run.id, 2000);
  expect(repos.runs.byId(run.id)?.endedAt).toBe(2000);
});
```

- [ ] **Step 5: Ajustar `sessionsRepository`**

`create` passa a exigir `runId`; adicionar `listForRun`:

```ts
create: (session: NewSession): SessionRow => db.insert(sessions).values(session).returning().get(),
listForRun: (runId: number): SessionRow[] =>
  db.select().from(sessions).where(eq(sessions.runId, runId)).orderBy(asc(sessions.startedAt)).all(),
```

`NewSession` já é `typeof sessions.$inferInsert`, então `runId` entra automaticamente. Registrar `runs` em `repositories/index.ts`.

- [ ] **Step 6: Rodar unidade + migração**

Run: `make db-migrate && make ci`
Expected: migração aplica sem erro num banco com dados; testes de repositório passam.

- [ ] **Step 7: Commit**

```bash
git add packages/db apps/desktop/src/main/db
git commit -m "feat(db): add runs table and subsession foreign keys"
```

---

## Phase 1 — Ciclo de vida da corrida

### Task 2: `SessionService` cria a corrida no start e fecha no stop

**Files:**
- Modify: `apps/desktop/src/main/services/session.ts`
- Test: `apps/desktop/src/main/services/session.test.ts`

**Interfaces:**
- Consumes: `repos.runs.create/end` (Task 1), `repos.sessions.create({ runId, ... })`.
- Produces: `SessionService.stop(): Promise<number | null>` passa a devolver o **runId** (ou null se nenhuma subsessão produtiva). Novo campo privado `runId: number | null`.

- [ ] **Step 1: Teste — start cria corrida, stop a encerra e devolve runId**

```ts
it('abre uma corrida no start e a encerra no stop devolvendo o runId', async () => {
  service.start('browser');
  service.handleCaption(caption({ text: 'a grumpy man', mediaTitle: 'Ep 1' }));
  // ...produz pelo menos uma palavra via fake vocabulary...
  const runId = await service.stop();
  expect(runId).not.toBeNull();
  expect(repos.runs.byId(runId!)?.endedAt).not.toBeNull();
});
```

- [ ] **Step 2: Rodar o teste e ver falhar**

Run: `pnpm --filter desktop test session`
Expected: FAIL — `stop` ainda devolve sessionId; nenhuma corrida criada.

- [ ] **Step 3: Implementar criação/encerramento da corrida**

Em `start()`: `this.runId = this.deps.repos.runs.create(now).id;`. Em `ensureSession`, passar `runId: this.runId!` no `sessions.create`. Em `stop()`: após fechar a subsessão corrente, `if (this.runId !== null) this.deps.repos.runs.end(this.runId, this.deps.now());` e retornar `this.runId` quando houve subsessão produtiva, senão `null`. Resetar `this.runId = null` no fim.

- [ ] **Step 4: Rodar o teste e ver passar**

Run: `pnpm --filter desktop test session`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/services/session.ts apps/desktop/src/main/services/session.test.ts
git commit -m "feat(session): open a run on start and close it on stop"
```

### Task 3: Fatiar subsessão por título/fonte no navegador

**Files:**
- Modify: `apps/desktop/src/main/services/session.ts` (`ensureSession`, generalizar `closeSong` → `closeSubsession`)
- Test: `apps/desktop/src/main/services/session.test.ts`

**Interfaces:**
- Consumes: Task 2.
- Produces: comportamento — dentro de uma corrida ativa, legenda com `(source, título)` diferente da subsessão corrente fecha a atual e abre outra sob o mesmo `runId`.

- [ ] **Step 1: Teste — troca de título gera duas subsessões na mesma corrida**

```ts
it('divide em subsessões ao trocar o título do vídeo', async () => {
  service.start('browser');
  service.handleCaption(caption({ text: 'a grumpy man', mediaTitle: 'Ep 1' }));
  service.handleCaption(caption({ text: 'she was wary', mediaTitle: 'Ep 2' }));
  const runId = await service.stop();
  const subs = repos.sessions.listForRun(runId!);
  expect(subs).toHaveLength(2);
  expect(subs.map((s) => s.title)).toEqual(['Ep 1', 'Ep 2']);
});

it('divide ao trocar de fonte mesmo sem título', async () => {
  service.start('browser');
  service.handleCaption(caption({ source: 'youtube', text: 'a grumpy man' }));
  service.handleCaption(caption({ source: 'netflix', text: 'she was wary' }));
  const runId = await service.stop();
  expect(repos.sessions.listForRun(runId!).map((s) => s.source)).toEqual(['youtube', 'netflix']);
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test session`
Expected: FAIL — hoje `ensureSession` só faz `setTitle` (uma subsessão).

- [ ] **Step 3: Implementar o fatiamento**

Renomear `closeSong` → `closeSubsession` (manter o que faz: flush, soma `earlierWords`, `sessions.end`, reset de `sessionId`/`title`, `rowStartedAt`, `vocabulary.begin({ keepShown: true })`). Em `ensureSession`, quando já há `sessionId` e `(caption.source !== this.source || (title && title !== this.title))`, disparar `closeSubsession(now)` pela serialização `switching`/`waiting` (mesmo caminho que `handleSong` usa) antes de criar a nova linha. `handleSong` passa a chamar `closeSubsession`.

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test session`
Expected: PASS (incluindo os testes de Spotify já existentes — a renomeação não muda o comportamento dele).

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/services/session.ts apps/desktop/src/main/services/session.test.ts
git commit -m "feat(session): split a run into subsessions by title or source"
```

### Task 4: Descartar subsessão vazia (conteúdo em português)

**Files:**
- Modify: `apps/desktop/src/main/services/session.ts` (`closeSubsession`)
- Modify: `apps/desktop/src/main/db/repositories/sessions.ts` (`delete`), `sessionWords` count helper
- Test: `apps/desktop/src/main/services/session.test.ts`

**Interfaces:**
- Consumes: Task 3.
- Produces: `sessionsRepository.remove(id: number): void`; comportamento — subsessão sem nenhum `session_words` é apagada ao fechar.

- [ ] **Step 1: Teste — subsessão sem palavra nova não vira registro**

```ts
it('descarta subsessão que não gerou nenhuma palavra', async () => {
  service.start('browser');
  // conteúdo em português: o fake vocabulary não produz palavra nova
  service.handleCaption(caption({ text: 'ele estava zangado', mediaTitle: 'Vídeo PT' }));
  service.handleCaption(caption({ text: 'a grumpy man', mediaTitle: 'Ep EN' })); // produz palavra
  const runId = await service.stop();
  const subs = repos.sessions.listForRun(runId!);
  expect(subs.map((s) => s.title)).toEqual(['Ep EN']);
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test session`
Expected: FAIL — hoje a linha vazia fica.

- [ ] **Step 3: Implementar o descarte**

Adicionar `remove(id)` em `sessionsRepository` (`db.delete(sessions).where(eq(sessions.id, id)).run()`; a cascata de `session_words` é vazia). Adicionar `sessionWords.countForSession(id)` se ainda não existir. Em `closeSubsession`, após o flush: `if (this.sessionId !== null && repos.sessionWords.countForSession(this.sessionId) === 0) repos.sessions.remove(this.sessionId);` em vez de `sessions.end`. Garantir que a contagem `earlierWords` não conte palavras de subsessão descartada (a subsessão descartada tem 0 palavras por definição).

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test session && make ci`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/services/session.ts apps/desktop/src/main/db/repositories/sessions.ts
git commit -m "feat(session): drop empty subsessions (e.g. non-English content)"
```

---

## Phase 2 — Quiz de corrida

### Task 5: Contratos e repositório de quiz por corrida

**Files:**
- Modify: `packages/contracts/src/ipc.ts` (canais de corrida)
- Modify: `apps/desktop/src/main/db/repositories/quizzes.ts`
- Test: `apps/desktop/src/main/db/repositories/quizzes.test.ts` (ou um novo)

**Interfaces:**
- Produces:
  - `quizzesRepository.createForRun(runId: number, createdAt: number): QuizRow` (insere com `runId`, `sessionId` null).
  - `quizzesRepository.latestFinishedForRun(runId: number): QuizRow | undefined`.
  - Canais IPC: `quiz:run-triage` `{ runId }` → `TriageWord[]`; `quiz:run-summary` `{ runId }` → `QuizSummary`; `quiz:run-get` `{ runId, senseIds }` → `QuizView`.

- [ ] **Step 1: Teste — createForRun persiste com runId e sem sessionId**

```ts
it('cria quiz de corrida com runId e sem sessionId', () => {
  const quiz = repos.quizzes.createForRun(run.id, 1000);
  expect(quiz.runId).toBe(run.id);
  expect(quiz.sessionId).toBeNull();
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test quizzes`
Expected: FAIL — método não existe.

- [ ] **Step 3: Implementar repositório + contratos**

Adicionar `createForRun`/`latestFinishedForRun` no repositório (espelhar `create`/`latestFinished`, trocando a coluna). Em `ipc.ts`, adicionar os três canais de corrida reusando `TriageWordSchema`/`QuizSummarySchema`/`QuizViewSchema`.

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test quizzes`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/ipc.ts apps/desktop/src/main/db/repositories/quizzes.ts apps/desktop/src/main/db/repositories/quizzes.test.ts
git commit -m "feat(quiz): run-level quiz repository and ipc channels"
```

### Task 6: `QuizService` — summary/triage/create de corrida

**Files:**
- Modify: `apps/desktop/src/main/services/quiz.ts`
- Modify: `apps/desktop/src/main/index.ts` (ligar os canais de corrida)
- Test: `apps/desktop/src/main/services/quiz.test.ts`

**Interfaces:**
- Consumes: Task 5, `repos.sessions.listForRun`.
- Produces: `QuizService.summaryForRun(runId)`, `QuizService.triageForRun(runId)`, `QuizService.createForRun(runId, senseIds)`.

- [ ] **Step 1: Teste — triageForRun deduplica por senseId somando contagens**

```ts
it('une subsessões da corrida deduplicando por senseId', () => {
  // senseId 7 aparece em duas subsessões (count 1 e 2), senseId 8 em uma (count 1)
  const triage = quiz.triageForRun(run.id);
  const seven = triage.find((w) => w.senseId === 7)!;
  expect(seven.count).toBe(3);
  expect(triage.map((w) => w.senseId).sort()).toEqual([7, 8]);
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test quiz`
Expected: FAIL — método não existe.

- [ ] **Step 3: Implementar as variantes de corrida**

`triageForRun(runId)`: `repos.sessions.listForRun(runId)` → juntar `repos.sessionWords.listForSession` de cada, deduplicar por `senseId` (somar `count`; contexto da menor `firstSeenAt`), e reusar a montagem de `TriageWord` que o `triage(sessionId)` já faz. `summaryForRun` agrega duração (runs.byId: `endedAt-startedAt`), título = rótulo de data da corrida, e a lista de palavras. `createForRun(runId, senseIds)`: igual a `create`, mas `repos.quizzes.createForRun` e o contexto de cada palavra vem da subsessão da primeira aparição (usar `sessionWords.latestForSense`/`forSense` com a subsessão encontrada). Ligar `quiz:run-triage/summary/get` em `index.ts`.

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test quiz && make ci`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/services/quiz.ts apps/desktop/src/main/services/quiz.test.ts apps/desktop/src/main/index.ts
git commit -m "feat(quiz): run-level summary, triage and create"
```

---

## Phase 3 — Histórico agrupado

### Task 7: Contratos `HistoryRun`, escopo `run`, e agregação no repositório

**Files:**
- Modify: `packages/contracts/src/domain.ts:201-259`
- Modify: `apps/desktop/src/main/db/repositories/history.ts`
- Test: `apps/desktop/src/main/db/repositories/history.test.ts` (ou `services/history.test.ts`)

**Interfaces:**
- Produces:
  - `HistoryRun = { id, startedAt, durationMs, wordCount, sources: Source[], subsessions: HistorySession[], quiz: { score, total } | null }`.
  - `HistoryList = { runs: HistoryRun[], counts }`.
  - `HistoryScope` ganha `{ kind: 'run', runId: number }`.
  - `history.words(request)` trata escopo `run` (união das subsessões, dedup por `senseId`).

- [ ] **Step 1: Teste — words no escopo run deduplica e soma**

```ts
it('agrega palavras da corrida deduplicando por senseId', () => {
  const { rows, total } = repos.history.words(
    { scope: { kind: 'run', runId: run.id }, filter: 'all', search: '', limit: 50, offset: 0 },
    endOfToday,
  );
  const seven = rows.find((r) => r.senseId === 7)!;
  expect(seven.seen).toBe(3);
  expect(total).toBe(2);
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test history`
Expected: FAIL — escopo `run` desconhecido.

- [ ] **Step 3: Implementar contratos + agregação**

Adicionar `HistoryRunSchema` e trocar `HistoryList.sessions` por `runs` em `domain.ts`; adicionar a variante `run` em `HistoryScopeSchema`. No repositório `history.ts`, para `scope.kind === 'run'`, filtrar `session_words` pelas sessões de `listForRun(runId)` e agrupar por `senseId` (SUM de `count`→`seen`, somas de `correct`/`answered`). Ajustar `counts`/`wordCount` conforme necessário.

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test history`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/domain.ts apps/desktop/src/main/db/repositories/history.ts apps/desktop/src/main/db/repositories/history.test.ts
git commit -m "feat(history): run scope aggregation and HistoryRun contract"
```

### Task 8: `HistoryService.list()` agrupado por corrida

**Files:**
- Modify: `apps/desktop/src/main/services/history.ts`
- Test: `apps/desktop/src/main/services/history.test.ts`

**Interfaces:**
- Consumes: Task 7, `repos.runs.list`, `repos.sessions.listForRun`.
- Produces: `HistoryService.list(): HistoryList` com `runs: HistoryRun[]`.

- [ ] **Step 1: Teste — list agrupa subsessões sob a corrida**

```ts
it('agrupa as subsessões sob a corrida', () => {
  const { runs } = service.list();
  expect(runs).toHaveLength(1);
  expect(runs[0].subsessions).toHaveLength(2);
  expect(runs[0].sources).toEqual(['youtube', 'netflix']);
  expect(runs[0].wordCount).toBe(2); // senses distintos
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test history`
Expected: FAIL — `list()` ainda devolve `sessions`.

- [ ] **Step 3: Implementar o agrupamento**

`list()` itera `repos.runs.list()`; para cada corrida, mapear `repos.sessions.listForRun(run.id)` como as `subsessions` (reusando o map atual de sessão), e computar o agregado: `durationMs = run.endedAt ? run.endedAt - run.startedAt : 0`, `sources = [...new Set(subs.map(s => s.source))]`, `wordCount = repos.history.wordCount` no escopo da corrida (senses distintos), `quiz = repos.quizzes.latestFinishedForRun(run.id)`.

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test history && make ci`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/services/history.ts apps/desktop/src/main/services/history.test.ts
git commit -m "feat(history): group sessions into runs"
```

---

## Phase 4 — UI de fim de corrida

### Task 9: Tela de resumo da corrida (`RunSummaryView`) e fluxo do renderer de quiz

**Files:**
- Create: `apps/desktop/src/renderer/quiz/RunSummaryView.tsx`
- Modify: `apps/desktop/src/renderer/quiz/App.tsx`, `apps/desktop/src/renderer/quiz/store.ts`
- Modify: `apps/desktop/src/renderer/preview/frames.tsx` (frame de visual) + mockup em `design/`
- Test: visual (`make test-visual`) + `apps/desktop/src/renderer/quiz/store.test.ts`

**Interfaces:**
- Consumes: canais `quiz:run-summary/run-triage/run-get`, `quiz:triage/get` (subsessão).
- Produces: componente `RunSummaryView` que lista subsessões e dispara "Quiz do dia" ou quiz de subsessão; store aceita `runId`.

- [ ] **Step 1: Atualizar o mockup e capturar o frame de referência**

Desenhar a tela de resumo da corrida no mockup do Claude Design (seguir `design/README.md`) e exportar o frame para `design/reference`. Seguir o processo descrito no README (seção "Design").

- [ ] **Step 2: Teste de store — escolha do dia vs subsessão**

```ts
it('inicia quiz do dia com o runId', async () => {
  const store = createQuizStore(fakeApi);
  await store.getState().startRunQuiz([7, 8]);
  expect(fakeApi.calls).toContainEqual(['quiz:run-get', { runId: 1, senseIds: [7, 8] }]);
});
```

- [ ] **Step 3: Rodar e ver falhar**

Run: `pnpm --filter desktop test quiz/store`
Expected: FAIL — `startRunQuiz` não existe.

- [ ] **Step 4: Implementar `RunSummaryView` + store**

`RunSummaryView` recebe `RunSummary` (cabeçalho + subsessões) e callbacks `onDayQuiz`, `onSubsessionQuiz(sessionId)`, `onClose`. `App.tsx` roteia: ao abrir com `runId`, busca `quiz:run-summary` e mostra `RunSummaryView`; ao escolher, chama `run-triage`→`run-get` (dia) ou `triage`→`get` (subsessão), caindo no fluxo de quiz atual (`TriageView`/`QuestionView`). Ao terminar, volta ao `RunSummaryView`.

- [ ] **Step 5: Rodar unidade + visual**

Run: `pnpm --filter desktop test quiz/store && make test-visual`
Expected: PASS; frame novo bate com a referência.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src/renderer/quiz design
git commit -m "feat(quiz): run summary screen with day vs subsession choice"
```

### Task 10: `stop` abre o resumo da corrida; janela de quiz recebe `runId`

**Files:**
- Modify: `apps/desktop/src/main/index.ts:219-221` (`stopSession`)
- Modify: `apps/desktop/src/main/windows/quiz.ts` (`openQuizWindow`)
- Modify: `packages/contracts/src/ipc.ts` (`quiz:open` aceita `runId`)
- Test: e2e `apps/desktop/e2e/*` (fluxo ⌘⇧E → resumo)

**Interfaces:**
- Consumes: `session.stop()` devolve `runId` (Task 2); `RunSummaryView` (Task 9).
- Produces: `openQuizWindow({ runId })` abre o resumo; `stopSession` usa o `runId`.

- [ ] **Step 1: Teste e2e — corrida com dois conteúdos abre o resumo com duas subsessões**

Estender o e2e existente de sessão (dirige o app real pelo WebSocket): enviar legendas com dois `mediaTitle` diferentes, disparar ⌘⇧E, e asserir que a janela de resumo lista duas subsessões.

- [ ] **Step 2: Rodar e ver falhar**

Run: `make test-e2e`
Expected: FAIL — ⌘⇧E ainda abre o quiz direto da última sessão.

- [ ] **Step 3: Implementar a ligação**

Em `stopSession` (`index.ts:219-221`): `const runId = await session.stop(); if (runId !== null) openQuizWindow({ runId });`. Generalizar `openQuizWindow` e `quiz:open` para aceitar `{ runId }` (abre resumo) ou `{ sessionId }` (fluxo atual de subsessão). Atualizar o schema de `quiz:open` para `z.union`.

- [ ] **Step 4: Rodar e ver passar**

Run: `make test-e2e`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/index.ts apps/desktop/src/main/windows/quiz.ts packages/contracts/src/ipc.ts apps/desktop/e2e
git commit -m "feat(session): end of run opens the run summary"
```

### Task 11: Histórico mostra corridas expansíveis e reusa o resumo

**Files:**
- Modify: `apps/desktop/src/renderer/history/HistoryView.tsx`, `apps/desktop/src/renderer/history/App.tsx`
- Modify: `apps/desktop/src/renderer/preview/frames.tsx` + mockup
- Test: visual (`make test-visual`)

**Interfaces:**
- Consumes: `history:list` com `runs` (Task 8), escopo `run`/`session` em `history:words`, `RunSummaryView` (Task 9).
- Produces: lista agrupada corrida → subsessões; selecionar corrida mostra palavras agregadas + ações de refazer.

- [ ] **Step 1: Atualizar o mockup do histórico agrupado e capturar a referência**

- [ ] **Step 2: Implementar a lista agrupada**

Coluna esquerda lista `runs` ("10 dez · 4 conteúdos · 23 palavras novas"), expansível nas `subsessions`. Selecionar corrida → `history:words` escopo `run` + ações (refazer quiz do dia/subsessão via `quiz:open`). Selecionar subsessão → escopo `session` (comportamento atual).

- [ ] **Step 3: Rodar visual**

Run: `make test-visual`
Expected: PASS; frame novo bate.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/renderer/history design
git commit -m "feat(history): grouped runs with subsessions in the history window"
```

---

## Phase 5 — Ajustes de uso

### Task 12: Barra de sessão totalmente oculta + toggle em Configurações

**Files:**
- Modify: `apps/desktop/src/renderer/overlay/status-bar-mode.ts`
- Test: `apps/desktop/src/renderer/overlay/status-bar-mode.test.ts` (criar se não existir; há `statusBarMode` puro)
- Modify: `apps/desktop/src/renderer/settings/SettingsView.tsx` (adiar para Task 14 se preferir)

**Interfaces:**
- Produces: `statusBarMode(status, showStatusBar)` retorna `'hidden'` quando `showStatusBar` é false, independentemente de `notice`.

- [ ] **Step 1: Teste — oculta é oculta mesmo com notice**

```ts
it('fica oculta quando a barra está desligada, mesmo com aviso', () => {
  expect(statusBarMode({ ...active, notice: 'no_captions' }, false)).toBe('hidden');
  expect(statusBarMode({ ...active, notice: 'ai_error' }, false)).toBe('hidden');
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test status-bar-mode`
Expected: FAIL — hoje devolve `'pulsing-notice'`.

- [ ] **Step 3: Implementar**

`status-bar-mode.ts`: `if (!showStatusBar) return 'hidden'; return 'bar';` (o estado de aviso passa a viver na tray — Task 13).

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test status-bar-mode`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/renderer/overlay/status-bar-mode.ts apps/desktop/src/renderer/overlay/status-bar-mode.test.ts
git commit -m "feat(overlay): hidden status bar stays fully hidden"
```

### Task 13: Estado de atenção (vermelho) na tray

**Files:**
- Modify: `apps/desktop/src/main/app/tray.ts`
- Modify: `apps/desktop/src/main/index.ts:152` (passar o `notice` à tray)
- Create: ícone de atenção em `apps/desktop/resources/icons/` (`trayAttention{Light,Dark}.png`)
- Test: `apps/desktop/src/main/app/tray.test.ts` (criar; testar seleção de ícone por estado)

**Interfaces:**
- Consumes: `SessionStatus.notice` (já emitido pelo main).
- Produces: `AppTray.setState(state: 'idle' | 'active' | 'attention')` substituindo `setActive`.

- [ ] **Step 1: Teste — estado de atenção escolhe o ícone vermelho**

```ts
it('usa o ícone de atenção quando há aviso', () => {
  const tray = new AppTray(iconsDir, () => {});
  tray.setState('attention');
  expect(tray.currentIconPath()).toContain('trayAttention');
});
```

(Expor `currentIconPath()` só para teste, ou injetar um `loadImage` fake como em outros testes do main.)

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm --filter desktop test tray`
Expected: FAIL — `setState` não existe.

- [ ] **Step 3: Implementar**

Trocar `setActive(boolean)` por `setState('idle'|'active'|'attention')`; `icon()` mapeia: idle→`trayTemplate.png`, active→`trayActive${tone}.png`, attention→`trayAttention${tone}.png`. Em `index.ts`, no handler de `session:status`: `tray?.setState(status.state === 'idle' ? 'idle' : status.notice ? 'attention' : 'active')`. Adicionar os PNGs de atenção em `resources/icons` (reaproveitar o desenho do ícone com tom vermelho).

- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm --filter desktop test tray && make ci`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/desktop/src/main/app/tray.ts apps/desktop/src/main/index.ts apps/desktop/resources/icons apps/desktop/src/main/app/tray.test.ts
git commit -m "feat(tray): attention state when the status bar is hidden"
```

### Task 14: Configurações em abas (IA, Cards, Sessão, Avançado)

**Files:**
- Modify: `apps/desktop/src/renderer/settings/SettingsView.tsx`
- Modify: `apps/desktop/src/renderer/preview/frames.tsx` + mockup
- Test: visual (`make test-visual`)

**Interfaces:**
- Consumes: `settings:get/set` (inalterado); `showStatusBar` (exposto na aba Sessão).
- Produces: `SettingsView` com quatro abas.

- [ ] **Step 1: Atualizar o mockup com as abas e capturar as referências**

Quatro abas: **IA** (provider, chave, nível), **Cards** (`translateAllWords`, `cardsPerMinute`, `cardSeconds`, `cardsAtOnce`, `maxSummaries`, `corner`, `highlightSubtitles`), **Sessão** (`showStatusBar`, `rewindOnSearch`, `origin`, `quizQuestions`), **Avançado** (`wsPort`, pareamento da extensão).

- [ ] **Step 2: Implementar as abas**

Introduzir um estado de aba e distribuir os controles existentes (`controls.tsx`) sem mudar a lógica de `settings:set`. Adicionar o toggle de `showStatusBar` na aba Sessão (mesmo `invoke('settings:set', { showStatusBar })` do menu).

- [ ] **Step 3: Rodar visual**

Run: `make test-visual`
Expected: PASS; frames das abas batem.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/src/renderer/settings design
git commit -m "feat(settings): split settings into tabs and expose status bar toggle"
```

---

## Self-Review

**Spec coverage:**
- Seção 1 (modelo de dados) → Task 1. ✓
- Seção 2 (ciclo de vida) → Tasks 2, 3, 4. ✓
- Seção 3 (fim + escolha de quiz) → Tasks 5, 6, 9, 10. ✓
- Seção 4 (histórico agrupado) → Tasks 7, 8, 11. ✓
- Seção 5 (barra/tray/abas) → Tasks 12, 13, 14. ✓
- Testes (spec) → cada task lógica tem Vitest; e2e na Task 10; visual nas 9/11/14.

**Type consistency:** `runId: number | null` em `stop()` (Task 2) é consumido na Task 10; `createForRun`/`latestFinishedForRun` (Task 5) usados nas Tasks 6 e 8; `HistoryRun`/escopo `run` (Task 7) usados em 8 e 11; `setState` (Task 13) substitui `setActive` em `index.ts` no mesmo commit.

**Notas de risco a confirmar na execução:**
- O backfill reusando `id` de sessão como `id` de corrida (Task 1, Step 3) depende do `sqlite_sequence`; se o drizzle-kit gerar a recriação de `sessions` em vez de `ADD COLUMN`, adaptar o bloco de dados dentro da migração gerada.
- `quiz:open` passar a `z.union({sessionId}|{runId})` (Task 10) exige atualizar todos os call sites (`quiz:open` no histórico).
