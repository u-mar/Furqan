
import { tr } from '@/lib/i18n-core'
import { getGuestId } from '@/lib/guest-id'

/** Client-side access to the Qari recitation feed. */

/** One ayah becoming "the one being read" at a point in the recording. */
export interface VerseTimelineEntry {
  verseKey: string
  atSeconds: number
  /** When each of its words starts, in order, if the ayat were marked by listening. */
  words?: number[]
}

export interface Recitation {
  id: string
  /** 'ayah' for an ayah card — a picture made on the Read screen, with no audio. */
  kind: 'recitation' | 'ayah'
  /** The ayah an ayah card shows, e.g. "13:28". null for recitations. */
  verseKey: string | null
  /** An ayah card's picture. null for recitations. */
  imageUrl: string | null
  /** Where its recording is fetched from: straight from R2, or through the app for an older one. */
  audioUrl?: string
  userName: string
  userUsername: string
  /** What the reciter called this recording. */
  title: string
  /** Which room it is played back in. */
  space: string
  /** Lower-case, no leading '#'. */
  hashtags: string[]
  /** Visible only to the reciter. */
  isPrivate: boolean
  /** Sheikh id from lib/sheikhs, when the reciter imitated one. */
  imitating: string | null
  /** Loudness across the recording, 0–100. Empty for recordings made before waveforms. */
  peaks: number[]
  /** Empty unless the reciter marked ayat while reading from the Mushaf overlay. */
  verseTimeline: VerseTimelineEntry[]
  /** What it is shown on — an id from lib/qari-backgrounds; null for those posted before it could be chosen. */
  background: string | null
  /** Its English share video, made ahead of time in the cloud; absent until it is ready. */
  videoUrl?: string | null
  caption: string
  durationSec: number
  likeCount: number
  playCount: number
  createdAt: string
  liked: boolean
  /** Its reciter is a verified reciter (absent in a copy kept from before this existed). */
  verified?: boolean
}

export interface FeedPage {
  items: Recitation[]
  hasMore: boolean
}

export type FeedSort = 'recent' | 'top' | 'foryou'

export function recitationAudioUrl(id: string): string {
  return `/api/qari/audio/${id}`
}

