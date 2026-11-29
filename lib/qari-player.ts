/**
 * The one player behind every Qari screen.
 *
 * A single audio element for the whole app: starting a recitation anywhere
 * stops whatever was playing, the playing row stays lit as you move between
 * the feed and a profile, and "Play all" simply walks a queue.
 *
 * Recordings are stored dry. The room each was published with is made into the
 * file on the phone before it plays (lib/qari-room.ts), so playing is no more
 * work than any other file and a busy phone has nothing to fall behind on. Where
 * that cannot be done (a long take, or a phone without an AAC encoder) one space
 * mixer puts the room back live, re-tuned per track.
 */

import { APP_NAME } from '@/lib/app-brand'
import { createSpaceMixer, findSpace, type SpaceId, type SpaceMixer } from '@/lib/audio-space'
import {
  countPlay,
  downloadingRecitationAudio,
  getCachedRecitationAudio,
  recitationAudioUrl,
  type Recitation,
} from '@/lib/qari'
import { tr } from '@/lib/i18n-core'
import { canMakeRoom, makeRoom, markRoomInUse, roomedUrl } from '@/lib/qari-room'

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused'

export interface PlayerSnapshot {
  current: Recitation | null
  status: PlayerStatus
  /** Seconds into the current recitation. */
  position: number
  duration: number
  /** Playback speed, 1 being normal. Kept between recitations. */
  rate: number
}

export const PLAYBACK_RATES = [0.75, 1, 1.25] as const

const IDLE: PlayerSnapshot = { current: null, status: 'idle', position: 0, duration: 0, rate: 1 }

let snapshot: PlayerSnapshot = IDLE
const listeners = new Set<() => void>()
const errorListeners = new Set<(message: string) => void>()

let audio: HTMLAudioElement | null = null
let context: AudioContext | null = null
let mixer: SpaceMixer | null = null
let queue: Recitation[] = []
let viewerId: string | null = null
let rate = 1
/** Every recitation passes through this one gain, so a switch can fade rather than cut (a cut clicks). */
let master: GainNode | null = null
let pauseTimer: number | null = null
/** The object URL the element is playing from, when it is playing a downloaded copy. */
let objectUrl: string | null = null
/** Plays are counted once per recitation per visit, not per tap. */
const counted = new Set<string>()
/** Bumped by every play, pause and stop, so a play still waiting for its download knows it was overtaken. */
let playTicket = 0
/** True while a recitation waits for a download already under way before it starts. */
let awaiting = false
/** The recitation the element holds; it can lag `snapshot.current` while one waits for its download. */
let loadedId: string | null = null
/** How long a recitation waits for its room to be made before it plays with the live one instead. */
const ROOM_WAIT_MS = 5000
/** Whether the element is playing a file with its room already in it. */
let playingRoomed = false

function emit(patch: Partial<PlayerSnapshot>) {
  snapshot = { ...snapshot, ...patch }
  listeners.forEach((listener) => listener())
}

export function subscribePlayer(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getPlayerSnapshot(): PlayerSnapshot {
  return snapshot
}

export function getServerPlayerSnapshot(): PlayerSnapshot {
  return IDLE
}

/** Told when something could not be played, so a screen can say so. */
export function onPlayerError(listener: (message: string) => void): () => void {
  errorListeners.add(listener)
  return () => errorListeners.delete(listener)
}

function fail(message: string) {
  emit({ status: snapshot.current ? 'paused' : 'idle' })
  errorListeners.forEach((listener) => listener(message))
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0
}

function ensureAudio(): HTMLAudioElement {
  if (audio) return audio
  const el = new Audio()
  el.preload = 'auto'
  el.defaultPlaybackRate = rate
  el.playbackRate = rate
  // Needed for the space mixer to read the samples.
  el.crossOrigin = 'anonymous'
  // A recitation plays again from the start when it ends, as a short video loops; the feed never
  // moves on by itself. The next one is a swipe away (or the next button, which still skips).
  el.loop = true
  el.addEventListener('playing', () => emit({ status: 'playing' }))
  el.addEventListener('waiting', () => emit({ status: 'loading' }))
  el.addEventListener('pause', () => {
    // Pausing the last one while the next one's download finishes is not the next one pausing.
    if (snapshot.current && !el.ended && !awaiting) emit({ status: 'paused' })
  })
  el.addEventListener('timeupdate', () => {
    emit({
      position: el.currentTime,
      duration: finite(el.duration) || snapshot.current?.durationSec || 0,
    })
  })
  // Only if looping is ever turned off: then it stops at the end, at the start again.
  el.addEventListener('ended', () => emit({ status: 'paused', position: 0 }))
  el.addEventListener('error', () => {
    if (el.src) fail(tr('That recitation could not be played.'))
  })
  // Qari is listened to on its screen: leaving the app, or locking the phone, stops it.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') pauseAtOnce()
  })
  audio = el
  return el
}

