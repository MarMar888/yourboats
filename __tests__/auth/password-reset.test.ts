import { beforeEach, describe, expect, it, vi } from 'vitest'

const requestPasswordResetMock = vi.fn()
const resetPasswordMock = vi.fn()
const headersMock = vi.fn()

vi.mock('@/lib/auth/server', () => ({
  auth: {
    requestPasswordReset: (...args: unknown[]) => requestPasswordResetMock(...args),
    resetPassword: (...args: unknown[]) => resetPasswordMock(...args),
  },
}))
vi.mock('next/headers', () => ({ headers: () => headersMock() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('@/lib/log', () => ({ log: vi.fn(), logSystem: vi.fn() }))
vi.mock('@/lib/db', () => ({ db: {} }))
vi.mock('@/lib/auth/sync-user', () => ({ syncUser: vi.fn() }))
vi.mock('@/lib/posthog-server', () => ({ getPostHogClient: vi.fn() }))
vi.mock('@/app/(auth)/login/client-actions', () => ({ requestClientOtp: vi.fn() }))

import { requestPasswordReset } from '@/app/(auth)/login/actions'
import { resetPassword } from '@/app/(auth)/reset-password/actions'
import { log } from '@/lib/log'

function withHeaders(values: Record<string, string>) {
  headersMock.mockResolvedValue(new Headers(values))
}

describe('requestPasswordReset', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    requestPasswordResetMock.mockResolvedValue({ data: { status: true }, error: null })
  })

  it('sends a link that lands on this deployment’s /reset-password page', async () => {
    withHeaders({ origin: 'https://yourboats.example.com', host: 'yourboats.example.com' })

    await requestPasswordReset('  Miles@Example.com ')

    expect(requestPasswordResetMock).toHaveBeenCalledWith({
      email: 'miles@example.com',
      redirectTo: 'https://yourboats.example.com/reset-password',
    })
  })

  it('falls back to the forwarded host when there is no Origin header', async () => {
    withHeaders({ 'x-forwarded-host': 'yourboats.example.com', 'x-forwarded-proto': 'https', host: 'internal:3000' })

    await requestPasswordReset('nate@example.com')

    expect(requestPasswordResetMock).toHaveBeenCalledWith({
      email: 'nate@example.com',
      redirectTo: 'https://yourboats.example.com/reset-password',
    })
  })

  it('returns the same message when the provider rejects the request, and logs it', async () => {
    withHeaders({ origin: 'https://yourboats.example.com' })
    const ok = await requestPasswordReset('nate@example.com')

    requestPasswordResetMock.mockResolvedValue({ data: null, error: { message: 'Invalid redirectURL' } })
    const failed = await requestPasswordReset('nate@example.com')

    expect(failed).toEqual(ok)
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'password_reset_request_failed', error: 'Invalid redirectURL' })
    )
  })

  it('does not call the provider for a blank email', async () => {
    withHeaders({ origin: 'https://yourboats.example.com' })
    await requestPasswordReset('   ')
    expect(requestPasswordResetMock).not.toHaveBeenCalled()
  })
})

describe('resetPassword', () => {
  beforeEach(() => vi.clearAllMocks())

  it('passes the token and new password through', async () => {
    resetPasswordMock.mockResolvedValue({ data: { status: true }, error: null })

    expect(await resetPassword('tok_123', 'correct horse battery')).toEqual({})
    expect(resetPasswordMock).toHaveBeenCalledWith({ newPassword: 'correct horse battery', token: 'tok_123' })
  })

  it('explains an expired or reused link', async () => {
    resetPasswordMock.mockResolvedValue({ data: null, error: { code: 'bad_jwt', message: 'Invalid or expired session token' } })

    const result = await resetPassword('tok_old', 'correct horse battery')
    expect(result.error).toMatch(/invalid or has expired/)
  })

  it('surfaces the provider’s message for other failures, e.g. a too-short password', async () => {
    resetPasswordMock.mockResolvedValue({ data: null, error: { code: 'PASSWORD_TOO_SHORT', message: 'Password too short' } })

    expect(await resetPassword('tok_123', 'abc')).toEqual({ error: 'Password too short' })
  })

  it('rejects a missing token without calling the provider', async () => {
    const result = await resetPassword('', 'correct horse battery')
    expect(result.error).toMatch(/invalid or has expired/)
    expect(resetPasswordMock).not.toHaveBeenCalled()
  })
})
