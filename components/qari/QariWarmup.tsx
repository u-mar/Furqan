'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { warmQariFeed } from '@/lib/qari-warm'

/** How long after opening the app before Qari is made ready, so the screen in front comes first. */
const DELAY_MS = 2500

/**
 * Makes Qari's first recitations ready in the background soon after the app opens (lib/qari-warm.ts),
 * so tapping Qari plays at once. Not when the app opens on Qari itself, which loads them anyway.
 */
export default function QariWarmup() {
  const pathname = usePathname()
  useEffect(() => {
    if (pathname.startsWith('/qari') || pathname.startsWith('/admin')) return
    const timer = window.setTimeout(() => void warmQariFeed(), DELAY_MS)
    return () => window.clearTimeout(timer)
    // Only from where the app opened: once it has run it never runs again.
  }, [])
  return null
}
