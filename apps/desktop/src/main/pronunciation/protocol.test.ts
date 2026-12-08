import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { servePronunciation } from './protocol';

const dir = mkdtempSync(join(tmpdir(), 'legendary-protocol-'));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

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

  it('answers 404 without a recording', async () => {
    const response = await servePronunciation('pronunciation://audio/wary', () => null);
    expect(response.status).toBe(404);
  });

  it('answers 404 for another host or no lemma, without looking', async () => {
    const find = vi.fn(() => null);
    expect((await servePronunciation('pronunciation://other/wary', find)).status).toBe(404);
    expect((await servePronunciation('pronunciation://audio/', find)).status).toBe(404);
    expect(find).not.toHaveBeenCalled();
  });
});