export function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60)
  const s = Math.floor(totalSeconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 950, 1.4k, 12k, 2.1m — for play and heart counts. */
export function compactNumber(value: number): string {
  if (value < 1000) return String(value)
  if (value < 1_000_000) {
    const k = value / 1000
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/, '') : Math.round(k)}k`
  }
  const m = value / 1_000_000
  return `${m < 10 ? m.toFixed(1).replace(/\.0$/, '') : Math.round(m)}m`
}

/** "just now", "4h", "3d", then a date. */
/** Made once: building a date formatter is slow, and a feed shows twenty dates. */
let shortDate: Intl.DateTimeFormat | null = null
function shortDateFormat(): Intl.DateTimeFormat {
  shortDate ??= new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })
  return shortDate
}

export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const diff = Date.now() - then
  const min = Math.floor(diff / 60000)
  if (min < 1) return tr('just now')
  if (min < 60) return `${min}m`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return shortDateFormat().format(then)
}

/** "just now", "12 min ago", "3 hours ago", "6 days ago", then a date. */
export function timeAgoLong(iso: string): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const min = Math.floor((Date.now() - then) / 60000)
  if (min < 1) return tr('just now')
  if (min < 60) return tr('{count} min ago', { count: min })
  const hours = Math.floor(min / 60)
  if (hours < 24) return hours === 1 ? tr('an hour ago') : tr('{count} hours ago', { count: hours })
  const days = Math.floor(hours / 24)
  if (days < 7) return days === 1 ? tr('a day ago') : tr('{count} days ago', { count: days })
  return shortDateFormat().format(then)
}

/* ------------------------------------------------------------------ memory */

/*
 * What each screen last showed is kept on the phone, so it opens at once with
 * that and the server only brings it up to date. Waiting on a database for a
 * list that was there a minute ago is what made these screens open on a skeleton.
 */
const MEMORY_PREFIX = 'muyassar_qari_'
const MEMORY_DAYS = 7

function remember(key: string, data: unknown) {
  try {
    localStorage.setItem(MEMORY_PREFIX + key, JSON.stringify({ at: Date.now(), data }))
  } catch {
    // A full disk only costs the shortcut.
  }
}

function recall<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(MEMORY_PREFIX + key)
    if (!raw) return null
    const saved = JSON.parse(raw) as { at?: number; data?: T }
    if (!saved.at || Date.now() - saved.at > MEMORY_DAYS * 86_400_000) return null
    return saved.data ?? null
  } catch {
    return null
  }
}

type FeedOptions = Parameters<typeof fetchFeed>[0]

/**
 * The For You mix this app session is on: the same while the app stays open (so coming back to
 * Qari finds the same order), a new one the next time it opens, or when the feed is refreshed.
 */
export function forYouSeed(fresh = false): string {
  const key = 'naba_foryou_seed'
  try {
    const kept = sessionStorage.getItem(key)
    if (kept && !fresh) return kept
    const seed = Math.random().toString(36).slice(2, 10)
    sessionStorage.setItem(key, seed)
    return seed
  } catch {
    return Math.random().toString(36).slice(2, 10)
  }
}

/** Only a plain first page is kept: a search or "load more" is never worth remembering. */
function feedKey(o: FeedOptions): string | null {
  if (o.query || o.skip) return null
  return [
    'feed',
    o.sort ?? 'recent',
    o.user ?? '',
    o.likedBy ? 'liked' : '',
    o.imitating ?? '',
    o.following ? 'following' : '',
    o.seed ?? '',
    o.take ?? '',
    o.viewerId ?? 'anon',
  ].join(':')
}

/** The first page as it was last seen, or null. */
export function peekFeed(options: FeedOptions): FeedPage | null {
  const key = feedKey(options)
  return key ? recall<FeedPage>(key) : null
}

export function peekDiscover(): Discover | null {
  return recall<Discover>('discover')
}

export async function fetchFeed(options: {
  sort?: FeedSort
  user?: string
  viewerId?: string | null
  /** Only recitations this user has hearted — the favourites tab. */
  likedBy?: string | null
  /** Matches reciter name, handle, or recitation title. */
  query?: string
  /** Only imitations of this sheikh. */
  imitating?: string
  /** Only people the viewer follows. */
  following?: boolean
  /** For You only: which mix. The same seed keeps one order while paging; a new one draws another. */
  seed?: string
  skip?: number
  take?: number
}): Promise<FeedPage> {
  const params = new URLSearchParams()
  if (options.sort) params.set('sort', options.sort)
  if (options.user) params.set('user', options.user)
  if (options.viewerId) params.set('viewerId', options.viewerId)
  else {
    // Without an account the phone's own hearts still show filled.
    const guestId = getGuestId()
    if (guestId) params.set('guestId', guestId)
  }
  if (options.likedBy) params.set('likedBy', options.likedBy)
  if (options.query) params.set('q', options.query)
  if (options.imitating) params.set('imitating', options.imitating)
  if (options.following) params.set('following', '1')
  if (options.seed) params.set('seed', options.seed)
  if (options.skip) params.set('skip', String(options.skip))
  if (options.take) params.set('take', String(options.take))

  const res = await fetch(`/api/qari?${params.toString()}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(tr('Could not load recitations.'))
  const page = (await res.json()) as FeedPage
  const key = feedKey(options)
  if (key) remember(key, page)
  return page
}

