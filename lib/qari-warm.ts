import { getSignedInUser } from '@/lib/auth'
import { fetchFeed, forYouSeed, prefetchRecitationAudio, type Recitation } from '@/lib/qari'
import { backgroundReel, clipSource, recitationBackground } from '@/lib/qari-backgrounds'
import { makeRoom } from '@/lib/qari-room'

/** How many of the For You recitations are made ready ahead. */
const AHEAD = 3

let started = false

/** The moving clip a recitation opens on, fetched so the browser keeps it and the video starts at once. */
function warmClip(r: Recitation): void {
  const first = backgroundReel(recitationBackground(r))[0]
  if (!first) return
  const src = clipSource(first) ?? first.videoUrl
  const low = { priority: 'low' } as RequestInit
  // As the feed does: the full HD copy, or the ordinary one where there is none.
  if (src) {
    void fetch(src, low)
      .then((res) => {
        if (!res.ok && first.videoUrl && first.videoUrl !== src) return fetch(first.videoUrl, low)
      })
      .catch(() => {})
  }
  if (first.url) {
    const poster = new Image()
    poster.decoding = 'async'
    poster.src = first.url
  }
}

/**
 * Qari, ready before it is opened: soon after the app starts, the first page of For You is loaded
 * (and kept, so Qari opens on it at once), and the first three recitations' audio and background
 * clips are downloaded, the first one's room made too. Once per launch, never while the phone asks
 * to save data, and never offline.
 */
export async function warmQariFeed(): Promise<void> {
  if (started || typeof window === 'undefined') return
  started = true
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  if (connection?.saveData || !navigator.onLine) return
  try {
    const page = await fetchFeed({ sort: 'foryou', seed: forYouSeed(), viewerId: getSignedInUser()?.id ?? null })
    const first = page.items.filter((r) => r.kind !== 'ayah').slice(0, AHEAD)
    for (const [i, r] of first.entries()) {
      // One after another, the first first, so it is the one ready soonest.
      await prefetchRecitationAudio(r)
      warmClip(r)
      if (i === 0) void makeRoom(r)
    }
  } catch {
    // Only a head start: Qari loads them itself when opened.
  }
}
