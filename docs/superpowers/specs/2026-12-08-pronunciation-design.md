# Pronúncia das palavras

Hoje, ao revisar uma palavra ou marcar se já a conhece, não dá para ouvir como ela soa. Esta mudança
dá a cada palavra capturada uma gravação da pronúncia, feita por uma pessoa e não por voz
sintética, e um ícone de som para tocá-la nas telas de revisão.

## Decisões aprovadas (2026-12-08)

- **Fonte:** gravações humanas do Wiktionary, hospedadas no Wikimedia Commons, com licença livre (CC
  BY-SA ou CC0). Nunca há voz sintética: sem gravação, não há ícone.
- **Sotaque:** americano primeiro e, sem ele, o primeiro outro que houver.
- **Download em background**, numa fila própria que nunca atrasa a sessão, os cards nem o quiz.
- **O arquivo fica no Mac.** O som toca na hora, funciona offline e cada palavra é baixada uma vez.
- **Só a palavra tem áudio.** As frases em inglês das questões e dos cards nunca têm.
- **Telas com o ícone:** triagem (2a), quiz (1g, 1h, 2c e os outros tipos), tela final (1i), resumo
  da sessão (1f) e Histórico (1j). O card durante o vídeo e a barra de busca ficam sem ele.
- **No quiz, o ícone nunca entrega a resposta.** Quando a palavra é a resposta, ele só aparece
  depois de responder.
- **No Histórico, o ícone só aparece com o mouse sobre a linha.**
- **A tecla P toca a palavra** na triagem e no quiz.
- **Nada toca sozinho.**

## Cobertura medida

Numa amostra aleatória de 60 palavras das posições 2.600 a 8.000 da lista de frequência, feita em
2026-12-08:

- 51 têm gravação no Wiktionary. As 9 sem gravação são nomes próprios, que não costumam virar card.
- 33 têm gravação americana.
- De 20 expressões e phrasal verbs, 13 têm gravação.
- A Free Dictionary API (dictionaryapi.dev) só repassa as gravações do Wiktionary e não achou
  nenhuma a mais, então o app consulta o Wiktionary direto.

## 1. Escolha da gravação

Uma função pura em `packages/core` (`pronunciation/`) lê o wikitext de uma página do Wiktionary e
escolhe a gravação.

- **Seção:** só a seção `==English==`, até o próximo título de nível 2.
- **Gravações:** cada `{{audio|en|<arquivo>|…}}` da seção. O sotaque vem do parâmetro `a=` e, sem
  ele, do nome do arquivo:
  - `us`: `US`, `GA` ou `General American`, ou um arquivo `en-us-…`;
  - `uk`: `UK`, `RP` ou `Southern England`, ou um arquivo `en-uk-…`;
  - `au`: `AU` ou `General Australian`, ou um arquivo `en-au-…`;
  - `other`: qualquer outro.
- **Preferência:** a primeira gravação `us`. Sem ela, a primeira da seção, em qualquer sotaque.
- **Sem nenhuma gravação**, a função devolve `null`.

## 2. Cliente do Wikimedia

`WiktionaryClient`, no main, em `apps/desktop/src/main/pronunciation/`. Ele recebe o `fetch` por
injeção, como o `LrclibClient`. O User-Agent é `Legendary/<versão> (https://github.com/lucasviinic/legendary)`.
Sem um contato, o Wikimedia trata o app como cliente não identificado: o limite cai para cerca de 10
pedidos por minuto, e o servidor de arquivos responde 429 com `Retry-After: 600` depois de poucos
downloads. Com o contato, o limite sobe para 200 pedidos por minuto.

- **`lookup(lemmas)`**, até 25 lemas por chamada:
  - consulta `en.wiktionary.org/w/api.php` com `action=query`, `prop=revisions`, `rvprop=content`,
    `rvslots=main` e `redirects=1`;
  - volta cada título normalizado ou redirecionado ao lema pedido;
  - escolhe a gravação de cada lema pela função do item 1;
  - pede ao `commons.wikimedia.org/w/api.php`, com `prop=imageinfo` e `iiprop=url|size|mime`, os
    dados dos arquivos escolhidos, numa chamada só;
  - devolve, por lema, `{ url, title, accent, mime, size }` ou `null`.
- **`download(url)`** baixa o arquivo e devolve os bytes.
- **Formatos aceitos:** Ogg, WAV, MP3, FLAC e WebM, que o Chromium toca. Um arquivo de outro tipo, ou
  acima de 1 MB, conta como sem gravação.
- **Erros:**
  - falha de rede, timeout de 15 s, `429` ou `5xx` lançam `TemporaryError`, com o status quando há
    um;
  - os outros `4xx`, como `404` e `403`, lançam `UnavailableError`: o problema é daquele arquivo;
  - uma página que não existe conta como sem gravação.