async function post(id: string, body: Record<string, unknown>) {
  const res = await fetch(`/api/qari/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || tr('Request failed.'))
  return res.json()
}

/* ------------------------------------------------------------------ likes */

/*
 * A heart tapped, as the server answered it, for every card that shows that recitation. A card is
 * often made again from a list loaded before the tap (the full-screen feed rebuilds the cards it has
 * scrolled away from; the feed opens from the copy kept on the phone, or from the list kept while a
 * profile was open), and it then showed the heart empty: a second tap sent a second like, which the
 * server ignores, and the count went back down.
 */
const knownLikes = new Map<string, { liked: boolean; likeCount: number }>()
const likeListeners = new Set<() => void>()

/** The latest liked state and count for a recitation, where a heart was tapped this visit. */
export function knownLike(id: string): { liked: boolean; likeCount: number } | null {
  return knownLikes.get(id) ?? null
}

export function subscribeLikes(listener: () => void): () => void {
  likeListeners.add(listener)
  return () => likeListeners.delete(listener)
}

/** Keeps a heart's answer for the cards, and in the lists kept on the phone, so they open with it. */
function rememberLike(id: string, liked: boolean, likeCount: number) {
  knownLikes.set(id, { liked, likeCount })
  likeListeners.forEach((listener) => listener())
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(MEMORY_PREFIX + 'feed:')) continue
      const raw = localStorage.getItem(key)
      if (!raw || !raw.includes(id)) continue
      const saved = JSON.parse(raw) as { at: number; data?: { items?: Recitation[] } }
      const item = saved.data?.items?.find((r) => r.id === id)
      if (!item) continue
      item.liked = liked
      item.likeCount = likeCount
      localStorage.setItem(key, JSON.stringify(saved))
    }
  } catch {
    // Only the copies on the phone: the card itself already has it.
  }
}

export async function toggleLike(id: string, userId: string, liked: boolean) {
  const result = (await post(id, { action: liked ? 'unlike' : 'like', userId })) as {
    liked: boolean
    likeCount: number
  }
  rememberLike(id, result.liked, result.likeCount)
  return result
}

/** The reciter's own listens don't count, so the id has to travel with it. */
export function countPlay(id: string, userId: string | null) {
  return post(id, { action: 'play', userId: userId ?? undefined }).catch(() => null)
}

export function reportRecitation(id: string, userId: string, reason: string) {
  return post(id, { action: 'report', userId, reason })
}

/** Only the reciter may call this — flips who can hear their own recording. */
export async function setRecitationPrivacy(id: string, userId: string, isPrivate: boolean): Promise<void> {
  await post(id, { action: 'setPrivacy', userId, isPrivate })
}

/** Only the reciter may call this — what their recitation is shown on, an id from lib/qari-backgrounds. */
export async function setRecitationBackground(id: string, userId: string, background: string): Promise<void> {
  await post(id, { action: 'setBackground', userId, background })
}

/** Only the reciter may call this — renames their recitation. Returns the title as kept. */
export async function setRecitationTitle(id: string, userId: string, title: string): Promise<string> {
  const res = await fetch(`/api/qari/${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'setTitle', userId, title }),
  })
  const data = (await res.json().catch(() => ({}))) as { title?: string; error?: string }
  if (!res.ok || !data.title) throw new Error(data.error ? tr(data.error) : tr('Could not change that.'))
  return data.title
}

