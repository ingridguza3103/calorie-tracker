import { stubApiFetch } from './test/mockApiFetch'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { apple, diaryDay } from './test/diaryFixtures'
import { goalLabels } from './profiles'
import type { Goal, Profile, ProfileInput } from './profiles'

const fetchMock = vi.fn<typeof fetch>()
const person = { id: 1, username: 'Alice' }
const input: ProfileInput = {
  goal: 'maintain',
  age: 30,
  height_cm: 168.5,
  current_weight_kg: 75,
  gender: 'female',
  activity_description: 'Desk work and evening walks.',
  gym_sessions_per_week: 2,
  steps_per_day: 6000,
  target_weight_kg: null,
  target_date: null,
}
const stored: Profile = {
  ...input,
  created_at: '2026-01-01T12:00:00Z',
  updated_at: '2026-01-01T12:00:00Z',
}
let saved: Profile | null

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function futureDate(days = 90) {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

async function start(goal: Goal = 'maintain') {
  render(<App />)
  const user = userEvent.setup()
  await user.click(
    await screen.findByRole('radio', {
      name: new RegExp(`^${goalLabels[goal]}`),
    }),
  )
  await user.click(screen.getByRole('button', { name: /continue/i }))
  return user
}

async function fillDetails(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Age (years)'), '30')
  await user.type(screen.getByLabelText('Height (cm)'), '168.5')
  await user.type(screen.getByLabelText('Current weight (kg)'), '75')
  await user.selectOptions(screen.getByLabelText('Gender'), 'female')
  await user.type(
    screen.getByLabelText('Weekly activity'),
    '  Desk work and evening walks.  ',
  )
  await user.type(screen.getByLabelText('Gym sessions per week'), '2')
  await user.type(screen.getByLabelText('Average daily steps'), '6000')
}

async function openProfile() {
  await userEvent.setup().click(await screen.findByRole('link', { name: 'Profile' }))
  return screen.findByRole('heading', { name: 'Your profile is ready.' })
}

async function editProfileButton() {
  await openProfile()
  return screen.findByRole('button', { name: 'Edit profile' })
}

function profileCalls() {
  return fetchMock.mock.calls.filter(
    ([url, options]) => url === '/api/profile' && options?.method === 'PUT',
  )
}

beforeEach(() => {
  saved = null
  localStorage.clear()
  fetchMock.mockReset().mockImplementation(async (url, options) => {
    if (String(url).startsWith('/api/diary?')) return json(diaryDay(new URL(String(url), 'http://local.test').searchParams.get('date')!))
    if (url === '/api/plan') return json({}, 404)
    if (url === '/api/auth/me') return json(person)
    if (url === '/api/auth/logout') return new Response(null, { status: 204 })
    if (options?.method === 'PUT') {
      saved = {
        ...stored,
        ...(JSON.parse(String(options.body)) as ProfileInput),
      }
      return json(saved, 201)
    }
    return saved ? json(saved) : json({}, 404)
  })
  stubApiFetch(fetchMock)
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }))
})

describe('Decimal measurements', () => {
  it.each(['.', ','])('accepts %s separators without losing partially typed current or target weights', async (separator) => {
    const user = await start('gain')
    await fillDetails(user)
    const height = screen.getByLabelText('Height (cm)')
    const current = screen.getByLabelText('Current weight (kg)')
    for (const field of [height, current]) {
      expect(field).toHaveAttribute('type', 'text')
      expect(field).toHaveAttribute('inputmode', 'decimal')
    }
    await user.clear(height)
    await user.type(height, '168' + separator + '5')
    await user.clear(current)
    await user.type(current, '75' + separator)
    expect(current).toHaveValue('75' + separator)
    await user.type(current, '5')
    await user.click(screen.getByRole('button', { name: /continue/i }))
    const target = screen.getByLabelText('Target weight (kg)')
    expect(target).toHaveAttribute('type', 'text')
    expect(target).toHaveAttribute('inputmode', 'decimal')
    await user.type(target, '77' + separator)
    expect(target).toHaveValue('77' + separator)
    await user.type(target, '5')
    fireEvent.change(screen.getByLabelText('Target date'), { target: { value: futureDate() } })
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    await screen.findByRole('button', { name: 'Create my plan' })
    expect(saved).toMatchObject({ height_cm: 168.5, current_weight_kg: 75.5, target_weight_kg: 77.5 })
  })

  it.each(['75..5', '75,5.2', '1e2', '0x4b', 'Infinity', ''])('rejects invalid weight %j before saving', async (value) => {
    const user = await start()
    await fillDetails(user)
    fireEvent.change(screen.getByLabelText('Current weight (kg)'), { target: { value } })
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    expect(screen.getByLabelText('Current weight (kg)')).toHaveAttribute('aria-invalid', 'true')
    expect(profileCalls()).toHaveLength(0)
  })
})

