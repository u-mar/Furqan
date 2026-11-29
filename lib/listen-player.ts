'use client'

import { APP_NAME } from '@/lib/app-brand'
import { clearListenObjectUrl, getListenAudio, peekListenAudio, setListenObjectUrl } from '@/lib/listen-audio'
import { getPlayableListenSurahAudioUrl, isSurahAudioDownloaded } from '@/lib/offline-audio'
import {
  claimLockScreen,
  isNaturePlaying,
  onNatureTick,
  pauseNature,
  setNatureFade,
  stopNature,
  yieldLockScreen,
} from '@/lib/nature-sounds'
import { getChapters } from '@/lib/quran'
import { getReciterById, hasSurah, listenSurahAudioUrl } from '@/lib/reciters'
import type { Chapter } from '@/types'
import { tr } from '@/lib/i18n-core'

/**
 * What Listen is playing, kept outside React.
 *
 * The audio element already outlives the screen (see listen-audio); the state
 * around it does too, so the sleep timer and "play the next surah" keep
 * working on another screen or with the phone locked, and Listen shows the
 * truth whenever it opens.
 */

export type ListenStatus = 'idle' | 'loading' | 'playing' | 'paused'
export type SleepChoice = 15 | 30 | 45 | 60 | 'surah'

export const SLEEP_CHOICES: SleepChoice[] = [15, 30, 45, 60, 'surah']

export interface ListenSleep {
  choice: SleepChoice
  /** When the time is up; null when it stops at the end of the surah instead. */
  endsAt: number | null
}

export interface ListenState {
  surah: Chapter | null
  reciterId: string | null
  status: ListenStatus
  error: string | null
  sleep: ListenSleep | null
}

export interface ListenProgress {
  /** Seconds into the surah. */
  position: number
  duration: number
}

const IDLE: ListenState = { surah: null, reciterId: null, status: 'idle', error: null, sleep: null }
const NO_PROGRESS: ListenProgress = { position: 0, duration: 0 }

export const SKIP_SECONDS = 15
/** Once the sleep time is up the recitation fades out over this long, then stops. */
const FADE_MS = 8000
const SLEEP_CHOICE_KEY = 'muyassar_sleep_choice'
/** The surah last listened to and where, so Home can carry on from it after the app is closed. */
const LAST_LISTEN_KEY = 'naba_last_listen'
/** While it plays, the place is saved this often. */
const LAST_LISTEN_EVERY_MS = 15_000

let state: ListenState = IDLE
let progress: ListenProgress = NO_PROGRESS
const stateListeners = new Set<() => void>()
const progressListeners = new Set<() => void>()

/** Bumped by every new play or stop, so a slow load cannot overwrite a newer one. */
let session = 0

/*
 * Picking up after the connection drops. A surah is one long file streamed bit by bit (Al-Baqarah
 * is over 100 MB), so on a phone the stream can break minutes in: a network change, a weak signal,
 * the phone saving power. The element then fires `error`, or sits on `waiting` for good. Rather
 * than stop with "could not be played", the surah is loaded again where it was, a few times with
 * a growing wait, and after the connection comes back if it is gone.
 */
const RECOVERY_WAITS_MS = [1000, 3000, 8000, 15000]
/** Buffering this long with nothing playing counts as stuck. */
const STALL_MS = 20_000
/** Offline this long while picking up, and it stops waiting. */
const OFFLINE_WAIT_MS = 90_000
/** Playing this long after picking up, and the tries start again from the first. */
const RECOVERED_AFTER_S = 60
let recoveries = 0
let recoveredAt = 0
let recovering = false
let stallTimer: number | null = null
/** True while a new source is loading, when the element's own pause is expected. */
let switching = false
let wired = false
let sleepTicker: number | null = null
/**
 * True while Android's own player carries the surah (the app left or the phone locked; see
 * components/NativePlayback.tsx). The element here is held still, and its pausing is not news.
 */
