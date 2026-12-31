import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ApiError,
  bumpAuthEpoch,
  bumpCredentialEnd,
  onCredentialEnd,
  onUnauthorized,
  postForm,
  request,
} from './client'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

// streamFailureResponse answers headers with a body stream that dies before
// any bytes land, the shape a dropped connection leaves behind.
function streamFailureResponse(status: number, headers?: HeadersInit, cause?: unknown): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.error(cause ?? new TypeError('stream failed'))
      },
    }),
    { status, headers },
  )
}

describe('request', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // holdFetch parks the next request's response so a test can settle it after
  // an epoch bump.
  function holdFetch(): (res: Response) => void {
    let settle!: (res: Response) => void
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          settle = resolve
        }),
    )
    return (res) => settle(res)
  }

  it('unwraps JSON bodies and leaves 204 as undefined', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { username: 'you' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    await expect(request('/api/me')).resolves.toEqual({ username: 'you' })
    await expect(request<void>('/api/auth/logout', { method: 'POST' })).resolves.toBeUndefined()
  })

  it('surfaces the structured error body as an ApiError', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(409, { error: 'seat-held', message: 'held by human-2' }),
    )
    const err = await request('/api/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 409, code: 'seat-held', detail: 'held by human-2' })
  })

  it('falls back to a generic code when the body is not an envelope', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>', { status: 500 }))
    const err = await request('/api/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 500, code: 'unknown_error' })
  })

  it('carries Retry-After seconds onto the error', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'rate_limited', message: 'too many attempts' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '120' },
      }),
    )
    const err = await request('/api/auth/login', { method: 'POST' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 429, code: 'rate_limited', retryAfter: 120 })
  })

  it('drops an unusable Retry-After header', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'rate_limited' }), {
        status: 429,
        headers: { 'Retry-After': 'tomorrow' },
      }),
    )
    const err = await request('/api/auth/login', { method: 'POST' }).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'rate_limited', retryAfter: undefined })
  })

  it('wraps a failed body stream on a success response', async () => {
    fetchMock.mockResolvedValueOnce(streamFailureResponse(200))
    const err = await request('/api/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 200, code: 'bad_response' })

    // postForm funnels through the same unwrap
    fetchMock.mockResolvedValueOnce(streamFailureResponse(200))
    const formErr = await postForm('/api/sessions/x/attachments', new FormData()).catch(
      (e: unknown) => e,
    )
    expect(formErr).toMatchObject({ status: 200, code: 'bad_response' })
  })

  it('wraps a failed body stream on an error response', async () => {
    fetchMock.mockResolvedValueOnce(streamFailureResponse(500))
    const err = await request('/api/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 500, code: 'bad_response' })
  })

  it('keeps Retry-After on a stream-failed error body', async () => {
    fetchMock.mockResolvedValueOnce(streamFailureResponse(429, { 'Retry-After': '30' }))
    const err = await request('/api/auth/login', { method: 'POST' }).catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 429, code: 'bad_response', retryAfter: 30 })
  })

  it('propagates an aborted body read as AbortError', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError')
    fetchMock.mockResolvedValueOnce(streamFailureResponse(200, undefined, abort))
    await expect(request('/api/x')).rejects.toBe(abort)
  })

  it('notifies listeners once per unauthorized response', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: 'unauthorized' }))
    const seen: number[] = []
    const off = onUnauthorized(() => seen.push(1))
    await request('/api/sessions').catch(() => undefined)
    expect(seen).toEqual([1])
    off()
  })

  it('notifies unauthorized when the 401 body stream fails', async () => {
    fetchMock.mockResolvedValueOnce(streamFailureResponse(401))
    const seen: number[] = []
    const off = onUnauthorized(() => seen.push(1))
    const err = await request('/api/sessions').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 401, code: 'bad_response' })
    expect(seen).toEqual([1])
    off()
  })

  it('drops 401 notices from requests dispatched before an epoch bump', async () => {
    const settle = holdFetch()
    const seen: number[] = []
    const off = onUnauthorized(() => seen.push(1))
    const pending = request('/api/sessions').catch(() => undefined)
    bumpAuthEpoch()
    settle(jsonResponse(401, { error: 'unauthorized' }))
    await pending
    expect(seen).toEqual([])
    off()
  })

  it('drops a stream-failed 401 notice from a stale epoch', async () => {
    const settle = holdFetch()
    const seen: number[] = []
    const off = onUnauthorized(() => seen.push(1))
    const pending = request('/api/sessions').catch(() => undefined)
    bumpAuthEpoch()
    settle(streamFailureResponse(401))
    await pending
    expect(seen).toEqual([])
    off()
  })

  it('notifies for 401s dispatched after an epoch bump', async () => {
    bumpAuthEpoch()
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: 'unauthorized' }))
    const seen: number[] = []
    const off = onUnauthorized(() => seen.push(1))
    await request('/api/sessions').catch(() => undefined)
    expect(seen).toEqual([1])
    off()
  })

  it('fires credential-end listeners once per bump and cleans up', () => {
    const seen: number[] = []
    const off = onCredentialEnd(() => seen.push(1))
    bumpCredentialEnd()
    off()
    bumpCredentialEnd() // a removed listener stays quiet
    expect(seen).toEqual([1])
  })
})
