import { afterEach, describe, expect, it, vi } from 'vitest';
import { postShare } from '../src/client/api';

const reply = (status: number, body: string) => new Response(body, { status });

describe('score-replies-fix: postShare retries a gateway error once', () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const status of [502, 503, 504]) {
    it(`${status} then ok: waits 1500 ms and fetches once more`, async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(reply(status, '<html>gateway</html>'))
        .mockResolvedValueOnce(reply(200, JSON.stringify({ text: 't', alreadyShared: true })));
      vi.stubGlobal('fetch', fetchMock);
      const waits: number[] = [];
      const out = await postShare('t', async (ms) => { waits.push(ms); });
      expect(out.alreadyShared).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(waits).toEqual([1500]);
    });
  }

  it('a second 503 surfaces the error, no third fetch', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => reply(503, ''));
    vi.stubGlobal('fetch', fetchMock);
    await expect(postShare('t', async () => {})).rejects.toThrow('503');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a 500 or 409 is not retried', async () => {
    for (const status of [500, 409]) {
      const fetchMock = vi.fn().mockResolvedValue(reply(status, JSON.stringify({ error: 'x', code: 'ALREADY_SHARED' })));
      vi.stubGlobal('fetch', fetchMock);
      await expect(postShare('t', async () => {})).rejects.toThrow('x');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});