## 3. Fila

`PronunciationService`, no main, separado da fila da IA.

- **Entrada:**
  - `request(lemma)`, chamado quando `senses.insert` grava uma palavra nova, seja capturada na
    sessão ou buscada. Entra com prioridade alta;
  - `fill(lemmas)`, chamado pelo botão "Baixar áudios" do Histórico com as palavras da lista aberta,
    na ordem da lista. Entram depois das de prioridade alta e antes das da abertura do app. Um novo
    `fill` troca a lista anterior, cujas palavras voltam para a prioridade baixa;
  - na abertura do app, entram com prioridade baixa:
    - os lemas de `word_senses` sem registro em `pronunciations`;
    - os `missing` consultados há mais de 30 dias;
    - os `ready` cujo arquivo sumiu do disco.
  - Um lema que já está na fila ou já tem registro válido não entra de novo.
- **Ritmo:**
  - uma chamada ao Wikimedia por vez, como a política da API pede;
  - um lote de até 25 lemas: primeiro os de prioridade alta, depois os do `fill`, depois os da
    abertura;
  - depois do `lookup`, os downloads um a um, com 1 s entre chamadas. Com 400 ms, o servidor de
    arquivos respondia 429 com `Retry-After: 11` a cada uns 15 downloads.
- **Resultado:**
  - com gravação, o arquivo é gravado em `userData/pronunciations/<sha1 do lema>.<extensão>`, primeiro
    num arquivo temporário e depois renomeado. O registro fica `ready`, e o evento
    `pronunciation:ready` avisa as janelas;
  - sem gravação, o registro fica `missing`.
- **Falha no `lookup`:** o lote volta para a frente da fila e a fila espera 2 s, dobrando até 10 min a
  cada falha seguida. Com `Retry-After`, espera o que ele pede. Um sucesso zera a espera.
- **Falha no download:** a fila não refaz o `lookup` do lote.
  - `429` ou `503`: espera como acima e tenta a mesma palavra de novo, quantas vezes for preciso;
  - falha de rede ou outro `5xx`: espera e tenta de novo; na terceira falha da mesma palavra, ela fica
    `missing` e a fila segue;
  - `UnavailableError`, ou erro ao gravar o arquivo: a palavra fica `missing` na hora e a fila segue.
  Uma palavra `missing` é consultada de novo depois de 30 dias.
- **Progresso do `fill`:** o evento `pronunciation:progress` leva `{ total, done, waiting }`: as
  palavras da lista, quantas já foram verificadas e se a fila está esperando o Wikimedia. Ele sai no
  `fill`, a cada palavra da lista verificada e quando a espera começa e acaba.
- **Fim:** ao fechar o app, a fila para. O que estava pendente volta na próxima abertura.

## 4. Banco

Tabela nova `pronunciations`, com migração do drizzle:

- `lemma`: chave primária;
- `status`: `ready` ou `missing`;
- `file`: o nome do arquivo em `userData/pronunciations/`, só quando `ready`;
- `source`: o título do arquivo no Commons, para dar o crédito que a CC BY-SA pede;
- `accent`: `us`, `uk`, `au` ou `other`, só quando `ready`;
- `checked_at`: quando a consulta foi feita.

A gravação é por lema e não é apagada junto com a sessão.

## 5. Entrega às janelas

- **Protocolo `pronunciation:`**, registrado como privilegiado (`standard`, `secure`, `stream`) antes
  do `ready` do app.
  - A URL é `pronunciation://audio/<lema codificado>`.
  - O handler procura o lema na tabela e serve o arquivo de `userData/pronunciations/` com o
    `Content-Type` certo. Sem registro `ready` ou sem arquivo, responde 404. Quando o arquivo sumiu,
    o lema também volta para a fila.
  - As janelas continuam sem acesso ao disco e à rede.
- **CSP:** ganha só `media-src 'self' pronunciation:`, em produção e em desenvolvimento.
- **IPC:**
  - `pronunciation:get`, com `{ lemmas }`, devolve `{ ready: [{ lemma, accent }] }`;
  - o evento `pronunciation:ready` leva `{ lemma, accent }`.
- **Na janela:**
  - um store compartilhado em `renderer/shared/` junta os pedidos do mesmo momento num só
    `pronunciation:get`, guarda o resultado e escuta `pronunciation:ready`;
  - `usePronunciation(lemma)` devolve o sotaque ou `null`;
  - `playPronunciation(lemma)` toca num único `HTMLAudioElement` da janela, então só um áudio toca por
    vez, e tocar de novo recomeça do início.

## 6. O ícone

`SpeakButton`, em `renderer/shared/`.

- **Aparência:** alto-falante em SVG, com o tamanho acompanhando o texto ao lado, em branco a 55%,
  branco ao passar o mouse e na cor de destaque enquanto toca.
