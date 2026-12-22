'use server'

import { cookies, headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { db } from '@/lib/db'
import { users } from '@/lib/db/schema'
import { eq } from 'drizzle-orm'
import { getCurrentUser } from '@/lib/auth/get-current-user'

type ActionResult = { error?: string }

const AUTH_BASE = process.env.NEON_AUTH_BASE_URL!

/** Derive the app origin from the incoming request so Better Auth accepts the request. */
async function getOrigin(): Promise<string> {
  const reqHeaders = await headers()
  const origin = reqHeaders.get('origin')
  if (origin) return origin
  const host = reqHeaders.get('x-forwarded-host') ?? reqHeaders.get('host') ?? 'localhost:3000'
  const proto = reqHeaders.get('x-forwarded-proto') ?? 'http'
  return `${proto}://${host}`
}

/** Forward the current session cookies + origin to the Neon Auth admin API. */
async function authAdminFetch(path: string, body: object): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const [store, origin] = await Promise.all([cookies(), getOrigin()])
  const cookieHeader = store.toString()

  const res = await fetch(`${AUTH_BASE}/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      cookie: cookieHeader,
      origin,
    },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const payload = await res.json().catch(() => ({}))
    const msg = (payload as { message?: string }).message ?? `Auth error ${res.status}`
    return { ok: false, error: msg }
  }

  const data = await res.json().catch(() => ({}))
  return { ok: true, data }
}

/**
 * Find the Neon Auth user for an email via GET /admin/list-users.
 * Better Auth's list-users only supports contains/starts_with/ends_with — no
 * exact match — so search by starts_with (full email) and verify exactly here.
 */
async function findAuthUser(email: string): Promise<{ user: { id: string; email: string } | null } | { error: string }> {
  const [store, origin] = await Promise.all([cookies(), getOrigin()])

  const listRes = await fetch(
    `${AUTH_BASE}/admin/list-users?searchField=email&searchValue=${encodeURIComponent(email)}&searchOperator=starts_with`,
    { headers: { cookie: store.toString(), origin } },
  )

  if (!listRes.ok) {
    const payload = await listRes.json().catch(() => ({}))
    return { error: (payload as { message?: string }).message ?? `Could not find auth account (${listRes.status})` }
  }

  const listData = await listRes.json() as { users?: Array<{ id: string; email: string }> }
  return { user: (listData.users ?? []).find((u) => u.email === email) ?? null }
}

// ─── List team members ────────────────────────────────────────────────────────

export async function listTeamMembers() {
  const currentUser = await getCurrentUser()
  if (!currentUser || currentUser.role !== 'owner') return []
  return db.select().from(users).orderBy(users.createdAt)
}

// ─── Create account ───────────────────────────────────────────────────────────

export async function createTeamAccount(data: {
  email: string
  password: string
  name: string
  role: 'owner' | 'manager' | 'employee'
  tier?: 'top' | 'mid' | 'low' | null
}): Promise<ActionResult> {
  const currentUser = await getCurrentUser()
  if (!currentUser || currentUser.role !== 'owner') return { error: 'Not authorized' }

  const email = data.email.trim().toLowerCase()
  if (!email || !data.password || !data.name.trim()) return { error: 'Name, email, and password are required' }
  if (data.password.length < 8) return { error: 'Password must be at least 8 characters' }

  // 1. Create the auth account via Better Auth admin API
  const authResult = await authAdminFetch('admin/create-user', {
    email,
    password: data.password,
    name: data.name.trim(),
    role: 'user',
  })

  if (!authResult.ok) {
    return { error: authResult.error ?? 'Failed to create auth account' }
  }

  // 2. Create local users table record
  try {
    await db.insert(users).values({
      email,
      displayName: data.name.trim(),
      role: data.role,
      tier: data.tier ?? null,
      active: true,
    })
  } catch (err) {
    // If our users table insert fails, the auth account was created — note this
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('unique') || msg.includes('duplicate')) {
      return { error: 'An account with that email already exists in Yourboats' }
    }
    return { error: `Created auth account but failed to save profile: ${msg}` }
  }

  revalidatePath('/settings')
  return {}
}

// ─── Set password ─────────────────────────────────────────────────────────────

export async function setTeamMemberPassword(
  userId: string,
  newPassword: string,
): Promise<ActionResult> {
  const currentUser = await getCurrentUser()
  if (!currentUser || currentUser.role !== 'owner') return { error: 'Not authorized' }
  if (newPassword.length < 8) return { error: 'Password must be at least 8 characters' }

  // Prevent changing your own password here (use change-password form instead)
  if (userId === currentUser.id) return { error: 'Use the Change Password section to update your own password' }

  // Look up the user's email
  const [targetUser] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)

  if (!targetUser) return { error: 'User not found' }

  const found = await findAuthUser(targetUser.email)
  if ('error' in found) return { error: found.error }
  if (!found.user) return { error: 'No auth account found for that email' }
  const authUser = found.user

  // Set the password
  const pwResult = await authAdminFetch('admin/set-user-password', {
    userId: authUser.id,
    newPassword,
  })

  if (!pwResult.ok) return { error: pwResult.error ?? 'Failed to set password' }

  return {}
}

// ─── Update team member profile ───────────────────────────────────────────────

export async function updateTeamMember(
  userId: string,
  updates: {
    role?: 'owner' | 'manager' | 'employee'
    tier?: 'top' | 'mid' | 'low' | null
    active?: boolean
    displayName?: string
  },
): Promise<ActionResult> {
  const currentUser = await getCurrentUser()
  if (!currentUser || currentUser.role !== 'owner') return { error: 'Not authorized' }
  if (userId === currentUser.id) return { error: 'Cannot modify your own account here' }

  await db.update(users).set(updates).where(eq(users.id, userId))
  revalidatePath('/settings')
  return {}
}

// ─── Change login email ───────────────────────────────────────────────────────

/**
 * Changes the email a team member signs in with. The Neon Auth user and the
 * local `users` row are linked only by email, so both must move together —
 * otherwise the member would sign in and resolve to no profile at all.
 */
export async function updateTeamMemberEmail(userId: string, newEmail: string): Promise<ActionResult> {
  const currentUser = await getCurrentUser()
  if (!currentUser || currentUser.role !== 'owner') return { error: 'Not authorized' }
  if (userId === currentUser.id) return { error: 'Cannot change your own login email here' }

  const email = newEmail.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Enter a valid email address' }

  const [targetUser] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)

  if (!targetUser) return { error: 'User not found' }
  if (targetUser.email === email) return {}

  const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  if (taken) return { error: 'Another team member already uses that email' }

  const current = await findAuthUser(targetUser.email)
  if ('error' in current) return { error: current.error }
  if (!current.user) return { error: 'No auth account found for that email' }

  const clash = await findAuthUser(email)
  if ('error' in clash) return { error: clash.error }
  if (clash.user) return { error: 'A sign-in account already exists for that email' }

  const authUserId = current.user.id
  const authResult = await authAdminFetch('admin/update-user', { userId: authUserId, data: { email } })
  if (!authResult.ok) return { error: authResult.error ?? 'Failed to update the sign-in email' }

  try {
    await db.update(users).set({ email }).where(eq(users.id, userId))
  } catch {
    // Put the sign-in email back so the two records still match.
    const undo = await authAdminFetch('admin/update-user', { userId: authUserId, data: { email: targetUser.email } })
    return {
      error: undo.ok
        ? 'Could not save the new email. Nothing was changed.'
        : `Sign-in email changed to ${email} but the profile did not update. Change it back or try again.`,
    }
  }

  // Existing sessions still carry the old email and would resolve to no
  // profile, so end them. Best effort: the member just signs in again.
  await authAdminFetch('admin/revoke-user-sessions', { userId: authUserId })

  revalidatePath('/settings')
  revalidatePath('/team')
  return {}
}

// ─── Email a password reset link ──────────────────────────────────────────────

export async function sendTeamMemberResetLink(userId: string): Promise<ActionResult & { sentTo?: string }> {
  const currentUser = await getCurrentUser()
  if (!currentUser || currentUser.role !== 'owner') return { error: 'Not authorized' }

  const [targetUser] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)

  if (!targetUser) return { error: 'User not found' }

  const origin = await getOrigin()
  const result = await authAdminFetch('request-password-reset', {
    email: targetUser.email,
    redirectTo: `${origin}/reset-password`,
  })
  if (!result.ok) return { error: result.error ?? 'Failed to send the reset link' }

  return { sentTo: targetUser.email }
}
