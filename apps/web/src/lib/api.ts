/**
 * Browser API client. The access token lives only in memory; the refresh token is an
 * HttpOnly cookie the browser sends to /api/v1/auth/refresh. On a 401 the client
 * refreshes once and retries.
 */
export interface Problem {
  status: number;
  code: string;
  title: string;
  detail?: string;
  errors?: string[];
  requestId?: string;
  /** Extra members some errors carry, e.g. leadId on DUPLICATE_LEAD. */
  [extra: string]: unknown;
}

export class ApiError extends Error {
  constructor(public readonly problem: Problem) {
    super(problem.detail ?? problem.errors?.join(', ') ?? problem.title);
  }
}

export interface Session {
  accessToken: string;
  expiresIn: number;
  user: { id: string; email: string; fullName: string };
  organization: { id: string; name: string; slug: string };
}

let accessToken: string | null = null;
let refreshing: Promise<Session | null> | null = null;

export const setAccessToken = (t: string | null) => {
  accessToken = t;
};

export function refreshSession(): Promise<Session | null> {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' })
    .then(async (r) => (r.ok ? ((await r.json()) as Session) : null))
    .catch(() => null)
    .then((s) => {
      accessToken = s?.accessToken ?? null;
      return s;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}, retry = true): Promise<T> {
  const headers = new Headers(init.headers);
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers,
    credentials: 'include',
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  if (res.status === 401 && retry && !path.startsWith('/auth/')) {
    if (await refreshSession()) return api<T>(path, init, false);
  }
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({ status: res.status, code: 'NETWORK', title: res.statusText }))) as Problem;
    throw new ApiError(problem);
  }
  // 202 and 204 replies may have no body.
  const text = res.status === 204 ? '' : await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** A file from the API (authorized like any call), saved through the browser's download. */
export async function downloadFile(path: string, fallbackName: string, retry = true): Promise<void> {
  const headers = new Headers();
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(`/api/v1${path}`, { headers, credentials: 'include' });
  if (res.status === 401 && retry && (await refreshSession())) return downloadFile(path, fallbackName, false);
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({ status: res.status, code: 'NETWORK', title: res.statusText }))) as Problem;
    throw new ApiError(problem);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A file from the API as an object URL, for showing an image that needs the access token. Revoke it when done. */
export async function apiBlobUrl(path: string, retry = true): Promise<string> {
  const headers = new Headers();
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(`/api/v1${path}`, { headers, credentials: 'include' });
  if (res.status === 401 && retry && (await refreshSession())) return apiBlobUrl(path, false);
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({ status: res.status, code: 'NETWORK', title: res.statusText }))) as Problem;
    throw new ApiError(problem);
  }
  return URL.createObjectURL(await res.blob());
}

export interface Page<T> {
  data: T[];
  page: { nextCursor: string | null; hasMore: boolean };
}