describe('Onboarding', () => {
  it('opens the saved goal editor from a rejected calorie plan', async () => {
    saved = { ...stored, goal: 'lose', target_weight_kg: 70, target_date: futureDate(7) }
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((url, options) => {
      if (url === '/api/plan' && options?.method === 'POST')
        return Promise.resolve(json({ detail: {
          code: 'timeline_too_short', message: 'This goal needs more time.',
          suggested_target_date: futureDate(150),
        } }, 422))
      return original(url, options)
    })
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('link', { name: 'Plan' }))
    await user.click(await screen.findByRole('button', { name: 'Create my plan' }))
    await user.click(await screen.findByRole('button', { name: 'Adjust goal' }))
    expect(screen.getByRole('heading', { name: 'Where would you like to get?' })).toBeInTheDocument()
    expect(screen.getByLabelText('Target weight (kg)')).toHaveValue('70')
    fireEvent.change(screen.getByLabelText('Target date'), { target: { value: futureDate(150) } })
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(await screen.findByRole('button', { name: 'Create my plan' })).toBeEnabled()
    expect(saved?.target_date).toBe(futureDate(150))
  })

  it('requires a goal before continuing and supports native radio keyboard navigation', async () => {
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /continue/i }))
    expect(screen.getByRole('alert')).toHaveTextContent('highlighted fields')
    expect(screen.getByText('Choose a goal to continue.')).toBeInTheDocument()
    const gain = screen.getByRole('radio', { name: /^Gain weight/ })
    await waitFor(() => expect(gain).toHaveFocus())
    await user.keyboard('[Space][ArrowRight]')
    expect(screen.getByRole('radio', { name: /^Lose weight/ })).toBeChecked()
    await user.click(screen.getByRole('button', { name: /continue/i }))
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Tell us about you.' }),
      ).toHaveFocus()
    })
  })

  it('saves a maintain goal in two steps without target fields or private browser storage', async () => {
    const user = await start()
    expect(screen.getByText('Step 2 of 2')).toBeInTheDocument()
    await fillDetails(user)
    expect(
      screen.queryByLabelText('Target weight (kg)'),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(
      await openProfile(),
    ).toBeInTheDocument()
    expect(profileCalls()).toHaveLength(1)
    expect(profileCalls()[0]).toEqual([
      '/api/profile',
      expect.objectContaining({
        method: 'PUT',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Protection': '1',
        },
        body: JSON.stringify(input),
      }),
    ])
    expect(localStorage.length).toBe(1)
    expect(Object.values(localStorage).join()).not.toContain(
      input.activity_description,
    )
  })

  it.each(['gain', 'lose'] as const)(
    'saves a %s goal with a target and date',
    async (goal) => {
      const user = await start(goal)
      await fillDetails(user)
      await user.click(screen.getByRole('button', { name: /continue/i }))
      expect(screen.getByText('Step 3 of 3')).toBeInTheDocument()
      await user.type(
        screen.getByLabelText('Target weight (kg)'),
        goal === 'gain' ? '80.5' : '70.5',
      )
      fireEvent.change(screen.getByLabelText('Target date'), {
        target: { value: futureDate() },
      })
      expect(screen.getByLabelText('Target date')).toHaveAttribute(
        'min',
        futureDate(1),
      )
      await user.click(screen.getByRole('button', { name: /save profile/i }))
      await openProfile()
      expect(saved).toMatchObject({
        ...input,
        goal,
        target_weight_kg: goal === 'gain' ? 80.5 : 70.5,
        target_date: futureDate(),
      })
      expect(screen.getByText('Target date')).toBeInTheDocument()
    },
  )

  it('keeps entered details when going back and clears obsolete targets when switching to maintain', async () => {
    const user = await start('gain')
    await fillDetails(user)
    await user.click(screen.getByRole('button', { name: /continue/i }))
    await user.type(screen.getByLabelText('Target weight (kg)'), '80')
    fireEvent.change(screen.getByLabelText('Target date'), {
      target: { value: futureDate() },
    })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByLabelText('Height (cm)')).toHaveValue('168.5')
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await user.click(screen.getByRole('radio', { name: /^Maintain weight/ }))
    await user.click(screen.getByRole('button', { name: /continue/i }))
    expect(screen.getByLabelText('Weekly activity')).toHaveValue(
      '  Desk work and evening walks.  ',
    )
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    await openProfile()
    expect(saved).toMatchObject({
      goal: 'maintain',
      target_weight_kg: null,
      target_date: null,
    })
  })

  it('shows inline errors, focuses the first invalid field, and accepts zero activity counts', async () => {
    const user = await start()
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    await waitFor(() => expect(screen.getByLabelText('Age (years)')).toHaveFocus())
    expect(screen.getByLabelText('Age (years)')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(
      screen.getByText('Describe your week in 1–2,000 characters.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Choose an option.')).toBeInTheDocument()
    expect(profileCalls()).toHaveLength(0)
    await fillDetails(user)
    for (const label of ['Gym sessions per week', 'Average daily steps']) {
      await user.clear(screen.getByLabelText(label))
      await user.type(screen.getByLabelText(label), '0')
    }
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    await openProfile()
    expect(saved).toMatchObject({ gym_sessions_per_week: 0, steps_per_day: 0 })
  })

  it('rejects underage values, out-of-range measurements, and fractional counts before saving', async () => {
    const user = await start()
    await fillDetails(user)
    fireEvent.change(screen.getByLabelText('Age (years)'), {
      target: { value: '17' },
    })
    fireEvent.change(screen.getByLabelText('Height (cm)'), {
      target: { value: '301' },
    })
    fireEvent.change(screen.getByLabelText('Gym sessions per week'), {
      target: { value: '2.5' },
    })
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(
      screen.getByText('Enter a value from 18 to 120.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Enter a value from 50 to 300.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Enter a whole number.')).toBeInTheDocument()
    expect(profileCalls()).toHaveLength(0)
  })

  it.each(['gain', 'lose'] as const)(
    'checks target direction and the deadline for a %s goal',
    async (goal) => {
      const user = await start(goal)
      await fillDetails(user)
      await user.click(screen.getByRole('button', { name: /continue/i }))
      await user.click(screen.getByRole('button', { name: /save profile/i }))
      expect(
        screen.getByText('Enter a weight from 20 to 500 kg.'),
      ).toBeInTheDocument()
      expect(
        screen.getByText('Choose a date after today (UTC).'),
      ).toBeInTheDocument()
      await user.type(screen.getByLabelText('Target weight (kg)'), '75')
      fireEvent.change(screen.getByLabelText('Target date'), {
        target: { value: futureDate(0) },
      })
      await user.click(screen.getByRole('button', { name: /save profile/i }))
      expect(
        screen.getByText(
          `Choose a target ${goal === 'gain' ? 'above' : 'below'} your current weight.`,
        ),
      ).toBeInTheDocument()
      expect(profileCalls()).toHaveLength(0)
    },
  )

  it('restores a saved profile, pre-fills editing, and discards cancelled changes', async () => {
    saved = stored
    render(<App />)
    const user = userEvent.setup()
    await user.click(
      await editProfileButton(),
    )
    expect(
      screen.getByRole('radio', { name: /^Maintain weight/ }),
    ).toBeChecked()
    await user.click(screen.getByRole('button', { name: /continue/i }))
    expect(screen.getByLabelText('Age (years)')).toHaveValue(30)
    await user.clear(screen.getByLabelText('Age (years)'))
    await user.type(screen.getByLabelText('Age (years)'), '31')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('30 years')).toBeInTheDocument()
    expect(profileCalls()).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Edit profile' }))
    await user.click(screen.getByRole('button', { name: /continue/i }))
    await user.clear(screen.getByLabelText('Age (years)'))
    await user.type(screen.getByLabelText('Age (years)'), '31')
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(await screen.findByText('31 years')).toBeInTheDocument()
  })

  it('reads expired targets and requires a new date when editing', async () => {
    saved = {
      ...stored,
      goal: 'lose',
      target_weight_kg: 70,
      target_date: '2020-01-01',
    }
    render(<App />)
    const user = userEvent.setup()
    await user.click(
      await editProfileButton(),
    )
    await user.click(screen.getByRole('button', { name: /continue/i }))
    await user.click(screen.getByRole('button', { name: /continue/i }))
    expect(screen.getByLabelText('Target weight (kg)')).toHaveValue('70')
    expect(screen.getByLabelText('Target date')).toHaveValue('2020-01-01')
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(
      screen.getByText('Choose a date after today (UTC).'),
    ).toBeInTheDocument()
  })

  it('disables fields and navigation during a save and preserves the draft after a failed save', async () => {
    const user = await start()
    await fillDetails(user)
    let finish!: (response: Response) => void
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(screen.getByLabelText('Age (years)')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /saving/i })).toBeDisabled()
    await act(async () => {
      finish(json({}, 422))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Check your profile details',
    )
    expect(screen.getByLabelText('Age (years)')).toHaveValue(30)
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    await openProfile()
  })

  it.each([403, 429, 500])(
    'shows a recoverable save error for HTTP %s',
    async (status) => {
      saved = stored
      render(<App />)
      const user = userEvent.setup()
      await user.click(
        await editProfileButton(),
      )
      await user.click(screen.getByRole('button', { name: /continue/i }))
      fetchMock.mockResolvedValueOnce(json({}, status))
      await user.click(screen.getByRole('button', { name: /save profile/i }))
      expect(await screen.findByRole('alert')).toBeInTheDocument()
      expect(screen.getByLabelText('Weekly activity')).toHaveValue(
        input.activity_description,
      )
      expect(
        screen.getByRole('button', { name: /save profile/i }),
      ).toBeEnabled()
    },
  )

  it.each(['load', 'save'] as const)(
    'returns to login if the session expires during %s',
    async (phase) => {
      if (phase === 'load') {
        fetchMock
          .mockResolvedValueOnce(json(person))
          .mockResolvedValueOnce(json({}, 401))
        render(<App />)
      } else {
        const user = await start()
        await fillDetails(user)
        fetchMock.mockResolvedValueOnce(json({}, 401))
        await user.click(screen.getByRole('button', { name: /save profile/i }))
      }
      expect(
        await screen.findByRole('heading', { name: 'Welcome back.' }),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: 'Tell us about you.' }),
      ).not.toBeInTheDocument()
    },
  )

  it('shows loading and retry states without treating a failed profile request as a new account', async () => {
    let finish!: (response: Response) => void
    fetchMock
      .mockResolvedValueOnce(json(person))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        }),
      )
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json({}, 500))
    render(<App />)
    expect(await screen.findByText('Loading your profile…')).toHaveAttribute(
      'role',
      'status',
    )
    await act(async () => {
      finish(json({}, 500))
    })
    expect(
      await screen.findByRole('alert', {}, { timeout: 3000 }),
    ).toHaveTextContent('Could not save or load')
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Retry profile' }))
    await screen.findByRole('heading', { name: 'What’s your goal?' })
  })

  it.each([
    null,
    {},
    { ...stored, age: 'wrong' },
    { ...stored, target_date: 42 },
  ])('handles an invalid profile response: %j', async (value) => {
    fetchMock
      .mockResolvedValueOnce(json(person))
      .mockResolvedValueOnce(json(value))
    render(<App />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'We could not read your profile',
    )
    expect(screen.getByRole('button', { name: 'Retry profile' })).toBeEnabled()
  })

  it('recovers from a network failure during saving', async () => {
    const user = await start()
    await fillDetails(user)
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not connect',
    )
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    await openProfile()
  })

  it.each([false, true])(
    'aborts profile loading on logout and ignores late replies (rejected: %s)',
    async (rejected) => {
      let finish!: (response: Response) => void
      let fail!: (error: Error) => void
      fetchMock.mockResolvedValueOnce(json(person)).mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = resolve
          fail = reject
        }),
      )
      render(<App />)
      await screen.findByText('Loading your profile…')
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/profile',
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        )
      })
      const signal = fetchMock.mock.calls.find(
        ([url]) => url === '/api/profile',
      )?.[1]?.signal
      expect(signal?.aborted).toBe(false)
      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: 'Log out' }))
      await screen.findByRole('heading', { name: 'Welcome back.' })
      expect(signal?.aborted).toBe(true)
      await act(async () => {
        if (rejected) fail(new Error('aborted'))
        else finish(json(stored))
      })
      expect(
        screen.queryByRole('button', { name: 'Edit profile' }),
      ).not.toBeInTheDocument()
    },
  )

  it.each([false, true])(
    'aborts a save when leaving and ignores its late result (rejected: %s)',
    async (rejected) => {
      const user = await start()
      await fillDetails(user)
      let finish!: (response: Response) => void
      let fail!: (error: Error) => void
      fetchMock.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          finish = resolve
          fail = reject
        }),
      )
      await user.click(screen.getByRole('button', { name: /save profile/i }))
      const signal = profileCalls()[0]?.[1]?.signal
      await user.click(screen.getByRole('button', { name: 'Log out' }))
      await screen.findByRole('heading', { name: 'Welcome back.' })
      expect(signal?.aborted).toBe(true)
      await act(async () => {
        if (rejected) fail(new Error('aborted'))
        else finish(json(stored))
      })
      expect(
        screen.queryByRole('heading', { name: 'Your profile is ready.' }),
      ).not.toBeInTheDocument()
    },
  )

  it('does not expose a previous account’s profile after logging out and signing in again', async () => {
    saved = stored
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Log out' }))
    await screen.findByRole('heading', { name: 'Welcome back.' })
    saved = null
    await user.type(screen.getByLabelText('Username'), 'Bob')
    await user.type(screen.getByLabelText('Password'), 'another sample phrase')
    fetchMock.mockResolvedValueOnce(json({ id: 2, username: 'Bob' }))
    await user.click(
      screen.getByRole('button', { name: 'Log in to your account' }),
    )
    await screen.findByRole('heading', { name: 'Welcome, Bob.' })
    await screen.findByRole('heading', { name: 'What’s your goal?' })
    expect(screen.queryByText('30 years')).not.toBeInTheDocument()
    expect(
      screen.getByRole('radio', { name: /^Maintain weight/ }),
    ).not.toBeChecked()
  })
})