- **Visibilidade:** sem gravação pronta, ele não renderiza nada.
- **Dica:** "Pronúncia americana", "Pronúncia britânica", "Pronúncia australiana" ou "Pronúncia",
  sempre seguida de "· Wikimedia Commons".
- **Clique:** toca a palavra e não propaga, para não marcar a palavra no resumo nem começar o arraste
  no associar.
- **Acessibilidade:** `aria-label` "Ouvir <palavra>".

### Onde aparece

- **Triagem (2a):** entre a palavra e o selo de nível.
- **Quiz, na pergunta:**
  - o `QuizQuestionView` ganha `spoken`: o lema nos tipos em que a palavra está escrita na
    pergunta (`mc_en_pt`, `context_sense` e `true_false`) e `null` nos outros;
  - o ícone fica logo depois da primeira ocorrência da palavra na pergunta, sem diferenciar
    maiúsculas. Se ela não aparece como foi escrita, por exemplo flexionada, o ícone vai para o fim
    da pergunta;
  - nos tipos em que a palavra é a resposta (`cloze`, `mc_pt_en` e `type_word`), não há ícone na
    pergunta.
- **Quiz, no resultado:** depois de "**wary**" em "wary = cauteloso", em todos os tipos que mostram
  essa linha.
- **Associar (1h):** em cada palavra da coluna da esquerda.
- **Tela final (1i):** depois de cada palavra errada.
- **Resumo da sessão (1f):** dentro do quadradinho, depois da palavra. O quadradinho deixa de ser um
  `<button>`, que não pode conter outro botão, e passa a ser um elemento com `role="checkbox"`, que
  continua focável e alterna com Espaço.
- **Histórico (1j):** depois da estrela, só com o mouse sobre a linha ou com foco nela.

### Botão "Baixar áudios" no Histórico (1j)

- Fica no cabeçalho da lista aberta, à esquerda de "Refazer quiz", em "Todas as palavras",
  "Salvas", "Para revisar hoje" e em cada sessão, com o filtro e a busca aplicados.
- O clique chama `pronunciation:fill` com `{ scope, filter, search }`. O main pega os lemas da lista,
  sem o limite de 500 linhas, e os passa à fila com `fill`.
- Enquanto a fila trabalha na lista, o botão vira "Áudios: 120 de 412", com uma barrinha. Se a fila
  está esperando, o texto ganha "· aguardando o Wikimedia". No fim, mostra "Áudios prontos" por 4 s e
  volta a ser o botão.
- Em outra lista, o botão aparece normal. Uma lista sem palavras não mostra o botão.

### Tecla P

- **Triagem:** toca a palavra da vez.
- **Quiz:** antes de responder, toca a palavra em `spoken`; depois, a palavra do resultado.
- **Nunca** quando o foco está num campo de texto, e não faz nada sem gravação pronta.

## 7. Mockup

Antes do código, o ícone é desenhado no projeto do Claude Design nos frames 2a, 1f, 1g (com o
resultado), 1h, 1i e 1j. Depois a cópia em `design/` e os PNGs de `design/reference/` são
atualizados. Como o Claude Design standalone fecha até 2026-12-14, isso é feito antes dessa data.

## 8. Privacidade e créditos

- Só o lema sai do Mac, para o Wikimedia. A frase da cena nunca vai.
- O README ganha a fonte das pronúncias na seção de privacidade e os créditos: gravações de
  voluntários do Wiktionary e do Wikimedia Commons, sob CC BY-SA e outras licenças livres.

## 9. Testes

- **`packages/core`:** escolha da gravação, com wikitext real de várias páginas: só americana, só
  britânica, várias, nenhuma, seção de outro idioma com áudio e `a=` ausente.
- **`WiktionaryClient`:** com `fetch` falso. Lote, título normalizado e redirecionado, página
  inexistente, arquivo grande ou de tipo não aceito, `429` com `Retry-After` e `5xx`.
- **`PronunciationService`:** com cliente falso, relógio falso e diretório temporário. Prioridade,
  sem duplicatas, espera crescente e zerada, `missing` consultado de novo depois de 30 dias,
  arquivo que sumiu e evento `ready`.
- **Repositório:** gravar, ler e listar os lemas pendentes.
- **Store da janela:** pedidos juntados, evento `ready` e um áudio por vez.
- **e2e:** com `LEGENDARY_E2E`, um cliente falso serve uma gravação curta de teste. O ícone aparece
  na triagem e toca, aparece depois de responder uma lacuna e não aparece antes.
- **Visual:** `make test-visual` com os frames atualizados, e uma olhada na janela de verdade.

## Fora do escopo

- Ícone no card durante o vídeo e na barra de busca.
- Áudio de frases, voz sintética como reserva e gravação da própria voz.
- Escolha de sotaque nos Ajustes.
