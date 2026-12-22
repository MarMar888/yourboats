'use server'

import { auth } from '@/lib/auth/server'

const INVALID_LINK = 'This reset link is invalid or has expired. Request a new one from the sign-in page.'

// Completes the flow started by requestPasswordReset in ../login/actions.ts.
// The token comes from the emailed link (Neon Auth appends it to /reset-password).
export async function resetPassword(token: string, newPassword: string): Promise<{ error?: string }> {
  if (!token) return { error: INVALID_LINK }

  const { error } = await auth.resetPassword({ newPassword, token })

  if (error) {
    // The SDK normalizes the provider's INVALID_TOKEN to `bad_jwt`, whose stock
    // message ("Invalid or expired session token") reads like a sign-in problem.
    if (error.code === 'bad_jwt' || error.code === 'INVALID_TOKEN') return { error: INVALID_LINK }
    return { error: error.message ?? 'Could not reset your password.' }
  }

  return {}
}