let heldByNative = false
let volumeCanChange: boolean | null = null

function setState(patch: Partial<ListenState>) {
  state = { ...state, ...patch }
  stateListeners.forEach((listener) => listener())
}

function setProgress(next: ListenProgress) {
  if (next.position === progress.position && next.duration === progress.duration) return
  progress = next
  progressListeners.forEach((listener) => listener())
}

export function subscribeListen(listener: () => void): () => void {
  stateListeners.add(listener)
  return () => stateListeners.delete(listener)
}

export function getListenState(): ListenState {
  return state
}

export function getServerListenState(): ListenState {
  return IDLE
}

/** Position changes several times a second; only what shows it should listen. */
export function subscribeListenProgress(listener: () => void): () => void {
  progressListeners.add(listener)
  return () => progressListeners.delete(listener)
}

export function getListenProgress(): ListenProgress {
  return progress
}

export function getServerListenProgress(): ListenProgress {
  return NO_PROGRESS
}

function finite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

/* ------------------------------------------------------------------ volume */

/**
 * How loud the recitation plays against the nature sounds under it (0 to 1; the phone's own volume
 * still sets the overall level). Remembered on the phone. The sleep timer fades from it.
 */
const VOLUME_KEY = 'naba_listen_volume'
let volume = 1
let volumeRead = false
const volumeListeners = new Set<() => void>()

function readVolume(): number {
  if (volumeRead || typeof window === 'undefined') return volume
  volumeRead = true
  try {
    const saved = Number(localStorage.getItem(VOLUME_KEY))
    if (localStorage.getItem(VOLUME_KEY) !== null && saved >= 0 && saved <= 1) volume = saved
  } catch {
    // Full volume.
  }
  return volume
}

export function getListenVolume(): number {
  return readVolume()
}

export function subscribeListenVolume(listener: () => void): () => void {
  volumeListeners.add(listener)
  return () => volumeListeners.delete(listener)
}

export function setListenVolume(next: number): void {
  volume = Math.max(0, Math.min(1, next))
  volumeRead = true
  try {
    localStorage.setItem(VOLUME_KEY, String(volume))
  } catch {
    // For this visit only.
  }
  const el = peekListenAudio()
  // Not while the sleep timer is fading it out: the fade takes it from here.
  if (el && !state.sleep) restoreVolume(el)
  volumeListeners.forEach((listener) => listener())
}

/* ------------------------------------------------------------------ speed */

/** The speeds offered, in the order a tap steps through them. */
export const LISTEN_RATES = [1, 1.25, 1.5, 0.75] as const
const RATE_KEY = 'naba_listen_rate'
let rate: number = 1
let rateRead = false
const rateListeners = new Set<() => void>()

function readRate(): number {
  if (rateRead || typeof window === 'undefined') return rate
  rateRead = true
  try {
    const saved = Number(localStorage.getItem(RATE_KEY))
    if ((LISTEN_RATES as readonly number[]).includes(saved)) rate = saved
  } catch {
    // The usual speed.
  }
  return rate
}

/** How fast the recitation plays (1 is as recorded); remembered on the phone. */
export function getListenRate(): number {
  return readRate()
}

export function subscribeListenRate(listener: () => void): () => void {
  rateListeners.add(listener)
  return () => rateListeners.delete(listener)
}

/** On to the next speed (1 → 1.25 → 1.5 → 0.75 → 1). Returns the new one. */
export function cycleListenRate(): number {
  const list = LISTEN_RATES as readonly number[]
  rate = list[(list.indexOf(readRate()) + 1) % list.length]
  try {
    localStorage.setItem(RATE_KEY, String(rate))
  } catch {
    // For this visit only.
  }
  const el = peekListenAudio()
  if (el) applyRate(el)
  rateListeners.forEach((listener) => listener())
  return rate
}

