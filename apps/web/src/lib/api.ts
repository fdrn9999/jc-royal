import { MEMBER_HEADER } from '@jc/types';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

let onMaintenance: (() => void) | null = null;
/** Called when a request is refused for maintenance, so the banner shows it without waiting for the next poll. */
export function setMaintenanceListener(f: () => void) {
  onMaintenance = f;
}

let onAccountChanged: (() => void) | null = null;
/** Called when a request made for one member (`member`) is refused because another is signed in by now (in another tab). */
export function setAccountListener(f: () => void) {
  onAccountChanged = f;
}

/**
 * How long a read may hear nothing from the server before it is given up. Generous, for a bad mobile line: a packet
 * lost there is sent again after about 1, 2, 4 and 8 s, so a connection that still works is heard from well within it.
 * It counts silence and not the whole time, so a long answer that keeps coming (a file of hands) is never cut off.
 */
const SILENCE_MS = 30_000;

/** Ends a read (`signal`) when nothing has come for SILENCE_MS, or when its caller cancels it, until `end`. */
function listen(caller?: AbortSignal) {
  const ctl = new AbortController();
  const cancel = () => ctl.abort(caller?.reason);
  if (caller?.aborted) cancel();
  caller?.addEventListener('abort', cancel);
  let timer: ReturnType<typeof setTimeout>;
  // Not AbortSignal.timeout: it cannot start over with each piece that comes, nor be cleared.
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctl.abort(new DOMException('no answer', 'TimeoutError')), SILENCE_MS);
  };
  heard();
  return {
    signal: ctl.signal,
    async text(res: Response) {
      const body = res.body?.getReader();
      if (!body) return res.text();
      const utf8 = new TextDecoder();
      let text = '';
      for (;;) {
        heard();
        const { done, value } = await body.read();
        if (done) return text + utf8.decode();
        text += utf8.decode(value, { stream: true });
      }
    },
    end() {
      clearTimeout(timer);
      caller?.removeEventListener('abort', cancel);
    },
  };
}

/**
 * Same-origin JSON client; the session lives in an HttpOnly cookie. A read that is never answered fails like a lost
 * connection (`listen`). A write has no limit: it may have reached the server, so the page does not call it failed.
 * `member`: whose page asks, for a route that refuses when that is no longer who is signed in (409 account_changed).
 */
export async function api<T>(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; member?: string } = {}): Promise<T> {
  const method = init.method ?? (init.body !== undefined ? 'POST' : 'GET');
  const read = method === 'GET' ? listen(init.signal) : null;
  let res: Response;
  let text: string;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      signal: read?.signal ?? init.signal,
      headers: {
        ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
        ...(init.member !== undefined && { [MEMBER_HEADER]: init.member }),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    text = await (read ?? res).text(res);
  } finally {
    read?.end();
  }
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    if (e?.code === 'maintenance') onMaintenance?.();
    if (e?.code === 'account_changed') onAccountChanged?.();
    throw new ApiError(res.status, e?.code ?? 'internal', e?.message ?? res.statusText, e?.details);
  }
  return data as T;
}