/** Paused now, with no fade (timers may not run once the app is out of sight), and nothing waiting to start. */
function pauseAtOnce(): void {
  playTicket += 1
  awaiting = false
  if (pauseTimer !== null) window.clearTimeout(pauseTimer)
  pauseTimer = null
  if (audio && !audio.paused) audio.pause()
  if (snapshot.current && snapshot.status !== 'paused') emit({ status: 'paused' })
}

/**
 * Route through the mixer only once playback is running: feeding a media
 * element into a suspended context silences it for good. A recitation playing
 * dry is a far smaller failure than one not playing at all.
 */
async function applySpace(r: Recitation, roomed: boolean) {
  const el = audio
  if (!el) return
  // The room is already in the file: the live one stays out (and is never started for it).
  if (roomed) {
    mixer?.setSpace(findSpace('none'))
    return
  }
  const space = findSpace(r.space as SpaceId)
  try {
    // A larger buffer than the default, which is sized for games and live music: the room's reverb
    // is real work, and a phone that cannot finish a tiny buffer in time crackles.
    if (!context) context = new AudioContext({ latencyHint: 'playback' })
    if (context.state !== 'running') await context.resume()
    if (context.state !== 'running') return
    if (!mixer) {
      mixer = createSpaceMixer(context, context.createMediaElementSource(el))
      master = context.createGain()
      mixer.output.connect(master)
      master.connect(context.destination)
    }
    mixer.setSpace(space)
  } catch {
    // Left dry, still audible.
  }
}

function describeToLockScreen(r: Recitation) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: r.title,
      artist: r.userName,
      album: APP_NAME,
      artwork: [
        {
          src: `/api/qari/avatar/${encodeURIComponent(r.userUsername.toLowerCase())}`,
          sizes: '512x512',
          type: 'image/jpeg',
        },
        { src: '/icons/icon-512', sizes: '512x512', type: 'image/png' },
      ],
    })
    navigator.mediaSession.setActionHandler('play', () => resumePlayback())
    navigator.mediaSession.setActionHandler('pause', () => pausePlayback())
    navigator.mediaSession.setActionHandler('nexttrack', queue.length > 1 ? () => void playNext() : null)
  } catch {
    // Lock-screen controls are a nicety.
  }
}

export function playRecitation(
  r: Recitation,
  options: { queue?: Recitation[]; viewerId?: string | null } = {}
): void {
  // Ayah cards are pictures: nothing to play, and not stops in a queue.
  if (r.kind === 'ayah') return
  const el = ensureAudio()
  if (options.queue) queue = options.queue.filter((q) => q.kind !== 'ayah')
  if (options.viewerId !== undefined) viewerId = options.viewerId

  const switching = snapshot.current?.id !== r.id
  const fresh = loadedId !== r.id
  const ticket = ++playTicket
  awaiting = false
  if (switching) {
    emit({ current: r, status: 'loading', position: 0, duration: r.durationSec })
  } else {
    emit({ status: 'loading' })
  }
  describeToLockScreen(r)

  // Cancel a fade-out that was about to pause this.
  if (pauseTimer !== null) {
    window.clearTimeout(pauseTimer)
    pauseTimer = null
  }

  // The feed downloads the next ones ahead of a swipe. When this one's download is already under
  // way, finish it rather than start the same file again beside it: a second download only splits
  // the connection, and starts from nothing on a server that is slow to answer the first time.
  const downloading = fresh && !getCachedRecitationAudio(r.id) ? downloadingRecitationAudio(r.id) : null
  // Its room made into the file first (a moment, once it is downloaded), so it plays as a plain
  // file; if that is slow, it starts with the live room rather than keep you waiting.
  const roomWanted = fresh && canMakeRoom(r) && !roomedUrl(r.id)
  if (downloading || roomWanted) {
    awaiting = true
    el.pause()
    const enough = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ROOM_WAIT_MS))
    void (async () => {
      const blob = downloading ? await downloading : null
      if (roomWanted) await Promise.race([makeRoom(r), enough])
      if (ticket !== playTicket) return
      awaiting = false
      start(el, r, true, blob)
    })()
    return
  }
  start(el, r, fresh, null)
}

