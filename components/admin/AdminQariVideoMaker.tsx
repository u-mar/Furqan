'use client'

import { useEffect, useMemo, useState } from 'react'
import { Clapperboard, Loader2 } from 'lucide-react'
import BackgroundGallery from '@/components/share/BackgroundGallery'
import { cn } from '@/lib/cn'
import type { AdminListenReciter } from '@/lib/listen-qaris-server'
import {
  FEATURED_RECITATION_BACKGROUND_IDS,
  VIDEO_BACKGROUNDS,
  VIDEO_BACKGROUND_GROUPS,
  findVideoBackground,
} from '@/lib/qari-backgrounds'
import { measurePeaks } from '@/lib/qari-waveform'
import { markRecitationAyat } from '@/lib/qari-ayah-marks'
import type { Chapter } from '@/types'

const input =
  'w-full min-w-0 rounded-xl border border-[var(--home-card-border)] bg-[var(--app-surface)] px-3 py-2.5 text-sm text-[var(--app-text)] focus:outline-none focus:ring-2 focus:ring-[var(--home-sage-deep)]/30'
const primary = 'rounded-xl bg-[var(--home-sage-deep)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50'
const secondary =
  'rounded-xl border border-[var(--home-card-border)] px-3 py-2 text-xs font-semibold text-[var(--home-heading)] disabled:opacity-50'

/** The rooms a recitation can be played back in (lib/audio-space). */
const ROOMS: [string, string][] = [
  ['clean', 'Clean'],
  ['reciter', 'Studio'],
  ['mosque', 'Mosque'],
  ['none', 'Dry'],
]

const MAX_SECONDS = 600

/**
 * Making a Qari post for a local qari who is too busy to: choose one of their approved surahs and
 * the ayat, a background, a title and the rest, listen to the cut, and post it on their own Qari
 * account. The audio is cut on the server from the surah Listen plays, at the ayah times the check
 * found, so the video also shows each ayah as it is recited.
 */
