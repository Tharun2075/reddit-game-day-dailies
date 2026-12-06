import type {
  ProgressRequest,
  ApiErrorResponse,
  ResultsResponse,
  ShareResponse,
  SubmitRequest,
  SubmitResponse,
  TeaserResponse,
  TodayResponse,
} from '../shared/types';

async function handleJson<T>(res: Response): Promise<T> {
  // A gateway error page is HTML, not JSON; fall back to a plain status message.
  const raw = await res.text();
  let data: T | ApiErrorResponse;
  try {
    data = (raw ? JSON.parse(raw) : {}) as T | ApiErrorResponse;
  } catch {
    data = { error: `Request failed (${res.status})` } as ApiErrorResponse;
  }
  if (!res.ok) {
    const err = data as ApiErrorResponse;
    const error = new Error(err.error || `Request failed (${res.status})`) as Error & {
      code?: string;
    };
    if (err.code) error.code = err.code;
    throw error;
  }
  return data as T;
}

/** First load after an idle spell can hit a cold server: retry network errors and 5xx twice before showing an error. */
export async function fetchToday(): Promise<TodayResponse> {
  for (let attempt = 0; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetch('/api/today', { method: 'GET', credentials: 'same-origin' });
    } catch (e) {
      if (attempt >= 2) throw e;
    }
    if (res && (res.status < 500 || attempt >= 2)) return handleJson<TodayResponse>(res);
    await new Promise((done) => setTimeout(done, 700 * (attempt + 1)));
  }
}

export async function submitAnswers(payload: SubmitRequest): Promise<SubmitResponse> {
  const res = await fetch('/api/submit', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return handleJson<SubmitResponse>(res);
}

/** Saves the half-played state; fire-and-forget, a failed save only costs resume. */
export async function saveProgress(payload: ProgressRequest): Promise<void> {
  const res = await fetch('/api/progress', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  await handleJson<{ ok: boolean }>(res);
}

export async function fetchLiveResults(dayKey?: string): Promise<ResultsResponse> {
  const qs = dayKey ? `?day=${encodeURIComponent(dayKey)}` : '';
  const res = await fetch(`/api/results${qs}`, {
    method: 'GET',
    credentials: 'same-origin',
  });
  return handleJson<ResultsResponse>(res);
}

export async function fetchTeaser(): Promise<TeaserResponse> {
  const res = await fetch('/api/teaser', {
    method: 'GET',
    credentials: 'same-origin',
  });
  return handleJson<TeaserResponse>(res);
}

export async function fetchSharePreview(): Promise<ShareResponse> {
  const res = await fetch('/api/share', { method: 'GET', credentials: 'same-origin' });
  return handleJson<ShareResponse>(res);
}

/** Posts the exact previewed text as the player; the server refuses if the numbers moved. Retries a gateway 502/503/504 once after 1.5 s. */
export async function postShare(text: string, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<ShareResponse> {
  const send = () =>
    fetch('/api/share', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
  let res = await send();
  // A cold gateway can answer 502/503/504 before the app runs; one retry is safe (a duplicate gets 409 ALREADY_SHARED).
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    await wait(1500);
    res = await send();
  }
  return handleJson<ShareResponse>(res);
}
