import { describe, expect, it, vi } from 'vitest';
import {
  TemporaryError,
  UnavailableError,
  wikimediaUserAgent,
  WiktionaryClient,
  type Fetch,
} from './client';

interface Reply {
  status: number;
  body?: unknown;
  bytes?: Uint8Array;
  retryAfter?: string;
}

const reply = (body: unknown, status = 200): Reply => ({ status, body });

function clientWith(...replies: (Reply | Error)[]) {
  const fetch = vi.fn<Fetch>(async () => {
    const next = replies.shift();
    if (!next) throw new Error('sem resposta');
    if (next instanceof Error) throw next;
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      headers: {
        get: (name: string) => (name === 'retry-after' ? (next.retryAfter ?? null) : null),
      },
      json: async () => next.body,
      arrayBuffer: async () => (next.bytes ?? new Uint8Array()).slice().buffer,
    };
  });
  return { client: new WiktionaryClient({ userAgent: 'Legendary/1.0', fetch }), fetch };
}

const params = (url: string) => new URL(url).searchParams;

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
  imageinfo: [
    {
      url: `https://upload.wikimedia.org/x/${title.slice(5)}?utm_source=commons.wikimedia.org`,
      mime,
      size,
    },
  ],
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
    expect(found.get('wary')).toMatchObject({ accent: 'uk', mime: 'audio/wav' });
    expect(found.get('zzz')).toBeNull();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url.startsWith('https://en.wiktionary.org/w/api.php?')).toBe(true);
    expect(params(url).get('titles')).toBe('grumpy|wary|zzz');
    expect(params(url).get('redirects')).toBe('1');
    expect(params(url).get('rvprop')).toBe('content');
    expect(init.headers).toEqual({ 'User-Agent': 'Legendary/1.0' });
    const [filesUrl] = fetch.mock.calls[1]!;
    expect(filesUrl.startsWith('https://commons.wikimedia.org/w/api.php?')).toBe(true);
    expect(params(filesUrl).get('titles')).toBe(
      'File:en-us-grumpy.ogg|File:LL-Q1860 (eng)-V-wary.wav',
    );
    expect(params(filesUrl).get('iiprop')).toBe('url|size|mime');
  });

  it('follows normalized titles and redirects back to the lemma', async () => {
    const { client } = clientWith(
      wikt([content('head out', english('{{audio|en|en-us-head out.ogg}}'))], {
        normalized: [{ from: 'head_out', to: 'head out' }],
        redirects: [{ from: 'head out', to: 'head out (verb)' }],
      }),
      commons([file('File:En-us-head out.ogg')], {
        normalized: [{ from: 'File:en-us-head out.ogg', to: 'File:En-us-head out.ogg' }],
      }),
    );
    const found = await client.lookup(['head_out']);
    expect(found.get('head_out')).toBeNull();

    const { client: other } = clientWith(
      wikt([content('head out (verb)', english('{{audio|en|en-us-head out.ogg}}'))], {
        normalized: [{ from: 'head_out', to: 'head out' }],
        redirects: [{ from: 'head out', to: 'head out (verb)' }],
      }),
      commons([file('File:En-us-head out.ogg')], {
        normalized: [{ from: 'File:en-us-head out.ogg', to: 'File:En-us-head out.ogg' }],
      }),
    );
    expect((await other.lookup(['head_out'])).get('head_out')?.title).toBe(
      'File:En-us-head out.ogg',
    );
  });

  it('follows continue until every page has its content', async () => {
    const { client, fetch } = clientWith(
      reply({
        continue: { rvcontinue: '123|456', continue: '||' },
        query: {
          pages: [content('grumpy', english('{{audio|en|en-us-grumpy.ogg}}')), { title: 'wary' }],
        },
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
    expect(found.get('grumpy')?.title).toBe('File:En-us-grumpy.ogg');
    expect(found.get('wary')?.title).toBe('File:En-us-wary.ogg');
    expect(params(fetch.mock.calls[1]![0]).get('rvcontinue')).toBe('123|456');
    expect(params(fetch.mock.calls[1]![0]).get('continue')).toBe('||');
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
        content('d', english('{{audio|en|D.ogg}}')),
      ]),
      commons([
        file('File:A.ogg', 'application/ogg', 2_000_000),
        file('File:B.mid', 'audio/midi'),
        { title: 'File:C.ogg', missing: true },
        { title: 'File:D.ogg', imageinfo: [] },
      ]),
    );
    const found = await client.lookup(['a', 'b', 'c', 'd']);
    expect([...found.values()]).toEqual([null, null, null, null]);
  });

  it('treats network errors, server errors and API errors as temporary', async () => {
    await expect(clientWith(new Error('offline')).client.lookup(['a'])).rejects.toMatchObject({
      status: null,
    });
    await expect(clientWith(reply({}, 502)).client.lookup(['a'])).rejects.toMatchObject({
      retryAfterMs: null,
      status: 502,
    });
    await expect(clientWith(reply({}, 502)).client.lookup(['a'])).rejects.toBeInstanceOf(
      TemporaryError,
    );
    await expect(
      clientWith(reply({ error: { code: 'maxlag' } })).client.lookup(['a']),
    ).rejects.toBeInstanceOf(TemporaryError);
  });

  it('reads Retry-After in seconds', async () => {
    const { client } = clientWith({ status: 429, body: {}, retryAfter: '30' });
    await expect(client.lookup(['a'])).rejects.toMatchObject({
      retryAfterMs: 30_000,
      status: 429,
    });
  });

  it('downloads the bytes of a file', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const { client, fetch } = clientWith({ status: 200, bytes });
    await expect(client.download('https://upload.wikimedia.org/x/a.ogg')).resolves.toEqual(bytes);
    expect(fetch.mock.calls[0]![0]).toBe('https://upload.wikimedia.org/x/a.ogg');
    expect(fetch.mock.calls[0]![1].headers).toEqual({ 'User-Agent': 'Legendary/1.0' });
  });

  it('says a file that is missing or forbidden is unavailable, not temporary', async () => {
    for (const status of [403, 404, 410]) {
      const failure = clientWith(reply({}, status)).client.download('x');
      await expect(failure).rejects.toBeInstanceOf(UnavailableError);
      await expect(clientWith(reply({}, status)).client.download('x')).rejects.toMatchObject({
        status,
      });
    }
  });
});

describe('wikimediaUserAgent', () => {
  it('names the app, its version and a page to contact, as Wikimedia asks', () => {
    expect(wikimediaUserAgent('0.1.0')).toBe(
      'Legendary/0.1.0 (https://github.com/lucasviinic/legendary)',
    );
  });
});
