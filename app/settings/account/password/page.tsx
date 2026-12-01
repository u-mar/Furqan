'use client'

import Link from 'next/link'
import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronLeft } from 'lucide-react'
import { getSignedInUser, type AppUser } from '@/lib/auth'
import { toastSuccess } from '@/lib/toast'
import { isRtl, tr, useLanguage, useT } from '@/lib/i18n'

async function changePassword(user: AppUser, current: string, password: string) {
  const res = await fetch('/api/auth/password/change', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, userId: user.id, current, password }),
  })
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; emailed?: boolean; error?: string }
  if (!res.ok || !data.ok) throw new Error(data.error ? tr(data.error) : tr('Something went wrong. Please try again.'))
  return data.emailed === true
}

const field =
  'mt-1.5 h-12 w-full rounded-xl border border-[var(--home-card-border)] bg-[var(--home-card-bg)] px-3.5 text-[0.9375rem] text-[var(--app-text)] focus:outline-none focus:ring-2 focus:ring-[var(--home-sage-deep)]/30'

/** Settings → Account → Password: the current one, then the new one twice. For accounts made with an email. */
export default function ChangePasswordPage() {
  const t = useT()
  const language = useLanguage()
  const router = useRouter()
  const [user, setUser] = useState<AppUser | null>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const signedIn = getSignedInUser()
    if (!signedIn) {
      router.replace('/settings')
      return
    }
    setUser(signedIn)
  }, [router])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!user || saving) return
    if (next.length < 8) return setError(t('Use at least 8 characters for your password.'))
    if (next !== again) return setError(t('The new passwords do not match.'))
    setSaving(true)
    setError('')
    try {
      const emailed = await changePassword(user, current, next)
      toastSuccess(emailed ? t('Your password has been changed. We sent you an email about it.') : t('Your password has been changed.'))
      router.replace('/settings/account')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Something went wrong. Please try again.'))
      setSaving(false)
    }
  }

  return (
    <main dir={isRtl(language) ? 'rtl' : 'ltr'} className="cool-page min-h-[100dvh] bg-[var(--app-bg)] text-[var(--app-text)]">
      <div className="mx-auto w-full max-w-lg px-4 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
        <header className="grid grid-cols-[1fr_auto_1fr] items-center">
          <Link href="/settings/account" className="home-round ed-focus justify-self-start" aria-label={t('Back')}>
            <ChevronLeft className="h-5 w-5 rtl:rotate-180" strokeWidth={1.9} />
          </Link>
          <h1 className="text-[1.125rem] font-semibold text-[var(--home-heading)]">{t('Password')}</h1>
        </header>

        {user?.via === 'google' ? (
          <p className="mx-1 mt-[22px] text-[0.875rem] leading-relaxed text-[var(--home-muted)]">
            {t('You sign in with Google, so there is no password to change.')}
          </p>
        ) : user ? (
          <form onSubmit={(e) => void save(e)} className="mt-[22px]">
            <label className="block text-[0.8125rem] font-semibold text-[var(--home-heading)]">
              {t('Current password')}
              <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={field} />
            </label>
            <label className="mt-4 block text-[0.8125rem] font-semibold text-[var(--home-heading)]">
              {t('New password')}
              <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={field} />
            </label>
            <label className="mt-4 block text-[0.8125rem] font-semibold text-[var(--home-heading)]">
              {t('Confirm new password')}
              <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={field} />
            </label>
            <p className="mx-1 mt-2 text-[0.75rem] text-[var(--home-muted)]">{t('Use at least 8 characters for your password.')}</p>
            {error ? (
              <p className="mt-3 text-[0.8125rem] text-rose-500" role="alert">
                {error}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={saving || !current || !next || !again}
              className="qari-press ed-focus ed-ink mt-5 flex h-12 w-full items-center justify-center rounded-xl text-[0.9375rem] font-semibold disabled:opacity-50"
            >
              {saving ? t('Saving…') : t('Change password')}
            </button>
          </form>
        ) : null}
      </div>
    </main>
  )
}