/** Points the element at `r` when `fresh` (a copy on the phone if there is one, else the stream) and plays. */
function start(el: HTMLAudioElement, r: Recitation, fresh: boolean, downloaded: Blob | null) {
  if (fresh) {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = null
    const roomed = roomedUrl(r.id)
    markRoomInUse(roomed ? r.id : null)
    playingRoomed = Boolean(roomed)
    if (roomed) {
      el.src = roomed
    } else {
      // A copy already on the phone starts at once and can be sought anywhere; otherwise stream it.
      const cached = downloaded && downloaded.size > 0 ? downloaded : getCachedRecitationAudio(r.id)
      objectUrl = cached ? URL.createObjectURL(cached) : null
      el.src = objectUrl ?? r.audioUrl ?? recitationAudioUrl(r.id)
      // Made for the next time it plays.
      void makeRoom(r)
    }
    loadedId = r.id
    // A new source can reset the speed to the default; the default is kept in step with it.
    el.playbackRate = rate
  }
  // Let the voice in gently.
  fadeMaster(1, 0.035, fresh || el.paused ? 0 : undefined)

  void el
    .play()
    .then(() => {
      void applySpace(r, playingRoomed)
      if (!counted.has(r.id)) {
        counted.add(r.id)
        void countPlay(r.id, viewerId)
      }
    })
    .catch((err: unknown) => {
      // A newer play() superseding this one is not a failure.
      if (err instanceof DOMException && err.name === 'AbortError') return
      fail(tr('That recitation could not be played.'))
    })
}

/** Play or pause this recitation, whichever makes sense right now. */
export function togglePlayback(
  r: Recitation,
  options: { queue?: Recitation[]; viewerId?: string | null } = {}
): void {
  if (snapshot.current?.id === r.id && (snapshot.status === 'playing' || snapshot.status === 'loading')) {
    pausePlayback()
    return
  }
  playRecitation(r, options)
}

/**
 * Ease `master` to `target`. `from` first drops it to that level, so a voice can start from silence.
 * Without the graph yet (the very first play) there is nothing to ease, and it starts as it is.
 */
function fadeMaster(target: number, timeConstant: number, from?: number) {
  if (!master || !context) return
  const now = context.currentTime
  master.gain.cancelScheduledValues(now)
  if (from !== undefined) master.gain.setValueAtTime(from, now)
  master.gain.setTargetAtTime(target, now, timeConstant)
}

export function pausePlayback(): void {
  if (awaiting) {
    // Paused before its download finished: it does not start when it does.
    playTicket += 1
    awaiting = false
    emit({ status: 'paused' })
    return
  }
  const el = audio
  if (!el || el.paused) return
  if (!master || !context) {
    el.pause()
    return
  }
  // Fade out over a few milliseconds, then pause: stopping a voice mid-wave is a click.
  fadeMaster(0, 0.02)
  if (pauseTimer !== null) window.clearTimeout(pauseTimer)
  pauseTimer = window.setTimeout(() => {
    pauseTimer = null
    el.pause()
  }, 90)
}

export function resumePlayback(): void {
  if (snapshot.current) playRecitation(snapshot.current)
}

export function seekPlayback(fraction: number): void {
  const el = audio
  if (!el || !snapshot.current) return
  const total = finite(el.duration) || snapshot.current.durationSec
  if (total <= 0) return
  el.currentTime = Math.max(0, Math.min(total - 0.05, fraction * total))
  emit({ position: el.currentTime })
}

/** Faster or slower, without changing the pitch. Stays for the recitations after this one. */
export function setPlaybackRate(next: number): void {
  rate = next
  if (audio) {
    audio.defaultPlaybackRate = next
    audio.playbackRate = next
  }
  emit({ rate: next })
}

function nextInQueue(): Recitation | undefined {
  const index = snapshot.current ? queue.findIndex((q) => q.id === snapshot.current!.id) : -1
  return index >= 0 ? queue[index + 1] : undefined
}

function playNext(): boolean {
  const next = nextInQueue()
  if (!next) return false
  playRecitation(next)
  return true
}

/** Whether something waits after the recitation playing — for a "next" button. */
export function hasNextRecitation(): boolean {
  return Boolean(nextInQueue())
}

/** Skip to the next recitation in the list it was played from. */
export function skipToNextRecitation(): boolean {
  return playNext()
}

/** Silence Qari entirely, for when you leave it or start recording. */
export function stopPlayback(): void {
  playTicket += 1
  awaiting = false
  if (pauseTimer !== null) window.clearTimeout(pauseTimer)
  pauseTimer = null
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  loadedId = null
  markRoomInUse(null)
  fadeMaster(1, 0.01)
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = null
  queue = []
  emit({ ...IDLE, rate })
}