/** A new recording starts at the browser's default speed, so the chosen one is put back each time. */
function applyRate(el: HTMLAudioElement) {
  const want = readRate()
  el.defaultPlaybackRate = want
  if (el.playbackRate !== want) el.playbackRate = want
}

function element(): HTMLAudioElement {
  const el = getListenAudio()
  if (wired) return el
  wired = true

  el.addEventListener('loadedmetadata', () => applyRate(el))
  el.addEventListener('play', () => {
    applyRate(el)
    if (!state.sleep) restoreVolume(el)
  })

  el.addEventListener('playing', () => {
    clearStallTimer()
    if (!state.surah || switching) return
    setState({ status: 'playing', error: null })
    reportPlayback('playing')
    reportPosition()
  })
  el.addEventListener('waiting', () => {
    if (state.surah && state.status === 'playing') setState({ status: 'loading' })
    watchForStall()
  })
  el.addEventListener('stalled', watchForStall)
  el.addEventListener('pause', () => {
    clearStallTimer()
    if (!state.surah || switching || el.ended || heldByNative) return
    saveLastListen(true)
    setState({ status: 'paused' })
    reportPlayback('paused')
    reportPosition()
  })
  el.addEventListener('timeupdate', () => {
    if (!state.surah || switching) return
    if (!el.paused && el.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) clearStallTimer()
    if (recoveries && el.currentTime - recoveredAt > RECOVERED_AFTER_S) recoveries = 0
    setProgress({ position: el.currentTime, duration: finite(el.duration) || progress.duration })
    saveLastListen()
    checkSleep()
  })
  el.addEventListener('durationchange', () => {
    if (!state.surah) return
    setProgress({ position: el.currentTime, duration: finite(el.duration) })
    reportPosition()
  })
  el.addEventListener('seeked', reportPosition)
  el.addEventListener('ended', () => void onEnded())
  el.addEventListener('error', () => {
    if (!state.surah || switching || !el.getAttribute('src')) return
    // A surah that never started is a file that cannot be played; one cut off midway is picked up again.
    if (progress.position > 0 || el.currentTime > 0) void recover()
    else setState({ status: 'paused', error: tr('This surah could not be played.') })
  })
  return el
}

function clearStallTimer() {
  if (stallTimer !== null) window.clearTimeout(stallTimer)
  stallTimer = null
}

/** Buffering: if nothing plays for a long while (and the person has not paused), load it again where it was. */
function watchForStall() {
  if (stallTimer !== null || !state.surah) return
  stallTimer = window.setTimeout(() => {
    stallTimer = null
    const el = peekListenAudio()
    if (!el || !state.surah || switching || el.paused || el.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return
    void recover()
  }, STALL_MS)
}

/** Resolves once there is a connection, or false after `ms` without one. */
function onlineWithin(ms: number): Promise<boolean> {
  if (typeof navigator === 'undefined' || navigator.onLine) return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      window.removeEventListener('online', back)
      window.clearTimeout(timer)
      resolve(ok)
    }
    const back = () => done(true)
    const timer = window.setTimeout(() => done(false), ms)
    window.addEventListener('online', back)
  })
}

/** The stream broke or stuck midway: load the surah again from where it was, a few times before giving up. */
async function recover(): Promise<void> {
  const { surah, reciterId } = state
  if (recovering || !surah || !reciterId) return
  if (recoveries >= RECOVERY_WAITS_MS.length) {
    recoveries = 0
    clearStallTimer()
    setState({ status: 'paused', error: tr('This surah could not be played.') })
    return
  }
  const el = peekListenAudio()
  const at = Math.max(0, (el && el.currentTime > 0 ? el.currentTime : progress.position) - 1)
  const mine = session
  recovering = true
  setState({ status: 'loading', error: null })
  const wait = RECOVERY_WAITS_MS[recoveries]
  recoveries += 1
  await new Promise((resolve) => window.setTimeout(resolve, wait))
  const online = await onlineWithin(OFFLINE_WAIT_MS)
  recovering = false
  // Paused, stopped or moved on to something else meanwhile.
  if (mine !== session || state.surah?.id !== surah.id || state.reciterId !== reciterId || state.status !== 'loading') return
  if (!online && !isSurahAudioDownloaded(reciterId, surah.id)) {
    setState({ status: 'paused', error: tr('You are offline, and this surah is not downloaded.') })
    return
  }
  recoveredAt = at
  await playSurah(surah, reciterId, at, { pickingUp: true })
}

