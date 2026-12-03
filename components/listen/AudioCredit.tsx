'use client'

import { audioCreditFor, type Reciter } from '@/lib/reciters'
import { cn } from '@/lib/cn'
import { useT } from '@/lib/i18n'

/**
 * "Audio from MP3Quran / QuranicAudio / Way2Quran", linked to the library: credit for the public
 * library the recitation is streamed from (lib/reciters.ts, `audioCreditFor`). Nothing for our own
 * recordings.
 */
export default function AudioCredit({
  reciter,
  className,
}: {
  reciter: Pick<Reciter, 'credit' | 'mp3quranBase' | 'surahUrlTemplate'>
  className?: string
}) {
  const t = useT()
  const credit = audioCreditFor(reciter)
  if (!credit) return null
  return (
    <span className={cn('block truncate text-[0.75rem] text-[var(--home-muted)]', className)}>
      {t('Audio from')}{' '}
      <a
        href={credit.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="font-semibold text-[var(--home-sage-deep)] underline-offset-2 hover:underline"
      >
        {credit.text}
      </a>
    </span>
  )
}
