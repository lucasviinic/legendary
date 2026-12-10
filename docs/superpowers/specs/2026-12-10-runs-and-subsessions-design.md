# Corridas e subsessões

Hoje uma sessão (⌘⇧L → ⌘⇧E) vira uma única linha no banco. Se você deixa o app ligado o dia inteiro e
assiste vários vídeos e plataformas, tudo colapsa numa linha só, com o título do último conteúdo
(`ensureSession` só faz `setTitle` quando o título muda — `apps/desktop/src/main/services/session.ts:232`).
O Spotify já fatia por música (`closeSong`), mas sem uma entidade que agrupe as músicas de uma mesma
corrida.

Esta mudança introduz a **corrida**: uma sessão longa que começa no ⌘⇧L e só termina no ⌘⇧E, contendo
várias **subsessões**, uma por conteúdo (título) ou plataforma (fonte). O histórico passa a agrupar
corrida → subsessões, e no fim da corrida você escolhe entre um quiz do dia inteiro ou um por
subsessão. De brinde, o Spotify ganha o mesmo agrupamento.

Junto, dois ajustes de uso menores: expor e reforçar o controle de ocultar a barra de sessão (com
estado indo para a tray), e separar a tela de Configurações em abas.

## Decisões aprovadas (2026-12-10)

- **Modelo de dados (abordagem A):** nova tabela `runs`; cada linha de `sessions` passa a ser uma
  subsessão com `runId`. `session_words`, `reviews` e `quiz_questions` ficam presos à subsessão, sem
  mudança de semântica.
- **Quiz no fim: "você escolhe no fim".** O ⌘⇧E abre um resumo da corrida; a partir dele você faz o
  quiz do dia inteiro (une as palavras de todas as subsessões) e/ou o quiz de subsessões específicas.
- **Histórico agrupado:** corrida → subsessões. Cada corrida é um item que expande nas subsessões.
- **Sem detecção de idioma.** Uma subsessão só é mantida se produziu pelo menos uma palavra nova.
  Conteúdo em português, que o filtro de frequência não transforma em palavra, não vira registro.
- **Barra de sessão:** o toggle `showStatusBar` (já existente, hoje só no menu) também vai para
  Configurações; quando desligado, a barra fica totalmente fora da tela e o estado vai para a tray.
- **Tray:** ganha um estado de atenção (vermelho) para erro de IA / sem legenda enquanto a barra está
  oculta. Contador numérico fica para depois (fora de escopo).
- **Configurações em abas:** IA, Cards, Sessão e Avançado.

## 1. Modelo de dados

Migração via Drizzle (`make db-generate`), em `packages/db/src/schema.ts`.

Nova tabela:

```
runs(
  id        integer primary key autoincrement,
  startedAt integer not null,
  endedAt   integer            -- nulo enquanto a corrida está ativa
)
```

`sessions` ganha a coluna:

```
sessions.runId integer not null references runs.id on delete cascade
```

Cada linha de `sessions` passa a ser uma subsessão (um conteúdo/título). As demais colunas
(`title`, `source`, `startedAt`, `endedAt`) e `session_words` ficam iguais.

`quizzes` passa a referenciar corrida **ou** subsessão:

```
quizzes.sessionId integer            references sessions.id on delete cascade  -- agora nullable
quizzes.runId     integer            references runs.id     on delete cascade  -- nova, nullable
```

Regra de integridade: exatamente um de (`sessionId`, `runId`) preenchido. `runId` = quiz do dia;
`sessionId` = quiz de subsessão (fluxo atual). `quiz_questions` não muda.

**Migração dos dados existentes:** para cada `sessions` atual, criar um `runs` com o mesmo
`startedAt`/`endedAt` e apontar a sessão para ele. Histórico antigo fica idêntico — cada sessão
vira uma corrida de uma subsessão só. As cascatas continuam: apagar uma corrida derruba subsessões,
e cada subsessão já derruba `session_words` e `quizzes`.