export default function AdminQariVideoMaker({
  reciter,
  chapters,
  onError,
}: {
  reciter: AdminListenReciter
  chapters: Chapter[]
  onError: (message: string) => void
}) {
  // The latest approved recording of each surah.
  const recordings = useMemo(() => {
    const bySurah = new Map<number, AdminListenReciter['surahs'][number]>()
    for (const s of reciter.surahs) if (s.status === 'approved' && !bySurah.has(s.surah)) bySurah.set(s.surah, s)
    return [...bySurah.values()].sort((a, b) => a.surah - b.surah)
  }, [reciter.surahs])

  const [surah, setSurah] = useState<number | null>(null)
  const [from, setFrom] = useState(1)
  const [to, setTo] = useState(1)
  const [title, setTitle] = useState('')
  const [titleEdited, setTitleEdited] = useState(false)
  const [background, setBackground] = useState('black')
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [space, setSpace] = useState('clean')
  const [hashtags, setHashtags] = useState('quran')
  const [caption, setCaption] = useState('')
  const [preview, setPreview] = useState<{ key: string; url: string; blob: Blob } | null>(null)
  const [busy, setBusy] = useState<'preview' | 'post' | null>(null)
  const [posted, setPosted] = useState<string | null>(null)

  const recording = recordings.find((r) => r.surah === surah) ?? recordings[0] ?? null
  const surahNo = recording?.surah ?? null
  const chapter = chapters.find((c) => c.id === surahNo)
  const name = chapter?.englishName || chapter?.name_simple || (surahNo ? `Surah ${surahNo}` : '')
  const total = chapter?.versesCount ?? 0
  const timeOf = (ayah: number) => recording?.timings?.[`${surahNo}:${ayah}`] ?? null

  const first = timeOf(from)
  const last = timeOf(to)
  const seconds = first && last ? (last[1] - first[0]) / 1000 : 0
  const problem = !recording
    ? null
    : from < 1 || to < from || (total && to > total)
      ? 'Choose a range of ayat in this surah.'
      : !first
        ? `Ayah ${from} has no time yet. Mark it on the surah below first.`
        : !last
          ? `Ayah ${to} has no time yet. Mark it on the surah below first.`
          : seconds > MAX_SECONDS
            ? 'A Qari post can be at most 10 minutes. Choose fewer ayat.'
            : null

  // The title follows the choice until it is typed over.
  useEffect(() => {
    if (!titleEdited && name) setTitle(from === to ? `${name} · ${from}` : `${name} · ${from}–${to}`)
  }, [from, to, name, titleEdited])

  const key = `${surahNo}:${from}-${to}`
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url)
  }, [preview])

  const cut = async (): Promise<Blob | null> => {
    if (preview?.key === key) return preview.blob
    const res = await fetch(`/api/admin/listen-qaris/${reciter.id}/post`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ surah: surahNo, from, to, preview: true }),
    })
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(data.error || 'Could not cut those ayat.')
    }
    const blob = await res.blob()
    setPreview({ key, url: URL.createObjectURL(blob), blob })
    return blob
  }

  const listen = async () => {
    setBusy('preview')
    try {
      await cut()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not cut those ayat.')
    } finally {
      setBusy(null)
    }
  }

  const post = async () => {
    if (!reciter.username || problem || !title.trim()) return
    if (!window.confirm(`Post "${title.trim()}" on @${reciter.username}'s Qari account? It will be public.`)) return
    setBusy('post')
    setPosted(null)
    try {
      const blob = await cut()
      const peaks = blob ? await measurePeaks(blob).catch(() => []) : []
      // When each word starts, so a long ayah moves on phrase by phrase in time with the voice.
      // Without it (the service is down), the ayat still change on time; only the phrases are estimated.
      const marked = blob ? await markRecitationAyat(blob, { username: reciter.username, userId: '' }, () => {}).catch(() => null) : null
      const res = await fetch(`/api/admin/listen-qaris/${reciter.id}/post`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ surah: surahNo, from, to, title: title.trim(), caption, hashtags, background, space, peaks, marked }),
      })
      const data = (await res.json().catch(() => ({}))) as { username?: string; error?: string }
      if (!res.ok || !data.username) throw new Error(data.error || 'Could not post it.')
      setPosted(data.username)
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not post it.')
    } finally {
      setBusy(null)
    }
  }

  const featured = FEATURED_RECITATION_BACKGROUND_IDS.map(findVideoBackground)
  const chosen = findVideoBackground(background)
  const strip = featured.some((b) => b.id === chosen.id) ? featured : [chosen, ...featured]

  return (
    <section className="rounded-2xl border border-[var(--home-card-border)] bg-[var(--home-card-bg)] p-4 shadow-[var(--home-card-shadow)]">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--home-heading)]">
        <Clapperboard className="h-4 w-4" /> Make a Qari video
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-[var(--home-muted)]">
        Part of an approved surah, posted on {reciter.username ? `@${reciter.username}` : 'their'} Qari account as if they recorded it, with each ayah shown as it is recited.
      </p>

      {!reciter.username ? (
        <p className="mt-3 rounded-xl bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200">
          Link this qari to their Qari account first (Edit → Qari username).
        </p>
      ) : !recordings.length ? (
        <p className="mt-3 text-xs text-[var(--home-muted)]">Approve a surah first.</p>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-[1fr_5rem_5rem] gap-2">
            <label className="text-xs font-semibold text-[var(--home-muted)]">
              Surah
              <select
                value={surahNo ?? ''}
                onChange={(e) => {
                  setSurah(Number(e.target.value))
                  setFrom(1)
                  setTo(1)
                }}
                className={cn(input, 'mt-1')}
              >
                {recordings.map((r) => {
                  const c = chapters.find((ch) => ch.id === r.surah)
                  return (
                    <option key={r.surah} value={r.surah}>
                      {r.surah}. {c?.englishName || c?.name_simple || `Surah ${r.surah}`}
                    </option>
                  )
                })}
              </select>
            </label>
            <label className="text-xs font-semibold text-[var(--home-muted)]">
              From ayah
              <input
                type="number"
                min={1}
                max={total || undefined}
                value={from}
                onChange={(e) => {
                  const n = Math.max(1, Number(e.target.value) || 1)
                  setFrom(n)
                  if (to < n) setTo(n)
                }}
                className={cn(input, 'mt-1')}
              />
            </label>
            <label className="text-xs font-semibold text-[var(--home-muted)]">
              To ayah
              <input
                type="number"
                min={from}
                max={total || undefined}
                value={to}
                onChange={(e) => setTo(Math.max(1, Number(e.target.value) || 1))}
                className={cn(input, 'mt-1')}
              />
            </label>
          </div>
          <p className={cn('text-xs', problem ? 'text-red-600 dark:text-red-400' : 'text-[var(--home-muted)]')}>
            {problem ?? `${total ? `${total} ayat in ${name}. ` : ''}This part is ${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')} long.`}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={secondary} disabled={Boolean(problem) || busy !== null} onClick={() => void listen()}>
              {busy === 'preview' ? 'Cutting…' : 'Listen to the cut'}
            </button>
            {preview?.key === key ? <audio src={preview.url} controls className="h-9 min-w-0 flex-1" /> : null}
          </div>

          <label className="block text-xs font-semibold text-[var(--home-muted)]">
            Title
            <input
              value={title}
              maxLength={80}
              onChange={(e) => {
                setTitle(e.target.value)
                setTitleEdited(true)
              }}
              className={cn(input, 'mt-1')}
            />
          </label>

          <div>
            <p className="text-xs font-semibold text-[var(--home-muted)]">Background · {chosen.label}</p>
            <div className="mt-1.5 flex gap-2 overflow-x-auto pb-1">
              {strip.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setBackground(b.id)}
                  aria-label={b.label}
                  aria-pressed={b.id === background}
                  className={cn(
                    'h-20 w-12 shrink-0 overflow-hidden rounded-lg bg-black ring-offset-2 ring-offset-[var(--home-card-bg)]',
                    b.id === background && 'ring-2 ring-[var(--home-sage-deep)]'
                  )}
                >
                  {b.thumb ? (
                    <img src={b.thumb} alt="" className="h-full w-full object-cover" loading="lazy" />
                  ) : null}
                </button>
              ))}
              <button type="button" onClick={() => setGalleryOpen(true)} className={cn(secondary, 'h-20 shrink-0 px-3')}>
                More
              </button>
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-[var(--home-muted)]">Sound</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {ROOMS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSpace(id)}
                  className={cn(secondary, space === id && 'border-[var(--home-sage-deep)] text-[var(--home-sage-deep)]')}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <label className="block text-xs font-semibold text-[var(--home-muted)]">
            Hashtags
            <input value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="quran nuh" className={cn(input, 'mt-1')} />
          </label>
          <label className="block text-xs font-semibold text-[var(--home-muted)]">
            Caption
            <textarea value={caption} maxLength={280} rows={2} onChange={(e) => setCaption(e.target.value)} className={cn(input, 'mt-1 resize-none')} />
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={primary} disabled={Boolean(problem) || !title.trim() || busy !== null} onClick={() => void post()}>
              {busy === 'post' ? (
                <span className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Posting…
                </span>
              ) : (
                `Post on @${reciter.username}`
              )}
            </button>
            {posted ? (
              <a href={`/qari/${encodeURIComponent(posted)}`} target="_blank" rel="noreferrer" className="text-xs font-semibold text-[var(--home-sage-deep)] underline-offset-2 hover:underline">
                Posted. Open their profile
              </a>
            ) : null}
          </div>
        </div>
      )}

      <BackgroundGallery
        open={galleryOpen}
        items={VIDEO_BACKGROUNDS}
        groups={VIDEO_BACKGROUND_GROUPS}
        selectedId={background}
        onSelect={setBackground}
        onClose={() => setGalleryOpen(false)}
      />
    </section>
  )
}
