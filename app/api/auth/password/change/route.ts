import { NextResponse, after } from 'next/server'
import { prisma } from '@/lib/prisma'
import { hashPassword, verifyPassword } from '@/lib/pin-hash'
import { canSendEmail, sendEmail } from '@/lib/email'
import { passwordChangedEmail } from '@/lib/password-changed-email'

export const runtime = 'nodejs'

/** Wrong current passwords in a row before changing is paused, and for how long. */
const MAX_TRIES = 5
const LOCK_MINUTES = 15

/**
 * POST /api/auth/password/change { username, userId, current, password }
 *
 * Changes the password of an account made with an email, from Settings → Account. The current
 * password is asked for, so a phone left signed in is not enough to take the account.
 */
export async function POST(req: Request) {
  let body: { username?: unknown; userId?: unknown; current?: unknown; password?: unknown }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }
  const username = String(body.username ?? '').trim().toLowerCase()
  const userId = String(body.userId ?? '').trim()
  const current = typeof body.current === 'string' ? body.current : ''
  const password = typeof body.password === 'string' ? body.password : ''

  if (!username || !userId) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 })
  if (password.length < 8 || password.length > 128) {
    return NextResponse.json({ error: 'Use at least 8 characters for your password.' }, { status: 400 })
  }

  try {
    const user = await prisma.user.findUnique({
      where: { username },
      select: { id: true, name: true, email: true, passwordHash: true, failedPins: true, lockedUntil: true },
    })
    if (!user || user.id !== userId) return NextResponse.json({ error: 'That is not your account.' }, { status: 403 })
    if (!user.passwordHash) {
      return NextResponse.json({ error: 'This account does not sign in with a password.' }, { status: 400 })
    }
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      return NextResponse.json({ error: 'Too many tries. Wait a few minutes and try again.' }, { status: 429 })
    }
    if (!(await verifyPassword(current, user.passwordHash))) {
      const tries = (user.failedPins ?? 0) + 1
      await prisma.user.update({
        where: { id: user.id },
        data: tries >= MAX_TRIES ? { failedPins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) } : { failedPins: tries },
      })
      return NextResponse.json({ error: 'Your current password is not right.' }, { status: 401 })
    }
    if (await verifyPassword(password, user.passwordHash)) {
      return NextResponse.json({ error: 'That is already your password. Choose a new one.' }, { status: 400 })
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(password),
        failedPins: 0,
        lockedUntil: null,
        // A reset link asked for before this no longer works.
        resetTokenHash: null,
        resetTokenExpires: null,
      },
    })
    const emailed = Boolean(user.email && canSendEmail())
    // Told by email, so someone whose password was changed without them hears of it at once.
    if (emailed && user.email) {
      const to = user.email
      const origin = process.env.APP_URL?.trim().replace(/\/$/, '') || new URL(req.url).origin
      const when = new Date().toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }) + ' (UTC)'
      after(() =>
        sendEmail({ to, ...passwordChangedEmail({ name: user.name, when, origin }) }).catch((err) =>
          console.error('[auth] password-changed email failed:', err)
        )
      )
    }
    return NextResponse.json({ ok: true, emailed })
  } catch (error) {
    console.error('[auth] password change failed:', error)
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}
