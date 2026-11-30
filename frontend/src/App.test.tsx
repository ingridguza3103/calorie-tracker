import { stubApiFetch } from './test/mockApiFetch'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { THEME_KEY } from './theme'

const fetchMock = vi.fn<typeof fetch>()
const person = { id: 1, username: 'Alice' }
const passphrase = 'a sample phrase for testing'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function loginForm() {
  render(<App />)
  await screen.findByRole('heading', { name: 'Welcome back.' })
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Username'), person.username)
  await user.type(screen.getByLabelText('Password'), passphrase)
  return user
}

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
  fetchMock.mockReset().mockImplementation((input) => Promise.resolve(json({}, input === '/api/profile' ? 404 : 401)))
  stubApiFetch(fetchMock)
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }))
})

describe('Session restoration after returning to a page', () => {
  async function restored() {
    fetchMock.mockImplementation((url) => Promise.resolve(url === '/api/auth/me' ? json(person) : json({}, 404)))
    const view = render(<App />)
    await screen.findByRole('heading', { name: 'Welcome, Alice.' })
    // The heading can commit before passive effects and the profile read settle.
    await screen.findByRole('radiogroup', { name: 'Weight goal' })
    return view
  }
  function checks() { return fetchMock.mock.calls.filter(([url]) => url === '/api/auth/me') }
  function pendingCheck() {
    let finish!: (value: Response) => void
    const waiting = new Promise<Response>((resolve) => { finish = resolve })
    const fallback = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((url, options) => url === '/api/auth/me' ? waiting : fallback(url, options))
    return finish
  }

  it.each(['focus', 'pageshow', 'visibilitychange'])('returns to login after expiry on %s', async (event) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await restored()
    fetchMock.mockResolvedValue(json({}, 401))
    await act(async () => { (event === 'visibilitychange' ? document : window).dispatchEvent(new Event(event)) })
    expect(await screen.findByRole('heading', { name: 'Welcome back.' })).toBeInTheDocument()
  })

  it('keeps a valid session and drafts when returning to the page', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await restored()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(checks()).toHaveLength(2))
    expect(screen.getByRole('heading', { name: 'Welcome, Alice.' })).toBeInTheDocument()
  })

  it('requires login if another account has replaced the session cookie', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await restored()
    fetchMock.mockResolvedValue(json({ id: 2, username: 'Bob' }))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await screen.findByRole('heading', { name: 'Welcome back.' })
    expect(screen.queryByText('Welcome, Bob.')).not.toBeInTheDocument()
  })

  it('does not contact the server while hidden or duplicate an in-flight check', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await restored()
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(checks()).toHaveLength(1)
    const finish = pendingCheck()
    visibility.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('pageshow'))
    })
    expect(checks()).toHaveLength(2)
    await act(async () => { finish(json(person)) })
  })

  it('preserves the account after a failed check and allows a later retry', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await restored()
    fetchMock.mockResolvedValue(json({}, 403))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByRole('heading', { name: 'Welcome, Alice.' })).toBeInTheDocument()
    fetchMock.mockResolvedValue(json({}, 401))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await screen.findByRole('heading', { name: 'Welcome back.' })
  })

  it('aborts pending checks and removes listeners when leaving the account', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const view = await restored()
    const finish = pendingCheck()
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(checks()).toHaveLength(2))
    const signal = checks()[1][1]?.signal
    view.unmount()
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      finish(json({}, 401))
      window.dispatchEvent(new Event('focus'))
    })
    expect(checks()).toHaveLength(2)
  })
})

