// Thin typed client for the Devvit server routes (same-origin /api/*).
import type {
  AtlasResponse, CreateRequest, CreateResponse, ErrorResponse, HintResponse, InitResponse, ShareResponse,
  SolveRequest, SolveResponse, VoteRequest, VoteResponse,
} from '../shared/protocol.ts';

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status = 0) { super(message); this.status = status; }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined
    ? { method: 'GET' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({ error: `Request failed (${res.status})` }))) as T | ErrorResponse;
  if (!res.ok || (data && typeof data === 'object' && 'error' in data)) {
    throw new ApiError((data as ErrorResponse).error || `Request failed (${res.status})`, res.status);
  }
  return data as T;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Retry a read on a cold start: network failures and 5xx get up to len(waits) more tries; 4xx answers are final. */
export async function withRetry<T>(fn: () => Promise<T>, waits: number[] = [400, 900, 1600], wait = sleep): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const final = e instanceof ApiError && e.status > 0 && e.status < 500;
      if (final || i >= waits.length) throw e;
      await wait(waits[i]!);
    }
  }
}

/** One more try after a gateway error (cold start 502/503/504): safe for share, a duplicate gets 409 already shared. */
export async function retryGateway<T>(fn: () => Promise<T>, waitMs = 1500, wait = sleep): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof ApiError && [502, 503, 504].includes(e.status))) throw e;
    await wait(waitMs);
    return fn();
  }
}

export const api = {
  init: () => withRetry(() => call<InitResponse>('/api/init')),
  solve: (req: SolveRequest) => call<SolveResponse>('/api/solve', req),
  create: (req: CreateRequest) => call<CreateResponse>('/api/create', req),
  vote: (req: VoteRequest) => call<VoteResponse>('/api/vote', req),
  atlas: () => call<AtlasResponse>('/api/atlas'),
  hint: () => call<HintResponse>('/api/hint', {}),
  shareComment: () => retryGateway(() => call<ShareResponse>('/api/share-comment', {})),
};
