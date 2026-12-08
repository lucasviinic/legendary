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
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

export class UnavailableError extends Error {
  constructor(readonly status: number) {
    super(`O Wikimedia respondeu ${status}.`);
  }
}

export const MAX_BYTES = 1_048_576;

export const wikimediaUserAgent = (version: string) =>
  `Legendary/${version} (https://github.com/lucasviinic/legendary)`;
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
      lemmas.map((lemma): [string, FoundRecording | null] => {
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
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new UnavailableError(response.status);
      }
      const seconds = Number(response.headers.get('retry-after'));
      throw new TemporaryError(
        `O Wikimedia respondeu ${response.status}.`,
        Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
        response.status,
      );
    }
    return response;
  }
}