function unload(el: HTMLAudioElement) {
  el.pause()
  el.removeAttribute('src')
  el.load()
  clearListenObjectUrl()
}

/**
 * Start a surah, optionally from a point in it (switching narration keeps your place).
 * `pickingUp` is the same surah loaded again after the stream broke: nothing else changes.
 */
export async function playSurah(
  surah: Chapter,
  reciterId: string,
  resumeAt = 0,
  { pickingUp = false }: { pickingUp?: boolean } = {}
): Promise<void> {
  clearStallTimer()
  if (!pickingUp) {
    recoveries = 0
    // A surah is listened to on its own: the nature sounds stop.
    stopNature()
  }
  const el = element()
  const mine = ++session
  switching = true
  setState({ surah, reciterId, status: 'loading', error: null })
  setProgress({ position: resumeAt, duration: pickingUp ? progress.duration : 0 })
  saveLastListen(true)
  if (!pickingUp) describe(surah, reciterId)

  const url = await getPlayableListenSurahAudioUrl(reciterId, surah.id)
  if (mine !== session) return
  if (!url) {
    switching = false
    unload(el)
    setState({ status: 'paused', error: tr('You are offline, and this surah is not downloaded.') })
    return
  }

  try {
    el.pause()
    clearListenObjectUrl()
    if (url.startsWith('blob:')) setListenObjectUrl(url)
    el.src = url
    restoreVolume(el)
    if (resumeAt > 0) el.currentTime = resumeAt
    await el.play()
    if (mine !== session) return
    if (resumeAt > 0 && Math.abs(el.currentTime - resumeAt) > 2) el.currentTime = resumeAt
    switching = false
    setState({ status: 'playing', error: null })
    reportPlayback('playing')
  } catch (err) {
    if (mine !== session) return
    switching = false
    if (isAbort(err)) {
      if (el.paused) setState({ status: 'paused' })
      return
    }
    // Picking up and the connection is still not back: try again, until the tries run out.
    if (pickingUp) {
      void recover()
      return
    }
    setState({ status: 'paused', error: tr('This surah could not be played.') })
  }
}

export function pause(): void {
  peekListenAudio()?.pause()
  // Waiting to pick up a broken stream: the element is already still, so say paused here.
  if (recovering && state.status === 'loading') setState({ status: 'paused' })
}

export function resume(): void {
  const el = peekListenAudio()
  const { surah, reciterId } = state
  if (!el || !surah || !reciterId) return
  // Nothing loaded (it failed, or the narration changed while paused): load it again where it was.
  if (!el.getAttribute('src')) {
    void playSurah(surah, reciterId, progress.position < progress.duration - 1 ? progress.position : 0)
    return
  }
  stopNature()
  restoreVolume(el)
  if (state.error) setState({ error: null })
  el.play().catch((err: unknown) => {
    if (isAbort(err)) return
    setState({ status: 'paused', error: tr('This surah could not be played.') })
  })
}

export function togglePlay(): void {
  if (!state.surah) return
  if (state.status === 'playing' || state.status === 'loading') pause()
  else resume()
}

export function seekTo(seconds: number): void {
  const el = peekListenAudio()
  if (!el || !state.surah) return
  // Unloaded while paused: remember the place, and resume() starts from it.
  if (!el.getAttribute('src')) {
    setProgress({ position: Math.max(0, seconds), duration: progress.duration })
    return
  }
  const duration = finite(el.duration) || progress.duration
  const next = Math.max(0, duration ? Math.min(duration - 0.25, seconds) : seconds)
  el.currentTime = next
  setProgress({ position: next, duration })
}