describe('Accounts', () => {
  it('checks the existing session before displaying the login form', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    render(<App />)
    expect(screen.getByRole('status')).toHaveTextContent('Checking your session')
    await act(async () => {
      finish(json({}, 401))
    })
    expect(await screen.findByRole('heading', { name: 'Welcome back.' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/me',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
  })

  it('logs in, shows pending state, and displays the authenticated user', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockResolvedValueOnce(json({}, 401)).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const user = await loginForm()
    await user.click(screen.getByRole('button', { name: 'Log in to your account' }))
    expect(screen.getByRole('button', { name: /logging in/i })).toBeDisabled()
    expect(screen.getByLabelText('Username')).toBeDisabled()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/auth/login',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Protection': '1' },
        body: JSON.stringify({ username: person.username, password: passphrase }),
      }),
    )
    await act(async () => {
      finish(json(person))
    })
    expect(await screen.findByRole('heading', { name: 'Welcome, Alice.' })).toBeInTheDocument()
    expect(localStorage.length).toBe(1)
    expect(localStorage.getItem(THEME_KEY)).toBe('light')
  })

  it('registers an account and supports showing and hiding the password', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockResolvedValueOnce(json({}, 401)).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Sign up' }))
    expect(screen.getByRole('heading', { name: 'Make it your own.' })).toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toHaveAttribute('minlength', '8')
    await user.type(screen.getByLabelText('Username'), person.username)
    await user.type(screen.getByLabelText('Password'), passphrase)
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text')
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password')
    await user.click(screen.getByRole('button', { name: 'Create account' }))
    expect(screen.getByRole('button', { name: /creating account/i })).toBeDisabled()
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/auth/register')
    await act(async () => {
      finish(json(person, 201))
    })
    expect(await screen.findByRole('heading', { name: 'Welcome, Alice.' })).toBeInTheDocument()
  })

  it.each([
    [401, 'Incorrect username or password.'],
    [403, 'This request could not be verified. Refresh the page and try again.'],
    [409, 'That username is already taken. Please choose another.'],
    [422, 'Check your username and password, then try again.'],
    [429, 'Too many attempts. Please wait a minute and try again.'],
    [500, 'Something went wrong. Please try again.'],
  ])('shows a useful message for HTTP %s and lets the user retry', async (status, message) => {
    fetchMock.mockResolvedValueOnce(json({}, 401)).mockResolvedValueOnce(json({}, status))
    const user = await loginForm()
    await user.click(screen.getByRole('button', { name: 'Log in to your account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('button', { name: 'Log in to your account' })).toBeEnabled()
  })

  it('handles network failures during form submission', async () => {
    fetchMock.mockResolvedValueOnce(json({}, 401)).mockRejectedValueOnce(new TypeError('offline'))
    const user = await loginForm()
    await user.click(screen.getByRole('button', { name: 'Log in to your account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not connect.')
  })

  it.each([null, {}, { id: 'wrong', username: 'Alice' }, { id: 1 }, { id: 1, username: 2 }])(
    'handles an invalid account response: %j',
    async (body) => {
      fetchMock.mockResolvedValueOnce(json({}, 401)).mockResolvedValueOnce(json(body))
      const user = await loginForm()
      await user.click(screen.getByRole('button', { name: 'Log in to your account' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('We could not load your account.')
    },
  )

  it('handles malformed JSON in the account response', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(new Response('invalid JSON'))
    const user = await loginForm()
    await user.click(screen.getByRole('button', { name: 'Log in to your account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not connect.')
  })

  it('clears the password and errors when changing form mode', async () => {
    fetchMock.mockResolvedValueOnce(json({}, 401)).mockResolvedValueOnce(json({}, 401))
    const user = await loginForm()
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    await user.click(screen.getByRole('button', { name: 'Log in to your account' }))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Sign up' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toHaveValue('')
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password')
    await user.click(screen.getByRole('button', { name: /^Log in$/ }))
    expect(screen.getByRole('heading', { name: 'Welcome back.' })).toBeInTheDocument()
  })

  it('restores a signed-in user and logs out', async () => {
    let finish!: (response: Response) => void
    fetchMock.mockResolvedValueOnce(json(person)).mockResolvedValueOnce(json({}, 404)).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Welcome, Alice.' })).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Log out' }))
    expect(screen.getByRole('button', { name: 'Logging out…' })).toBeDisabled()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRF-Protection': '1' },
      }),
    )
    await act(async () => {
      finish(new Response(null, { status: 204 }))
    })
    expect(await screen.findByRole('heading', { name: 'Welcome back.' })).toBeInTheDocument()
  })

  it('retains the user after a failed logout and allows another attempt', async () => {
    fetchMock
      .mockResolvedValueOnce(json(person))
      .mockResolvedValueOnce(json({}, 404))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Log out' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not connect.')
    expect(screen.getByRole('heading', { name: 'Welcome, Alice.' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Log out' }))
    expect(await screen.findByRole('heading', { name: 'Welcome back.' })).toBeInTheDocument()
  })

  it('lets the user retry a failed session check', async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json({}, 401))
    render(<App />)
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent('Something went wrong.')
    await userEvent.setup().click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByRole('heading', { name: 'Welcome back.' })).toBeInTheDocument()
  })

  it.each([false, true])('cancels the session check on unmount (rejected: %s)', async (reject) => {
    let finish!: (value: Response) => void
    let fail!: (reason: Error) => void
    fetchMock.mockReturnValueOnce(
      new Promise((resolve, rejection) => {
        finish = resolve
        fail = rejection
      }),
    )
    const { unmount } = render(<App />)
    const signal = fetchMock.mock.calls[0]?.[1]?.signal
    unmount()
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      if (reject) fail(new Error('cancelled'))
      else finish(json(person))
    })
  })
})

describe('Theme', () => {
  it('switches the colors and remembers the choice', async () => {
    render(<App />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Switch to dark mode' }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    expect(localStorage.getItem(THEME_KEY)).toBe('dark')
    await user.click(screen.getByRole('button', { name: 'Switch to light mode' }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'light')
    await screen.findByRole('heading', { name: 'Welcome back.' })
  })

  it.each(['dark', 'light'])('uses the saved %s theme', async (theme) => {
    localStorage.setItem(THEME_KEY, theme)
    render(<App />)
    await screen.findByRole('heading', { name: 'Welcome back.' })
    expect(document.documentElement).toHaveAttribute('data-theme', theme)
  })

  it('uses the system preference when no valid theme is saved', async () => {
    localStorage.setItem(THEME_KEY, 'invalid')
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
    render(<App />)
    await screen.findByRole('heading', { name: 'Welcome back.' })
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
  })

  it('works when storage and matchMedia are unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.stubGlobal('matchMedia', undefined)
    render(<App />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Switch to dark mode' }))
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark')
    await screen.findByRole('heading', { name: 'Welcome back.' })
  })
})