describe('Workspace pages', () => {
  it('starts returning users on the diary with profile and plan details on separate pages', async () => {
    saved = stored
    render(<App />)
    const user = userEvent.setup()
    await screen.findByRole('heading', { name: 'Food diary.' })
    expect(screen.getByRole('link', { name: 'Diary' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('heading', { name: 'Your profile is ready.' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create my plan' })).not.toBeInTheDocument()
    await openProfile()
    expect(screen.queryByRole('heading', { name: 'Food diary.' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Plan' }))
    expect(await screen.findByRole('button', { name: 'Create my plan' })).toBeEnabled()
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
  })

  it('requires first-time setup even with a diary deep link, then opens the plan page', async () => {
    window.history.replaceState(null, '', '/#diary')
    const user = await start()
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument()
    await fillDetails(user)
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    expect(await screen.findByRole('button', { name: 'Create my plan' })).toBeEnabled()
    expect(screen.getByRole('link', { name: 'Plan' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('heading', { name: 'Food diary.' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
  })

  it.each(['plan', 'profile', 'unknown', 'https://untrusted.test'])('restores a safe deep link: %s', async (hash) => {
    window.history.replaceState(null, '', '/#' + hash)
    saved = stored
    render(<App />)
    const expected = hash === 'plan' ? 'Plan' : hash === 'profile' ? 'Profile' : 'Diary'
    expect(await screen.findByRole('link', { name: expected })).toHaveAttribute('aria-current', 'page')
    expect(fetchMock.mock.calls.every(([url]) => String(url).startsWith('/api/'))).toBe(true)
  })

  it('retains food and profile drafts and the diary date while switching pages and using history', async () => {
    saved = stored
    render(<App />)
    const user = userEvent.setup()
    fireEvent.change(await screen.findByLabelText('Diary date'), { target: { value: '2020-02-29' } })
    await user.type(screen.getByLabelText('Food description'), 'two eggs with butter')
    await user.click(await editProfileButton())
    await user.click(screen.getByRole('button', { name: /continue/i }))
    await user.clear(screen.getByLabelText('Weekly activity'))
    await user.type(screen.getByLabelText('Weekly activity'), 'A new weekly routine')
    await user.click(screen.getByRole('link', { name: 'Diary' }))
    expect(screen.getByLabelText('Food description')).toHaveValue('two eggs with butter')
    expect(screen.getByLabelText('Diary date')).toHaveValue('2020-02-29')
    await act(async () => {
      window.history.replaceState(null, '', '/#profile')
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(screen.getByLabelText('Weekly activity')).toHaveValue('A new weekly routine')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(profileCalls()).toHaveLength(0)
    expect(await screen.findByRole('heading', { name: 'Your profile is ready.' })).toHaveFocus()
  })

  it('disables tab clicks while saving and preserves a browser-history navigation when the save finishes', async () => {
    saved = stored
    render(<App />)
    const user = userEvent.setup()
    await user.click(await editProfileButton())
    await user.click(screen.getByRole('button', { name: /continue/i }))
    let finish!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await user.click(screen.getByRole('button', { name: /save profile/i }))
    const diary = screen.getByRole('link', { name: 'Diary' })
    expect(diary).toHaveAttribute('aria-disabled', 'true')
    await user.click(diary)
    expect(screen.getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page')
    await act(async () => {
      window.history.replaceState(null, '', '/#diary')
      window.dispatchEvent(new HashChangeEvent('hashchange'))
      finish(json({ ...stored, age: 31 }))
    })
    await waitFor(() => expect(diary).not.toHaveAttribute('aria-disabled'))
    expect(diary).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { name: 'Food diary.' })).toBeVisible()
  })

  it('opens plan creation from diary progress without losing the food draft', async () => {
    saved = stored
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((url, options) => {
      if (String(url).startsWith('/api/diary?')) return Promise.resolve(json(diaryDay('2020-02-29', [], false)))
      return original(url, options)
    })
    render(<App />)
    const user = userEvent.setup()
    fireEvent.change(await screen.findByLabelText('Diary date'), { target: { value: '2020-02-29' } })
    await user.type(screen.getByLabelText('Food description'), 'apple')
    await user.click(await screen.findByRole('button', { name: 'Create a plan' }))
    expect(await screen.findByRole('button', { name: 'Create my plan' })).toBeEnabled()
    await user.click(screen.getByRole('link', { name: 'Diary' }))
    expect(screen.getByLabelText('Food description')).toHaveValue('apple')
  })
})


it('keeps a late food estimate on its diary page without moving focus from the profile', async () => {
  saved = stored
  let finish!: (response: Response) => void
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url, options) => {
    if (url === '/api/food/estimate') return new Promise((resolve) => { finish = resolve })
    return original(url, options)
  })
  render(<App />)
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText('Food description'), 'apple')
  await user.click(screen.getByRole('button', { name: 'Estimate nutrition' }))
  await waitFor(() => expect(finish).toBeDefined())
  const profileHeading = await openProfile()
  expect(profileHeading).toHaveFocus()
  await act(async () => { finish(json(apple)) })
  expect(profileHeading).toHaveFocus()
  expect(screen.queryByRole('heading', { name: 'Medium apple' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('link', { name: 'Diary' }))
  expect(await screen.findByRole('heading', { name: 'Medium apple' })).toHaveFocus()
})

it('prefills a suggested date for direct editing, permits an earlier draft, and preserves body details', async () => {
  saved = { ...stored, goal: 'gain', target_weight_kg: 77, target_date: futureDate(7) }
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url, options) => {
    if (url === '/api/plan' && options?.method === 'POST') return Promise.resolve(json({ detail: {
      message: 'This goal needs more time.', suggested_target_date: futureDate(60), field: 'target_date',
    } }, 422))
    return original(url, options)
  })
  render(<App />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('link', { name: 'Plan' }))
  await user.click(await screen.findByRole('button', { name: 'Create my plan' }))
  await user.click(await screen.findByRole('button', { name: 'Use suggested date' }))
  expect(screen.getByLabelText('Target date')).toHaveValue(futureDate(60))
  expect(profileCalls()).toHaveLength(0)
  fireEvent.change(screen.getByLabelText('Target date'), { target: { value: futureDate(28) } })
  await user.click(screen.getByRole('button', { name: 'Save profile' }))
  await screen.findByRole('button', { name: 'Create my plan' })
  expect(saved).toMatchObject({ ...input, goal: 'gain', target_weight_kg: 77, target_date: futureDate(28) })
})

it('opens the full goal step when adjusting a maintain profile', async () => {
  saved = stored
  const original = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url, options) => {
    if (url === '/api/plan' && options?.method === 'POST') return Promise.resolve(json({ detail: { message: 'Review this goal.' } }, 422))
    return original(url, options)
  })
  render(<App />)
  const user = userEvent.setup()
  await user.click(await screen.findByRole('link', { name: 'Plan' }))
  await user.click(await screen.findByRole('button', { name: 'Create my plan' }))
  await user.click(await screen.findByRole('button', { name: 'Adjust goal' }))
  expect(screen.getByRole('radio', { name: /^Maintain weight/ })).toBeChecked()
  expect(screen.getByText('Step 1 of 2')).toBeInTheDocument()
})