export function seekBy(seconds: number): void {
  const el = peekListenAudio()
  if (!el) return
  seekTo(el.currentTime + seconds)
}

/** Silence Listen entirely: no surah, no nature sounds, no sleep timer, nothing on the lock screen. */
export function stopListening(): void {
  stopNature()
  const el = peekListenAudio()
  // Nothing of Listen's is loaded: leave the lock screen to whoever is using it.
  if (!state.surah && !state.sleep && !el?.getAttribute('src')) return
  session++
  switching = false
  clearStallTimer()
  recoveries = 0
  if (el) {
    unload(el)
    restoreVolume(el)
  }
  stopSleepTicker()
  setNatureFade(1)
  state = IDLE
  stateListeners.forEach((listener) => listener())
  setProgress(NO_PROGRESS)
  clearLockScreen()
}

/** The same surah in another voice or narration, from the same place. */
export function changeReciter(reciterId: string): void {
  const { surah, status } = state
  if (!surah || state.reciterId === reciterId) return
  // The new reciter has not recorded this surah (a verified local qari with only a few): playing,
  // it moves on to the next surah they have, from its start; paused, nothing stays loaded.
  if (!hasSurah(getReciterById(reciterId), surah.id)) {
    const playing = status === 'playing' || status === 'loading'
    const el = peekListenAudio()
    if (el) unload(el)
    if (!playing) {
      session++
      switching = false
      setState({ surah: null, reciterId, status: 'idle', error: null })
      setProgress(NO_PROGRESS)
      clearLockScreen()
      return
    }
    setState({ reciterId, status: 'loading', error: null })
    void neighbour(surah.id, reciterId, 1).then((next) => {
      if (state.reciterId !== reciterId || state.surah?.id !== surah.id) return
      if (next) void playSurah(next, reciterId)
      else setState({ status: 'paused', error: tr('This surah could not be played.') })
    })
    return
  }
  if (status === 'playing' || status === 'loading') {
    void playSurah(surah, reciterId, progress.position)
    return
  }
  const el = peekListenAudio()
  if (el) unload(el)
  setState({ reciterId, error: null })
  describe(surah, reciterId)
}

async function neighbour(fromId: number, reciterId: string, step: 1 | -1): Promise<Chapter | null> {
  let chapters: Chapter[]
  try {
    chapters = await getChapters()
  } catch {
    return null
  }
  const online = typeof navigator === 'undefined' || navigator.onLine
  const reciter = getReciterById(reciterId)
  for (let i = 1; i < 114; i++) {
    const id = ((((fromId - 1 + step * i) % 114) + 114) % 114) + 1
    // A surah this reciter has not recorded is passed over.
    if (reciter && !hasSurah(reciter, id)) continue
    if (!online && !isSurahAudioDownloaded(reciterId, id)) continue
    const chapter = chapters.find((c) => c.id === id)
    if (chapter) return chapter
  }
  return null
}

/** The next or previous surah that can play right now. */
export async function playNeighbour(step: 1 | -1): Promise<void> {
  const { surah, reciterId } = state
  if (!surah || !reciterId) return
  const next = await neighbour(surah.id, reciterId, step)
  if (next && state.surah?.id === surah.id) void playSurah(next, reciterId)
}

async function onEnded(): Promise<void> {
  const { surah, reciterId, sleep } = state
  if (!surah || !reciterId || switching) return
  setProgress({ position: progress.duration, duration: progress.duration })

  // Asleep, with time left: carry on into the next surah.
  if (sleep && sleep.choice !== 'surah') {
    const next = await neighbour(surah.id, reciterId, 1)
    if (next && state.sleep && state.surah?.id === surah.id) {
      void playSurah(next, reciterId)
      return
    }
  }
  // "End of this surah" puts the nature sounds to sleep too; a timer with time left
  // keeps running for them.
  if (state.sleep?.choice === 'surah') {
    endSleep()
    pauseNature()
  } else if (state.sleep && !isNaturePlaying()) endSleep()
  setState({ status: 'paused' })
  reportPlayback('paused')
}

