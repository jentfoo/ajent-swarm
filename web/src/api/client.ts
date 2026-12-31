// Typed fetch wrapper over the REST surface. Cookie auth rides
// automatically on same-origin calls, every failure surfaces as an ApiError
// carrying the backend's structured body, never a flattened string.

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly detail: string // the backend's own message, if any
  readonly retryAfter?: number // seconds until a retry may pass, from Retry-After

  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message === '' ? code : `${code}: ${message}`)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.detail = message
    this.retryAfter = retryAfter
  }
}

type UnauthorizedListener = (err: ApiError) => void

const unauthorizedListeners = new Set<UnauthorizedListener>()

// onUnauthorized registers a listener fired once per 401 response, so the auth
// layer can drop to the login screen wherever an expired session surfaces.
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener)
  return () => unauthorizedListeners.delete(listener)
}

function notifyUnauthorized(err: ApiError) {
  for (const listener of unauthorizedListeners) {
    listener(err)
  }
}

// Auth generation, bumped whenever a credential check confirms a session or
// a login lands one. A poll dispatched while anon can resolve 401 after the
// cookie exists, and that late notice must not bounce the new session back
// to the login screen.
let authEpoch = 0

type EpochListener = () => void

const epochListeners = new Set<EpochListener>()

// onAuthEpoch registers a listener fired once per credential landing, so
// non-React owners like the stream can re-arm without the auth context.
export function onAuthEpoch(listener: EpochListener): () => void {
  epochListeners.add(listener)
  return () => epochListeners.delete(listener)
}

// bumpAuthEpoch retires 401 notices from requests dispatched before the bump.
export function bumpAuthEpoch(): void {
  authEpoch++
  for (const cb of [...epochListeners]) cb()
}

const credentialEndListeners = new Set<() => void>()

// onCredentialEnd registers a listener fired once per credential ending, so
// non-React owners like the stream can drop their sockets without the auth
// context.
export function onCredentialEnd(listener: () => void): () => void {
  credentialEndListeners.add(listener)
  return () => credentialEndListeners.delete(listener)
}

// bumpCredentialEnd announces a revoked or expired session: the stream's
// upgrade authenticated once, so a live socket would otherwise outlive the
// session that opened it.
export function bumpCredentialEnd(): void {
  for (const cb of [...credentialEndListeners]) cb()
}

interface RequestOptions {
  method?: string
  body?: unknown
  signal?: AbortSignal
}

async function parseBody(res: Response): Promise<unknown> {
  if (res.status === 204) return undefined
  const text = await bodyText(res)
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError(res.status, 'bad_response', 'response was not valid JSON')
  }
}

// isAbortError matches abort rejections by name, some engines ship
// DOMException outside the Error chain so instanceof alone misses it.
function isAbortError(cause: unknown): boolean {
  return (cause as { name?: string } | undefined)?.name === 'AbortError'
}

// bodyText reads the response body, a failed stream surfaces as bad_response
// rather than a raw read error. Deliberate aborts still propagate.
async function bodyText(res: Response, retryAfter?: number): Promise<string> {
  try {
    return await res.text()
  } catch (cause) {
    if (isAbortError(cause)) throw cause
    throw new ApiError(res.status, 'bad_response', 'response body failed to read', retryAfter)
  }
}

// errorBody reads the standard envelope off a failed response, any other body
// shape still surfaces with its status and a generic code. A body stream
// failure resolves with its pre-wrapped error so a 401 still notifies.
async function errorBody(res: Response): Promise<ApiError> {
  const retryAfter = retryAfterOf(res)
  let text: string
  try {
    text = await bodyText(res, retryAfter)
  } catch (cause) {
    if (cause instanceof ApiError) return cause
    throw cause
  }
  if (text !== '') {
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string }
      if (typeof parsed.error === 'string') {
        return new ApiError(res.status, parsed.error, parsed.message ?? '', retryAfter)
      }
    } catch {
      // fall through to the generic code
    }
  }
  return new ApiError(res.status, 'unknown_error', '', retryAfter)
}

// retryAfterOf reads the Retry-After delta-seconds form, the only one swarm
// sends, absent or unusable answers undefined
function retryAfterOf(res: Response): number | undefined {
  const secs = Number(res.headers.get('retry-after'))
  if (!Number.isFinite(secs) || secs <= 0) return undefined
  return Math.ceil(secs)
}

// request performs one API call and unwraps the standard error envelope.
export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const epoch = authEpoch
  let res: Response
  try {
    res = await fetch(path, {
      method: opts.method ?? 'GET',
      headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
      signal: opts.signal,
    })
  } catch (cause) {
    if (isAbortError(cause)) throw cause
    throw new ApiError(0, 'network_error', `request to ${path} failed`)
  }
  return unwrap<T>(res, epoch)
}

// postForm uploads one multipart body, the browser supplies the boundary.
export async function postForm<T>(path: string, form: FormData): Promise<T> {
  const epoch = authEpoch
  let res: Response
  try {
    res = await fetch(path, { method: 'POST', body: form, credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, 'network_error', `request to ${path} failed`)
  }
  return unwrap<T>(res, epoch)
}

// unwrap turns every failure into an ApiError carrying the structured body.
// A 401 only notifies when the request rode the current auth generation.
async function unwrap<T>(res: Response, epoch: number): Promise<T> {
  if (!res.ok) {
    const err = await errorBody(res)
    if (res.status === 401 && epoch === authEpoch) notifyUnauthorized(err)
    throw err
  }
  return (await parseBody(res)) as T
}

export async function get<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return request<T>(path, { ...opts, method: 'GET' })
}

export async function post<T>(path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  return request<T>(path, { ...opts, method: 'POST', body })
}

export async function put<T>(path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  return request<T>(path, { ...opts, method: 'PUT', body })
}

export async function patch<T>(
  path: string,
  body?: unknown,
  opts: RequestOptions = {},
): Promise<T> {
  return request<T>(path, { ...opts, method: 'PATCH', body })
}

export async function del<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return request<T>(path, { ...opts, method: 'DELETE' })
}