## 2. Ciclo de vida da corrida e das subsessões

Em `apps/desktop/src/main/services/session.ts`, generalizando o que `closeSong` já faz para o
Spotify e ligando no navegador.

- **`start(origin)`** cria a linha `runs` imediatamente (o `runId` é conhecido desde o início;
  `endedAt` nulo). O reset de estado de subsessão (`rowStartedAt`, `sessionId`, `title`,
  `earlierWords`, etc.) continua como está.
- **Subsessão corrente** é identificada por `(source, título normalizado)`. Em `handleCaption` /
  `ensureSession`, quando chega uma legenda cujo **título muda ou a fonte muda**, em vez do
  `setTitle` atual (`session.ts:232`), fecha a subsessão corrente e abre outra sob o mesmo `runId` —
  o mesmo caminho do `closeSong`. Reaproveitar a serialização `switching`/`waiting` para o flush do
  vocabulário não correr com as legendas que chegam. Troca de fonte (YouTube→Netflix) é fronteira
  mesmo sem título.
- **Generalizar `closeSong` → `closeSubsession`**, servindo navegador e Spotify: faz o flush, soma
  as palavras novas em `earlierWords`, fecha a linha (`endedAt = now`), e reseta `sessionId`/`title`
  para a próxima subsessão.
- **Subsessão vazia:** ao fechar, se a subsessão não tem nenhum `session_words` (nem palavra nova,
  nem busca ⌘⇧B), apagar a linha de `sessions`. É o que descarta conteúdo em português sem detecção
  de idioma e mantém o histórico limpo.
- **Duração da subsessão:** cada linha usa `startedAt`/`endedAt` como o intervalo daquele conteúdo
  (mesmo critério de relógio que o Spotify já aplica ao fechar música). Uniformiza navegador e
  Spotify.
- **`stop()`** fecha a subsessão corrente, seta `runs.endedAt` e retorna o `runId` (ou `null` se a
  corrida não teve nenhuma subsessão produtiva). Hoje o `stop()` devolve um `sessionId` e abre o
  quiz direto; passa a devolver a corrida, que abre o resumo da Seção 3.
- **Contagem na barra/tray:** `earlierWords` passa a acumular as palavras do navegador também, então
  a contagem de palavras novas reflete a corrida inteira.

## 3. Fim da corrida e escolha do quiz

O ⌘⇧E abre uma **tela de resumo da corrida** (recebe o `runId` do `stop`), que é o hub da escolha.

- Cabeçalho: data, duração total, total de palavras novas da corrida.
- Lista das subsessões: título, fonte, duração e nº de palavras novas de cada uma.
- Ações:
  - **"Quiz do dia"** (principal): triagem sobre a união das palavras novas de todas as subsessões,
    deduplicadas por `senseId` (soma as contagens; frase de contexto da primeira aparição) →
    `quiz.create(runId)`.
  - **Quiz por subsessão:** cada linha tem sua ação; abre a triagem daquela subsessão →
    `quiz.create(sessionId)` (fluxo atual, intacto).
  - **Fechar** sem quiz.
- Ao terminar qualquer quiz, volta para o resumo.

Em `apps/desktop/src/main/services/quiz.ts`, variantes de nível de corrida reaproveitando o que
existe:

- `summary(runId)` / `triage(runId)` agregam sobre todas as subsessões da corrida (dedup por
  `senseId`).
- `create` aceitando `runId`: persiste o quiz com `runId` em vez de `sessionId`; cada palavra herda
  o contexto da subsessão onde apareceu primeiro.
- As versões por `sessionId` continuam como estão.

SM-2 não muda: reviews são por `senseId`, global; os dois tipos de quiz alimentam a revisão igual.

Esta mesma tela de resumo é reaproveitada no histórico (Seção 4) como detalhe de uma corrida
passada (refazer quiz).

## 4. Histórico agrupado

Contratos em `packages/contracts/src/domain.ts`:

- Novo `HistoryRun { id, startedAt, durationMs, wordCount, sources[], subsessions: HistorySession[],
  quiz? }`. `HistorySession` é reaproveitado como a subsessão.
- `HistoryList` passa a devolver `runs: HistoryRun[]` no lugar de `sessions[]`. O bloco `counts`
  (all/saved/dueToday) fica igual.
- `HistoryScope` ganha a variante `{ kind: 'run', runId }`.

Serviço em `apps/desktop/src/main/services/history.ts`:

- `list()` itera as corridas; para cada uma monta o agregado (duração = `endedAt − startedAt` da
  corrida, `wordCount` = senses distintos somando as subsessões, `sources` = conjunto das fontes) e
  a lista de subsessões, mapeadas como hoje.
- `words(request)` passa a tratar o escopo `run`, unindo as subsessões da corrida e deduplicando por
  `senseId` (soma `seen`/`correct`/`answered`) — a mesma agregação da triagem do dia.

UI (janela de histórico): a coluna da esquerda lista corridas (ex: "10 dez · 4 conteúdos · 23
palavras novas"), que expandem nas subsessões. Selecionar uma corrida mostra as palavras agregadas
e a tela de resumo da Seção 3 (refazer). Selecionar uma subsessão mostra as palavras dela (escopo
`session`, como hoje).

Compatibilidade: como cada sessão antiga virou uma corrida de uma subsessão só, ela aparece como uma
corrida com um conteúdo — praticamente idêntico ao de hoje.

## 5. Barra de sessão, tray e abas em Configurações

**Barra de sessão.** O toggle `showStatusBar` já existe (`packages/contracts/src/domain.ts:63`) e
hoje só aparece no popup do menu (`apps/desktop/src/renderer/menu/App.tsx:57`).

- Expor o mesmo toggle na aba "Sessão" de Configurações.
- Tornar o "oculta" realmente oculto: hoje, com a barra off, avisos ainda pulsam na tela
  (`apps/desktop/src/renderer/overlay/status-bar-mode.ts:7`). Com a tray reforçada, o estado vai todo
  para ela e a barra fica 100% fora da tela quando desligada.

**Tray** (`apps/desktop/src/main/app/tray.ts`). Hoje só troca template (parado) ↔ colorido (ativo).
O dock está escondido (`apps/desktop/src/main/index.ts:71`), então não há badge de dock.

- Adicionar um estado de atenção (vermelho) ao ícone para erro de IA / sem legenda enquanto a barra
  está oculta, para o usuário perceber problema sem a barra. O estado vem do `SessionStatus.notice`
  que o main já emite.
- Contador numérico de palavras fica fora de escopo (dá para adicionar depois via `tray.setTitle`).

**Configurações em abas.** Dividir a tela em quatro abas:

- **IA:** provider, chave, nível.
- **Cards:** `translateAllWords`, `cardsPerMinute`, `cardSeconds`, `cardsAtOnce`, `maxSummaries`,
  `corner`, `highlightSubtitles`.
- **Sessão:** `showStatusBar`, `rewindOnSearch`, `origin` (fonte de captura), `quizQuestions`.
- **Avançado:** `wsPort`, pareamento da extensão.

## Testes

- **Unidade/integração (Vitest):** ciclo de vida em `session.ts` — fronteira de subsessão por título
  e por fonte, descarte de subsessão vazia, `stop` retornando `runId`; variantes de corrida em
  `quiz.ts` (agregação e dedup por `senseId`); `history.ts` list agrupado e `words` no escopo `run`;
  a migração (dados antigos viram corrida de uma subsessão).
- **Visual:** nova tela de resumo da corrida e histórico agrupado, comparados com o mockup em
  `design/reference`; Configurações em abas.
- **E2E (Playwright):** uma corrida com troca de conteúdo no navegador gerando múltiplas subsessões,
  e a escolha de quiz do dia × subsessão.