/* ----------------------------------------------------- last listened to */

export interface LastListen {
  reciterId: string
  surahId: number
  /** Seconds in; 0 once it had played to the end, so it starts again. */
  position: number
}

let lastSavedAt = 0

function saveLastListen(now = false): void {
  const { surah, reciterId } = state
  if (!surah || !reciterId) return
  if (!now && Date.now() - lastSavedAt < LAST_LISTEN_EVERY_MS) return
  lastSavedAt = Date.now()
  const { position, duration } = progress
  const last: LastListen = {
    reciterId,
    surahId: surah.id,
    position: duration && position > duration - 3 ? 0 : Math.floor(position),
  }
  try {
    localStorage.setItem(LAST_LISTEN_KEY, JSON.stringify(last))
  } catch {
    // Only a convenience.
  }
}

export function getLastListen(): LastListen | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_LISTEN_KEY) || 'null') as Partial<LastListen> | null
    if (!saved || typeof saved.reciterId !== 'string' || typeof saved.surahId !== 'number') return null
    return { reciterId: saved.reciterId, surahId: saved.surahId, position: Math.max(0, Number(saved.position) || 0) }
  } catch {
    return null
  }
}

/* ----------------------------------------------------------------- sleep */

export function lastSleepChoice(): SleepChoice {
  try {
    const raw = localStorage.getItem(SLEEP_CHOICE_KEY)
    const choice = raw === 'surah' ? 'surah' : Number(raw)
    return SLEEP_CHOICES.includes(choice as SleepChoice) ? (choice as SleepChoice) : 30
  } catch {
    return 30
  }
}

export function startSleep(choice: SleepChoice): void {
  try {
    localStorage.setItem(SLEEP_CHOICE_KEY, String(choice))
  } catch {
    // Only a memory of the last choice.
  }
  const el = peekListenAudio()
  if (el) restoreVolume(el)
  setNatureFade(1)
  const endsAt = choice === 'surah' ? null : Date.now() + choice * 60_000
  setState({ sleep: { choice, endsAt } })
  stopSleepTicker()
  // Timers are slowed on a locked phone, so playback's own updates (the
  // recitation's and the nature sounds') check too.
  if (endsAt !== null) {
    sleepTicker = window.setInterval(checkSleep, 1000)
    stopNatureTick = onNatureTick(checkSleep)
  }
}

export function endSleep(): void {
  stopSleepTicker()
  const el = peekListenAudio()
  if (el) restoreVolume(el)
  setNatureFade(1)
  if (state.sleep) setState({ sleep: null })
}

let stopNatureTick: (() => void) | null = null

function stopSleepTicker() {
  stopNatureTick?.()
  stopNatureTick = null
  if (sleepTicker === null) return
  window.clearInterval(sleepTicker)
  sleepTicker = null
}

function checkSleep(): void {
  const sleep = state.sleep
  // Android's player keeps the time while it plays.
  if (!sleep || sleep.endsAt === null || heldByNative) return
  const over = Date.now() - sleep.endsAt
  if (over < 0) return
  const el = peekListenAudio()
  const recitation = el && !el.paused && state.surah ? el : null
  const nature = isNaturePlaying()
  if (!recitation && !nature) {
    endSleep()
    return
  }
  if (over >= FADE_MS || (recitation && !canFade(recitation))) {
    recitation?.pause()
    pauseNature()
    endSleep()
    return
  }
  const left = Math.max(0, 1 - over / FADE_MS)
  if (recitation) recitation.volume = left * readVolume()
  setNatureFade(left)
}