export async function deleteRecitation(id: string, userId: string): Promise<void> {
  const res = await fetch(`/api/qari/${id}?userId=${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  })
  if (!res.ok) throw new Error(tr('Could not delete that recitation.'))
}

export interface PublishInput {
  blob: Blob
  mimeType: string
  durationSec: number
  title: string
  space: string
  /** Free text — the server tidies it into a list. */
  hashtags: string
  isPrivate: boolean
  caption: string
  /** Sheikh id, or empty when not imitating. */
  imitating: string
  peaks: number[]
  /** Empty when the reciter never opened the Mushaf overlay, or never tapped an ayah. */
  verseTimeline: VerseTimelineEntry[]
  /** An id from lib/qari-backgrounds. */
  background: string
  /** Set for a file made outside the app, which only approved accounts may post. */
  source?: 'upload'
  userId: string
  userName: string
  userUsername: string
}

/**
 * Sends a post, saying how much of it has gone (0–1) as it goes —
 * XMLHttpRequest rather than fetch, because only it reports an upload's
 * progress. Resolves with the new post's id.
 */
function sendForm(url: string, form: FormData, onProgress?: (fraction: number) => void): Promise<{ id?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total)
    }
    xhr.onload = () => {
      let data: { id?: string; error?: string } = {}
      try {
        data = JSON.parse(xhr.responseText) as typeof data
      } catch {
        /* not JSON — falls through to the generic message */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data)
      else reject(new Error(data.error || tr('Could not publish.')))
    }
    xhr.onerror = () => reject(new Error(tr('No connection. Your recitation is kept — try again.')))
    xhr.send(form)
  })
}

async function sendPost(form: FormData, onProgress?: (fraction: number) => void): Promise<string> {
  const { id } = await sendForm('/api/qari', form, onProgress)
  if (!id) throw new Error(tr('Could not publish.'))
  return id
}

/** The host refuses a request over about 4.5 MB; a recording larger than this goes up in pieces this size. */
const AUDIO_PIECE_BYTES = 3.5 * 1024 * 1024

/** Sends a long recording a piece at a time. The post then says which upload is its audio. */
async function sendAudioPieces(input: PublishInput, onProgress?: (fraction: number) => void): Promise<{ uploadId: string; count: number }> {
  const uploadId = crypto.randomUUID()
  const count = Math.ceil(input.blob.size / AUDIO_PIECE_BYTES)
  for (let index = 0; index < count; index++) {
    const form = new FormData()
    form.append('piece', input.blob.slice(index * AUDIO_PIECE_BYTES, (index + 1) * AUDIO_PIECE_BYTES), 'piece')
    form.append('uploadId', uploadId)
    form.append('index', String(index))
    form.append('userId', input.userId)
    form.append('userUsername', input.userUsername)
    await sendForm('/api/qari/audio-piece', form, (fraction) => onProgress?.((index + fraction) / count))
  }
  return { uploadId, count }
}

/** Sends a recording and everything about it. Resolves with the new recitation's id. */
export async function publishRecitation(input: PublishInput, onProgress?: (fraction: number) => void): Promise<string> {
  const form = new FormData()
  const inPieces = input.blob.size > AUDIO_PIECE_BYTES
  if (inPieces) {
    const { uploadId, count } = await sendAudioPieces(input, onProgress)
    form.append('audioUpload', uploadId)
    form.append('audioPieces', String(count))
    form.append('audioType', input.mimeType)
  } else {
    const ext = input.mimeType.includes('mp4') ? 'm4a' : input.mimeType.includes('ogg') ? 'ogg' : 'webm'
    form.append('audio', input.blob, `recitation.${ext}`)
  }
  form.append('durationSec', String(input.durationSec))
  form.append('title', input.title)
  form.append('space', input.space)
  form.append('hashtags', input.hashtags)
  form.append('isPrivate', String(input.isPrivate))
  form.append('caption', input.caption)
  form.append('imitating', input.imitating)
  form.append('peaks', JSON.stringify(input.peaks))
  form.append('verseTimeline', JSON.stringify(input.verseTimeline))
  form.append('background', input.background)
  if (input.source) form.append('source', input.source)
  form.append('userId', input.userId)
  form.append('userName', input.userName)
  form.append('userUsername', input.userUsername)
  return sendPost(form, inPieces ? undefined : onProgress)
}

/** An ayah card made on the Read screen's share page, to post to Qari as a picture. */
export interface AyahCardInput {
  image: Blob
  verseKey: string
  /** e.g. "Ar-Ra'd 13:28". */
  title: string
  caption: string
  hashtags: string
  isPrivate: boolean
  userId: string
  userName: string
  userUsername: string
}

export function publishAyahCard(input: AyahCardInput, onProgress?: (fraction: number) => void): Promise<string> {
  const form = new FormData()
  form.append('kind', 'ayah')
  form.append('image', input.image, `ayah-${input.verseKey.replace(':', '-')}.jpg`)
  form.append('verseKey', input.verseKey)
  form.append('title', input.title)
  form.append('caption', input.caption)
  form.append('hashtags', input.hashtags)
  form.append('isPrivate', String(input.isPrivate))
  form.append('userId', input.userId)
  form.append('userName', input.userName)
  form.append('userUsername', input.userUsername)
  return sendPost(form, onProgress)
}

/**
 * Change the display name on a profile, everywhere it appears.
 *
 * Returns the stored name so the caller can write it back to the signed-in
 * user without guessing how the server trimmed it.
 */
export async function renameQari(user: {
  id: string
  username: string
}, name: string): Promise<string> {
  const res = await fetch('/api/qari/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, userId: user.id, name }),
  })
  const data = (await res.json().catch(() => ({}))) as { name?: string; error?: string }
  if (!res.ok || !data.name) throw new Error(data.error || tr('Could not save that name.'))
  return data.name
}

/** The line a qari wrote about themselves (empty when there is none), and whether they are a verified reciter. */
export async function fetchQariProfileInfo(username: string): Promise<{ bio: string; verified: boolean }> {
  try {
    const res = await fetch(`/api/qari/profile?username=${encodeURIComponent(username)}`, { cache: 'no-store' })
    const data = (await res.json()) as { bio?: string; verified?: boolean }
    return { bio: data.bio ?? '', verified: data.verified === true }
  } catch {
    return { bio: '', verified: false }
  }
}

export interface QariSuggestions {
  qaris: { username: string; name: string }[]
  terms: string[]
}

/** What to offer while someone types a search (close matches too), as TikTok does. */
export async function fetchSuggestions(query: string, viewerId: string | null, signal?: AbortSignal): Promise<QariSuggestions> {
  const params = new URLSearchParams({ q: query })
  if (viewerId) params.set('viewerId', viewerId)
  const res = await fetch(`/api/qari/suggest?${params}`, { cache: 'no-store', signal })
  if (!res.ok) return { qaris: [], terms: [] }
  const data = (await res.json()) as Partial<QariSuggestions>
  return { qaris: data.qaris ?? [], terms: data.terms ?? [] }
}

/** Where your own application to be verified stands. */
export type VerificationState = 'verified' | 'requested' | 'none'

export async function fetchVerificationState(user: { id: string; username: string }): Promise<VerificationState> {
  try {
    const query = `username=${encodeURIComponent(user.username)}&userId=${encodeURIComponent(user.id)}`
    const res = await fetch(`/api/qari/verification?${query}`, { cache: 'no-store' })
    const data = (await res.json()) as { state?: VerificationState }
    return data.state ?? 'none'
  } catch {
    return 'none'
  }
}

/** Applies to be verified, with a few words about the recitation, for the admin to read. */
export async function applyForVerification(user: { id: string; username: string }, note: string): Promise<VerificationState> {
  const res = await fetch('/api/qari/verification', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, userId: user.id, note }),
  })
  const data = (await res.json().catch(() => ({}))) as { state?: VerificationState; error?: string }
  if (!res.ok || !data.state) throw new Error(data.error || tr('Could not send that. Try again.'))
  return data.state
}

export async function saveQariBio(user: { id: string; username: string }, bio: string): Promise<string> {
  const res = await fetch('/api/qari/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: user.username, userId: user.id, bio }),
  })
  const data = (await res.json().catch(() => ({}))) as { bio?: string; error?: string }
  if (!res.ok || typeof data.bio !== 'string') throw new Error(data.error || tr('Could not save your bio.'))
  return data.bio
}

/**
 * The downloaded recording, kept so a share never fetches it twice.
 *
 * Started early — on the press, before the tap completes — because iOS only
 * honours navigator.share while it still considers itself inside the gesture,
 * and a cold download is far too slow for that.
 */
const audioBlobs = new Map<string, Promise<Blob | null>>()

/** Hand over a recording already on the phone — just published — so sharing it needs no download. */
export function primeRecitationAudio(id: string, blob: Blob): void {
  audioBlobs.set(id, Promise.resolve(blob))
  readyBlobs.set(id, blob)
}

/**
 * The same tidy-up the server does to hashtags, so the chips shown while
 * typing are exactly what will be saved.
 */
export function tidyHashtags(raw: string): string[] {
  const seen = new Set<string>()
  for (const piece of raw.split(/[\s,]+/)) {
    const tag = piece
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_؀-ۿ]/g, '')
      .slice(0, 24)
    if (tag) seen.add(tag)
    if (seen.size >= 6) break
  }
  return [...seen]
}

/** Recordings already on the phone, readable at once — a player can start from these with no wait. */
const readyBlobs = new Map<string, Blob>()

export function getCachedRecitationAudio(id: string): Blob | null {
  return readyBlobs.get(id) ?? null
}

/** Recordings whose download is still under way. */
const downloading = new Set<string>()

export function prefetchRecitationAudio(recitation: Pick<Recitation, 'id' | 'audioUrl'>): Promise<Blob | null> {
  const id = recitation.id
  let pending = audioBlobs.get(id)
  if (!pending) {
    downloading.add(id)
    pending = fetch(recitation.audioUrl ?? recitationAudioUrl(id))
      .then((res) => (res.ok ? res.blob() : null))
      .catch(() => null)
      .finally(() => downloading.delete(id))
    audioBlobs.set(id, pending)
  }
  void pending.then((blob) => {
    if (blob && blob.size > 0) readyBlobs.set(id, blob)
  })
  return pending
}

/** A download of this recording still under way: to wait for, rather than start the same file again beside it. */
export function downloadingRecitationAudio(id: string): Promise<Blob | null> | null {
  return downloading.has(id) ? (audioBlobs.get(id) ?? null) : null
}


/* ---------------------------------------------------------------- discover */

export interface TagCount {
  tag: string
  count: number
}

export interface SheikhCount {
  id: string
  count: number
}

export interface LovedQari {
  username: string
  name: string
  /** Hearts across all of their public recitations. */
  likes: number
}

export interface Discover {
  /** Hashtags people use most, for the row under search. */
  tags: TagCount[]
  /** Sheikhs with the most imitations. */
  sheikhs: SheikhCount[]
  /** Qaris whose recitations have the most hearts altogether. */
  lovedQaris: LovedQari[]
}

export async function fetchDiscover(): Promise<Discover> {
  const res = await fetch('/api/qari/discover', { cache: 'no-store' })
  if (!res.ok) throw new Error(tr('Could not load Qari.'))
  const discover = (await res.json()) as Discover
  remember('discover', discover)
  return discover
}

/** How many people imitated one sheikh, and from how many different qaris. */
export async function fetchSheikhStats(sheikhId: string): Promise<{ count: number; people: number }> {
  const res = await fetch(`/api/qari/discover?sheikh=${encodeURIComponent(sheikhId)}`, {
    cache: 'no-store',
  })
  if (!res.ok) return { count: 0, people: 0 }
  return (await res.json()) as { count: number; people: number }
}

/* ------------------------------------------------------------------ follow */

export interface QariSummary {
  username: string
  name: string
  recitations: number
  /** Whether the viewer follows them. */
  following: boolean
}

export async function fetchQaris(options: {
  viewerId: string | null
  query?: string
  onlyFollowing?: boolean
}): Promise<QariSummary[]> {
  const params = new URLSearchParams()
  if (options.viewerId) params.set('viewerId', options.viewerId)
  if (options.query) params.set('q', options.query)
  if (options.onlyFollowing) params.set('following', '1')
  const res = await fetch(`/api/qari/qaris?${params.toString()}`, { cache: 'no-store' })
  if (!res.ok) throw new Error(tr('Could not load qaris.'))
  return ((await res.json()) as { items: QariSummary[] }).items
}

export async function setFollowing(
  viewer: { id: string; username: string },
  target: string,
  follow: boolean
): Promise<{ following: boolean; followers: number }> {
  const res = await fetch('/api/qari/follow', {
    method: follow ? 'POST' : 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: viewer.id, username: viewer.username, target }),
  })
  const data = (await res.json().catch(() => ({}))) as {
    following?: boolean
    followers?: number
    error?: string
  }
  if (!res.ok) throw new Error(data.error || tr('Could not update that.'))
  return { following: Boolean(data.following), followers: data.followers ?? 0 }
}

export async function fetchFollowState(
  target: string,
  viewerId: string | null
): Promise<{ following: boolean; followers: number }> {
  const params = new URLSearchParams({ target })
  if (viewerId) params.set('viewerId', viewerId)
  const res = await fetch(`/api/qari/follow?${params.toString()}`, { cache: 'no-store' })
  if (!res.ok) return { following: false, followers: 0 }
  return (await res.json()) as { following: boolean; followers: number }
}

/** Whether this account gets the Upload button on the record screen. */
export async function fetchUploadAccess(username: string, userId: string): Promise<boolean> {
  try {
    const query = new URLSearchParams({ username, userId })
    const res = await fetch(`/api/qari/upload-access?${query}`, { cache: 'no-store' })
    if (!res.ok) return false
    return ((await res.json()) as { allowed?: boolean }).allowed === true
  } catch {
    return false
  }
}
