/**
 * A scripted `fetch`: each call takes the next response from the queue and
 * records the request, so tests can assert on URLs and headers.
 */

export const TEST_KEY = 'hk_TESTKEYdoNotLeak0123456789abcdefghijklmnopq';

export interface Recorded {
  url: URL;
  headers: Headers;
}

type Reply =
  | { status?: number; body?: unknown; headers?: Record<string, string> }
  | ((url: URL) => {
      status?: number;
      body?: unknown;
      headers?: Record<string, string>;
    })
  | Error;

export function mockFetch(replies: Reply[]) {
  const calls: Recorded[] = [];
  const queue = [...replies];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, headers: new Headers(init?.headers) });
    const next = queue.shift();
    if (next === undefined) throw new Error('mockFetch: no reply queued');
    if (next instanceof Error) throw next;
    const r = typeof next === 'function' ? next(url) : next;
    const body =
      typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
    return new Response(body, {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, remaining: () => queue.length };
}

/** A `sleep` that records the waits instead of waiting */
export function fakeSleep() {
  const waits: number[] = [];
  return {
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

export function captureIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (t: string) => out.push(t),
      stderr: (t: string) => err.push(t),
    },
    stdout: () => out.join(''),
    stderr: () => err.join(''),
  };
}
