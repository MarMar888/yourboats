import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getCurrentUserMock, selectResults, updateMock, fetchMock } = vi.hoisted(() => {
  process.env.NEON_AUTH_BASE_URL = 'https://auth.test'
  return {
    getCurrentUserMock: vi.fn(),
    selectResults: [] as unknown[][],
    updateMock: vi.fn(),
    fetchMock: vi.fn(),
  }
})

vi.mock('@/lib/auth/get-current-user', () => ({ getCurrentUser: getCurrentUserMock }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ toString: () => 'session=owner' }),
  headers: async () => new Headers({ origin: 'https://yourboats.example.com' }),
}))
vi.mock('@/lib/db', () => ({
  db: {
    // Each select() resolves to the next queued result, in call order.
    select: () => ({ from: () => ({ where: () => ({ limit: async () => selectResults.shift() ?? [] }) }) }),
    update: () => ({ set: (values: unknown) => ({ where: async () => updateMock(values) }) }),
  },
}))

import { sendTeamMemberResetLink, updateTeamMemberEmail } from '@/app/(app)/settings/team-actions'

const OWNER = { id: 'owner-1', role: 'owner', email: 'owner@example.com', displayName: 'Owner' }

type AuthUser = { id: string; email: string }

/** Fake Neon Auth admin API: records calls and answers list-users from `authUsers`. */
function fakeAuth(authUsers: AuthUser[], failPath?: string) {
  const calls: { path: string; body?: Record<string, unknown> }[] = []
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = new URL(url)
    const path = u.pathname.replace(/^\//, '')
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ path, body })
    if (path === failPath) return new Response(JSON.stringify({ message: 'nope' }), { status: 403 })
    if (path === 'admin/list-users') {
      const q = u.searchParams.get('searchValue')!
      return Response.json({ users: authUsers.filter((x) => x.email.startsWith(q)) })
    }
    return Response.json({ ok: true })
  })
  return calls
}

beforeEach(() => {
  vi.clearAllMocks()
  selectResults.length = 0
  getCurrentUserMock.mockResolvedValue(OWNER)
  updateMock.mockResolvedValue(undefined)
  vi.stubGlobal('fetch', fetchMock)
})

describe('updateTeamMemberEmail', () => {
  it('moves the sign-in account and the profile to the new email, then ends old sessions', async () => {
    selectResults.push([{ email: 'miles@example.com' }], [])
    const calls = fakeAuth([{ id: 'auth-miles', email: 'miles@example.com' }])

    expect(await updateTeamMemberEmail('user-miles', '  Miles.Real@Gmail.com ')).toEqual({})

    const writes = calls.filter((c) => c.path !== 'admin/list-users')
    expect(writes).toEqual([
      { path: 'admin/update-user', body: { userId: 'auth-miles', data: { email: 'miles.real@gmail.com' } } },
      { path: 'admin/revoke-user-sessions', body: { userId: 'auth-miles' } },
    ])
    expect(updateMock).toHaveBeenCalledWith({ email: 'miles.real@gmail.com' })
  })

  it('does not match a longer address that merely starts with the same text', async () => {
    selectResults.push([{ email: 'nate@example.com' }], [])
    fakeAuth([{ id: 'auth-other', email: 'nate@example.com.au' }])

    expect(await updateTeamMemberEmail('user-nate', 'nate.b@example.com')).toEqual({
      error: 'No auth account found for that email',
    })
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('refuses an email another team member already uses', async () => {
    selectResults.push([{ email: 'miles@example.com' }], [{ id: 'user-nate' }])
    const calls = fakeAuth([{ id: 'auth-miles', email: 'miles@example.com' }])

    const result = await updateTeamMemberEmail('user-miles', 'nate@example.com')
    expect(result.error).toMatch(/already uses that email/)
    expect(calls).toEqual([])
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('refuses an email that already has a sign-in account', async () => {
    selectResults.push([{ email: 'miles@example.com' }], [])
    const calls = fakeAuth([
      { id: 'auth-miles', email: 'miles@example.com' },
      { id: 'auth-stray', email: 'taken@example.com' },
    ])

    const result = await updateTeamMemberEmail('user-miles', 'taken@example.com')
    expect(result.error).toMatch(/sign-in account already exists/)
    expect(calls.some((c) => c.path === 'admin/update-user')).toBe(false)
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('leaves the profile alone when the sign-in update is rejected', async () => {
    selectResults.push([{ email: 'miles@example.com' }], [])
    fakeAuth([{ id: 'auth-miles', email: 'miles@example.com' }], 'admin/update-user')

    expect(await updateTeamMemberEmail('user-miles', 'new@example.com')).toEqual({ error: 'nope' })
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('puts the sign-in email back if the profile update fails', async () => {
    selectResults.push([{ email: 'miles@example.com' }], [])
    const calls = fakeAuth([{ id: 'auth-miles', email: 'miles@example.com' }])
    updateMock.mockRejectedValue(new Error('db down'))

    const result = await updateTeamMemberEmail('user-miles', 'new@example.com')

    expect(result.error).toMatch(/Nothing was changed/)
    expect(calls.filter((c) => c.path === 'admin/update-user').map((c) => c.body)).toEqual([
      { userId: 'auth-miles', data: { email: 'new@example.com' } },
      { userId: 'auth-miles', data: { email: 'miles@example.com' } },
    ])
    expect(calls.some((c) => c.path === 'admin/revoke-user-sessions')).toBe(false)
  })

  it('is a no-op when the email is unchanged', async () => {
    selectResults.push([{ email: 'miles@example.com' }])
    const calls = fakeAuth([])

    expect(await updateTeamMemberEmail('user-miles', 'MILES@example.com')).toEqual({})
    expect(calls).toEqual([])
    expect(updateMock).not.toHaveBeenCalled()
  })

  it.each([
    ['a manager', { ...OWNER, role: 'manager' }, 'user-miles', 'new@example.com', /Not authorized/],
    ['signed out', null, 'user-miles', 'new@example.com', /Not authorized/],
    ['the owner’s own account', OWNER, 'owner-1', 'new@example.com', /your own login email/],
    ['a malformed address', OWNER, 'user-miles', 'not-an-email', /valid email/],
  ])('rejects %s without touching anything', async (_label, user, userId, email, expected) => {
    getCurrentUserMock.mockResolvedValue(user)
    const calls = fakeAuth([])

    const result = await updateTeamMemberEmail(userId, email)
    expect(result.error).toMatch(expected)
    expect(calls).toEqual([])
    expect(updateMock).not.toHaveBeenCalled()
  })
})

describe('sendTeamMemberResetLink', () => {
  it('requests a link for the member’s current email, landing on /reset-password', async () => {
    selectResults.push([{ email: 'miles.real@gmail.com' }])
    const calls = fakeAuth([])

    expect(await sendTeamMemberResetLink('user-miles')).toEqual({ sentTo: 'miles.real@gmail.com' })
    expect(calls).toEqual([
      {
        path: 'request-password-reset',
        body: { email: 'miles.real@gmail.com', redirectTo: 'https://yourboats.example.com/reset-password' },
      },
    ])
  })

  it('is owner-only', async () => {
    getCurrentUserMock.mockResolvedValue({ ...OWNER, role: 'employee' })
    const calls = fakeAuth([])

    expect(await sendTeamMemberResetLink('user-miles')).toEqual({ error: 'Not authorized' })
    expect(calls).toEqual([])
  })
})
