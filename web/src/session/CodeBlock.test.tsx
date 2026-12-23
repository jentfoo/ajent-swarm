import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CodeBlock } from './CodeBlock'

// shiki is mocked so the highlighted branch lands deterministically without
// loading grammar bundles, tokenResult mirrors the shape codeToTokens returns
const { codeToTokens, tokenResult } = vi.hoisted(() => {
  // tokenResult builds one codeToTokens result, one line, one token per entry
  function tokenResult(...contents: string[]) {
    return {
      tokens: [contents.map((content) => ({ content, color: '#FF7B72' }))],
      fg: '#e6edf3',
      bg: '#0d1117',
      themeName: 'github-dark',
    }
  }
  return { codeToTokens: vi.fn(async () => tokenResult('fmt', '.Println("hi")')), tokenResult }
})
vi.mock('shiki', () => ({ codeToTokens }))

type TokensResult = Awaited<ReturnType<typeof codeToTokens>>

// deferred() holds one highlighter result the test resolves by hand
function deferred() {
  let resolve!: (result: TokensResult) => void
  const promise = new Promise<TokensResult>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

// jsdom ships no clipboard, each file stubs it so the requirement stays
// visible at the call sites it covers
function stubClipboard(writeText: (text: string) => Promise<void>) {
  const fn = vi.fn(writeText)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: fn } })
  return fn
}

// setup() installs user-event's own clipboard stub, so the explicit one
// above must land after it to stay what the component writes through
function setupCopyUser(writeText: (text: string) => Promise<void>) {
  const user = userEvent.setup()
  const writes = stubClipboard(writeText)
  return { user, writes }
}

beforeEach(() => codeToTokens.mockClear())
afterEach(() => {
  delete (navigator as { clipboard?: unknown }).clipboard
  vi.useRealTimers()
})

describe('CodeBlock copy button', () => {
  it('copies the code prop verbatim from the plain fence', async () => {
    const { user, writes } = setupCopyUser(async () => {})
    render(<CodeBlock code={'const a = "<b>not html</b>"'} />)

    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writes).toHaveBeenCalledWith('const a = "<b>not html</b>"')
  })

  it('copies the same payload once highlighted', async () => {
    const { user, writes } = setupCopyUser(async () => {})
    render(<CodeBlock code={'fmt.Println("hi")'} lang={'go'} />)
    await act(async () => {}) // let the mocked highlighter land

    expect(document.querySelector('.fence code span')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writes).toHaveBeenCalledWith('fmt.Println("hi")')
  })

  it('pins the button outside the scrolling fence', async () => {
    stubClipboard(async () => {})
    render(<CodeBlock code={'x'} lang={'js'} />)
    await act(async () => {}) // the mocked highlighter resolves outside act otherwise

    // the pre scrolls horizontally, so the overlay must not ride inside it
    expect(document.querySelector('pre.fence')?.querySelector('button')).toBeNull()
    expect(document.querySelector('.fence-wrap > .copy-btn.fence-copy')).not.toBeNull()
  })

  it('flips the copied icon then resolves back', async () => {
    vi.useFakeTimers()
    stubClipboard(async () => {})
    render(<CodeBlock code={'x'} />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await act(async () => {}) // the write promise resolves on a microtask
    expect(screen.getByText('Copied').closest('[data-on]')).toHaveAttribute('data-on', 'true')

    act(() => vi.advanceTimersByTime(2_000))
    expect(screen.getByText('Copy').closest('[data-on]')).toHaveAttribute('data-on', 'true')
  })

  it('shows copy failed on a rejected write', async () => {
    const { user } = setupCopyUser(() => Promise.reject(new Error('denied')))
    render(<CodeBlock code={'x'} />)

    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(screen.getByText('Copy failed').closest('[data-on]')).toHaveAttribute('data-on', 'true')
  })

  it('renders hostile token content as escaped text, never markup', async () => {
    stubClipboard(async () => {})
    const hostile = '<img src=x onerror="window.__pwned = true">'
    codeToTokens.mockResolvedValueOnce(tokenResult(hostile))
    render(<CodeBlock code={hostile} lang={'js'} />)
    await act(async () => {}) // let the mocked highlighter land

    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('.fence')?.textContent).toContain(hostile)
  })
})

describe('CodeBlock fence staleness', () => {
  it('hides stale tokens while a changed fence re-highlights', async () => {
    stubClipboard(async () => {})
    const first = deferred()
    const second = deferred()
    codeToTokens.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const { rerender } = render(<CodeBlock code={'alpha'} lang={'js'} />)
    expect(screen.getByText('alpha')).toBeInTheDocument() // plain while pending

    first.resolve(tokenResult('alpha-hl'))
    await act(async () => {})
    expect(screen.getByText('alpha-hl')).toBeInTheDocument()

    rerender(<CodeBlock code={'beta'} lang={'js'} />)
    expect(screen.queryByText('alpha-hl')).toBeNull()
    expect(screen.getByText('beta')).toBeInTheDocument()

    second.resolve(tokenResult('beta-hl'))
    await act(async () => {})
    expect(screen.getByText('beta-hl')).toBeInTheDocument()
    expect(screen.queryByText('alpha-hl')).toBeNull()
  })

  it('clears tokens when the language is removed', async () => {
    stubClipboard(async () => {})
    const { rerender } = render(<CodeBlock code={'alpha'} lang={'js'} />)
    await act(async () => {}) // let the mocked highlighter land
    expect(document.querySelector('.fence code span')).not.toBeNull()

    rerender(<CodeBlock code={'alpha'} />)
    expect(document.querySelector('.fence code span')).toBeNull()
    expect(screen.getByText('alpha')).toBeInTheDocument()
  })

  it('copies the new code while the replacement highlight pends', async () => {
    const { user, writes } = setupCopyUser(async () => {})
    const first = deferred()
    const second = deferred()
    codeToTokens.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const { rerender } = render(<CodeBlock code={'alpha'} lang={'js'} />)
    first.resolve(tokenResult('alpha-hl'))
    await act(async () => {})

    rerender(<CodeBlock code={'beta'} lang={'js'} />)
    expect(screen.queryByText('alpha-hl')).toBeNull()
    expect(screen.getByText('beta')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writes).toHaveBeenCalledWith('beta')
  })

  it('falls back to plain when the new highlight fails', async () => {
    stubClipboard(async () => {})
    const { rerender } = render(<CodeBlock code={'alpha'} lang={'js'} />)
    await act(async () => {}) // first highlight lands
    expect(document.querySelector('.fence code span')).not.toBeNull()

    codeToTokens.mockRejectedValueOnce(new Error('unknown lang'))
    rerender(<CodeBlock code={'beta'} lang={'js'} />)
    await act(async () => {}) // rejection lands

    expect(document.querySelector('.fence code span')).toBeNull()
    expect(screen.getByText('beta')).toBeInTheDocument()
  })

  it('ignores a stale highlight landing out of order', async () => {
    stubClipboard(async () => {})
    const first = deferred()
    const second = deferred()
    codeToTokens.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const { rerender } = render(<CodeBlock code={'alpha'} lang={'js'} />)
    rerender(<CodeBlock code={'beta'} lang={'js'} />)

    second.resolve(tokenResult('beta-hl'))
    await act(async () => {})
    expect(screen.getByText('beta-hl')).toBeInTheDocument()

    first.resolve(tokenResult('alpha-hl')) // late arrival from the dropped fence
    await act(async () => {})
    expect(screen.getByText('beta-hl')).toBeInTheDocument()
    expect(screen.queryByText('alpha-hl')).toBeNull()
  })
})
