import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness } from '../../test/harness';

let h: ReturnType<typeof createHarness>;

beforeEach(() => {
  h = createHarness();
});

afterEach(() => h.close());

describe('runs repository', () => {
  it('cria, busca e encerra uma corrida', () => {
    const run = h.repos.runs.create(1000);
    expect(run.id).toBeTypeOf('number');
    expect(run.startedAt).toBe(1000);
    expect(run.endedAt).toBeNull();

    h.repos.runs.end(run.id, 2000);
    expect(h.repos.runs.byId(run.id)?.endedAt).toBe(2000);
  });

  it('list retorna corridas em ordem decrescente de startedAt', () => {
    const r1 = h.repos.runs.create(1000);
    const r2 = h.repos.runs.create(2000);
    const list = h.repos.runs.list();
    expect(list[0]!.id).toBe(r2.id);
    expect(list[1]!.id).toBe(r1.id);
  });

  it('byId retorna undefined para id inexistente', () => {
    expect(h.repos.runs.byId(9999)).toBeUndefined();
  });
});