/** iPhones keep media volume for the hardware buttons, so there the recitation simply stops. */
function canFade(el: HTMLAudioElement): boolean {
  if (volumeCanChange === null) {
    try {
      const before = el.volume
      el.volume = before === 1 ? 0.99 : 1
      volumeCanChange = el.volume !== before
      el.volume = before
    } catch {
      volumeCanChange = false
    }
  }
  return volumeCanChange
}

function restoreVolume(el: HTMLAudioElement) {
  try {
    const want = readVolume()
    if (el.volume !== want) el.volume = want
  } catch {
    // Read-only here; nothing was faded.
  }
}

export function sleepChoiceLabel(choice: SleepChoice): string {
  if (choice === 'surah') return tr('End of this surah')
  return choice === 60 ? tr('1 hour') : tr('{choice} minutes', { choice })
}

/** How long until sleep mode stops the recitation, or null if that is not known yet. */
export function sleepMsLeft(sleep: ListenSleep, now: number, at: ListenProgress): number | null {
  if (sleep.endsAt !== null) return Math.max(0, sleep.endsAt - now)
  if (!at.duration) return null
  return Math.max(0, (at.duration - at.position) * 1000)
}

/** "28 min", "1 h 12 min" */
export function formatMinutesLeft(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return tr('{minutes} min', { minutes })
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? tr('{hours} h {rest} min', { hours, rest }) : tr('{hours} h', { hours })
}

/** "4:05", "1:53:38" */
export function formatClock(seconds: number): string {
  const total = Math.floor(Number.isFinite(seconds) && seconds > 0 ? seconds : 0)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/* ----------------------------------------------------------- lock screen */

function hasMediaSession(): boolean {
  return typeof navigator !== 'undefined' && 'mediaSession' in navigator
}

function describe(surah: Chapter, reciterId: string) {
  if (!hasMediaSession()) return
  const reciter = getReciterById(reciterId)
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: surah.englishName,
      artist: reciter.name,
      album: APP_NAME,
      artwork: [
        ...(reciter.photoUrl ? [{ src: reciter.photoUrl, sizes: '512x512', type: 'image/jpeg' }] : []),
        { src: '/icons/icon-512', sizes: '512x512', type: 'image/png' },
      ],
    })
  } catch {
    // Lock-screen details are a nicety.
  }
  yieldLockScreen()
  const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
    ['play', () => resume()],
    ['pause', () => pause()],
    ['stop', () => stopListening()],
    ['seekbackward', (details) => seekBy(-(details.seekOffset ?? SKIP_SECONDS))],
    ['seekforward', (details) => seekBy(details.seekOffset ?? SKIP_SECONDS)],
    ['seekto', (details) => {
      if (typeof details.seekTime === 'number') seekTo(details.seekTime)
    }],
    ['previoustrack', () => void playNeighbour(-1)],
    ['nexttrack', () => void playNeighbour(1)],
  ]
  for (const [action, handler] of handlers) {
    try {
      navigator.mediaSession.setActionHandler(action, handler)
    } catch {
      // This browser does not offer that control.
    }
  }
}

function clearLockScreen() {
  if (!hasMediaSession()) return
  try {
    navigator.mediaSession.metadata = null
    navigator.mediaSession.playbackState = 'none'
  } catch {
    // Nothing was shown.
  }
  for (const action of ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack'] as MediaSessionAction[]) {
    try {
      navigator.mediaSession.setActionHandler(action, null)
    } catch {
      // Not offered here.
    }
  }
  // Nature sounds still playing take the lock screen back.
  claimLockScreen()
}

function reportPlayback(value: MediaSessionPlaybackState) {
  if (!hasMediaSession()) return
  try {
    navigator.mediaSession.playbackState = value
  } catch {
    // Not offered here.
  }
}

function reportPosition() {
  const el = peekListenAudio()
  if (!el || !hasMediaSession() || !state.surah) return
  const duration = finite(el.duration)
  if (!duration) return
  try {
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: el.playbackRate || 1,
      position: Math.min(el.currentTime, duration),
    })
  } catch {
    // Not offered here.
  }
}

