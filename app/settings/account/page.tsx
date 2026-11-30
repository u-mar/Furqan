'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { BadgeCheck, ChevronLeft, ChevronRight, KeyRound } from 'lucide-react'
import { getSignedInUser, type AppUser } from '@/lib/auth'
import { isRtl, useLanguage, useT } from '@/lib/i18n'

/**
 * Settings → Account: changing the password, and (soon) applying to be a verified reciter.
 * Only for someone signed in; anyone else is sent back to Settings.
 */
export default function AccountSettingsPage() {
  const t = useT()
  const language = useLanguage()
  const router = useRouter()
  const [user, setUser] = useState<AppUser | null | undefined>(undefined)

  useEffect(() => {
    const signedIn = getSignedInUser()
    if (!signedIn) router.replace('/settings')
    setUser(signedIn)
  }, [router])

  // Only an account made with an email has a password; Google and the older PIN accounts sign in another way.
  const hasPassword = user?.via === 'email'
  const passwordValue = !user || hasPassword ? null : user.via === 'google' ? t('Google') : t('PIN')

  return (
    <main dir={isRtl(language) ? 'rtl' : 'ltr'} className="cool-page min-h-[100dvh] bg-[var(--app-bg)] text-[var(--app-text)]">
      <div className="mx-auto w-full max-w-lg px-4 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
        <header className="grid grid-cols-[1fr_auto_1fr] items-center">
          <Link href="/settings" className="home-round ed-focus justify-self-start" aria-label={t('Back')}>
            <ChevronLeft className="h-5 w-5 rtl:rotate-180" strokeWidth={1.9} />
          </Link>
          <h1 className="text-[1.125rem] font-semibold text-[var(--home-heading)]">{t('Account')}</h1>
        </header>

        {user ? (
          <>
            <div className="set-card mt-[22px]">
              {hasPassword ? (
                <Link href="/settings/account/password" className="set-row">
                  <span className="set-row__icon set-row__icon--neutral" aria-hidden>
                    <KeyRound strokeWidth={1.8} />
                  </span>
                  <span className="set-row__label">{t('Password')}</span>
                  <ChevronRight className="h-[19px] w-[19px] shrink-0 text-[#5a5a5e] rtl:rotate-180" strokeWidth={2} aria-hidden />
                </Link>
              ) : (
                <div className="set-row opacity-45" aria-disabled="true">
                  <span className="set-row__icon set-row__icon--neutral" aria-hidden>
                    <KeyRound strokeWidth={1.8} />
                  </span>
                  <span className="set-row__label">{t('Password')}</span>
                  {passwordValue ? <span className="set-row__value">{passwordValue}</span> : null}
                </div>
              )}
              <div className="set-row__divider" aria-hidden />
              {/* Applying to be verified: not open yet. */}
              <div className="set-row opacity-45" aria-disabled="true">
                <span className="set-row__icon set-row__icon--neutral" aria-hidden>
                  <BadgeCheck strokeWidth={1.8} />
                </span>
                <span className="set-row__label">{t('Verification')}</span>
                <span className="set-row__value">{t('Coming soon')}</span>
              </div>
            </div>
            {user.via === 'google' ? (
              <p className="mx-1 mt-2.5 text-[0.75rem] text-[var(--home-muted)]">{t('You sign in with Google, so there is no password to change.')}</p>
            ) : null}
          </>
        ) : null}
      </div>
    </main>
  )
}