/* ------------------------------------------------ Android's own player */

export interface NativeSurahPlan {
  items: { surahId: number; url: string; title: string; artist: string; artwork?: string }[]
  index: number
  positionMs: number
  playing: boolean
  rate: number
  volume: number
  /** On into the next surah at the end, as here while a sleep timer runs. */
  autoNext: boolean
}

/**
 * What Android's player needs to carry on from here: this reciter's surahs in order, which one is
 * playing and where. Null when it should stay here: nothing playing, or a downloaded copy playing
 * (Android's player streams, and offline there is nothing to stream).
 */
export async function nativeSurahPlan(): Promise<NativeSurahPlan | null> {
  const { surah, reciterId, status } = state
  const el = peekListenAudio()
  if (!surah || !reciterId || !el || (status !== 'playing' && status !== 'loading')) return null
  const src = el.getAttribute('src') ?? ''
  if (!src || src.startsWith('blob:')) return null
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null
  let chapters: Chapter[]
  try {
    chapters = await getChapters()
  } catch {
    return null
  }
  const reciter = getReciterById(reciterId)
  const artwork = reciter.photoUrl ? new URL(reciter.photoUrl, window.location.origin).toString() : undefined
  const items = chapters
    .filter((c) => hasSurah(reciter, c.id))
    .map((c) => ({ surahId: c.id, url: listenSurahAudioUrl(reciter, c.id), title: c.englishName, artist: reciter.name, artwork }))
  const index = items.findIndex((item) => item.surahId === surah.id)
  if (index < 0) return null
  return {
    items,
    index,
    positionMs: Math.round((el.currentTime || progress.position) * 1000),
    playing: true,
    rate: readRate(),
    volume: readVolume(),
    autoNext: Boolean(state.sleep && state.sleep.choice !== 'surah'),
  }
}

/** Android's player has started: the element here goes still, with nothing else changing. */
export function holdForNative(): void {
  heldByNative = true
  clearStallTimer()
  peekListenAudio()?.pause()
}

/** Marked held before the handover, so the pause that the audio focus moving causes is not news either. */
export function markHeldByNative(held: boolean): void {
  heldByNative = held
}

export interface NativeSurahResult {
  surahId: number
  positionMs: number
  playing: boolean
  ended: boolean
}

/** Back from Android's player as the app opens: the surah it got to, where, playing or not. */
export async function resumeFromNative(result: NativeSurahResult | null, sleepDone: boolean): Promise<void> {
  heldByNative = false
  const { reciterId } = state
  if (sleepDone) endSleep()
  if (!result || !reciterId) return
  let chapter = state.surah
  if (!chapter || chapter.id !== result.surahId) {
    try {
      chapter = (await getChapters()).find((c) => c.id === result.surahId) ?? null
    } catch {
      chapter = null
    }
  }
  if (!chapter) return
  const at = result.ended ? 0 : result.positionMs / 1000
  if (result.playing) {
    const el = peekListenAudio()
    // The same surah still loaded here: on from the new place, with nothing to load again.
    if (el && state.surah?.id === chapter.id && el.getAttribute('src')) {
      el.currentTime = at
      setProgress({ position: at, duration: progress.duration })
      resume()
      return
    }
    void playSurah(chapter, reciterId, at)
    return
  }
  // Paused there (or the sleep timer stopped it): shown paused at that place, loaded when played.
  const el = peekListenAudio()
  const same = state.surah?.id === chapter.id
  if (el && !same) unload(el)
  else if (el && el.getAttribute('src')) el.currentTime = at
  if (!same) describe(chapter, reciterId)
  setState({ surah: chapter, status: 'paused', error: null })
  setProgress({ position: at, duration: same ? progress.duration : 0 })
  saveLastListen(true)
  reportPlayback('paused')
}
