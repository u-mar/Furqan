'use client'

import { useEffect } from 'react'
import {
  getListenProgress,
  getListenRate,
  getListenState,
  holdForNative,
  markHeldByNative,
  nativeSurahPlan,
  playNeighbour,
  resumeFromNative,
  seekTo,
  stopListening,
  subscribeListen,
  togglePlay,
  type NativeSurahPlan,
  type NativeSurahResult,
} from '@/lib/listen-player'
import {
  getNatureState,
  holdNatureForNative,
  nativeNaturePlan,
  natureName,
  resumeNatureFromNative,
  stopNature,
  subscribeNature,
  toggleNature,
} from '@/lib/nature-sounds'
import { getReciterById } from '@/lib/reciters'
import { tr } from '@/lib/i18n-core'

interface TakeBack {
  handedOff: boolean
  surah?: NativeSurahResult
  nature?: { playing: boolean }
  sleepDone?: boolean
}

interface NabaPlayback {
  show: (options: {
    title: string
    text: string
    playing: boolean
    pauseLabel: string
    playLabel: string
    stopLabel: string
    nextLabel: string
    previousLabel: string
    channelName: string
    positionMs: number
    durationMs: number
    rate: number
    artwork?: string
    canSkip: boolean
  }) => Promise<void>
  hide: () => Promise<void>
  handoff: (plan: {
    at: number
    surah?: NativeSurahPlan
    nature?: ReturnType<typeof nativeNaturePlan>
    sleep?: { endsAt: number; endOfSurah: boolean }
  }) => Promise<void>
  takeBack: () => Promise<TakeBack>
  addListener: (
    event: 'action',
    handler: (data: { action: 'toggle' | 'stop' | 'next' | 'previous' | 'seek' | 'started'; positionMs?: number }) => void
  ) => Promise<{ remove: () => void }>
}

/** What the "Now playing" notification and the lock screen show, or null when nothing of Listen's is on. */
function nowPlaying(): { title: string; text: string; playing: boolean; artwork?: string; canSkip: boolean } | null {
  const listen = getListenState()
  if (listen.surah && listen.reciterId) {
    const reciter = getReciterById(listen.reciterId)
    return {
      title: listen.surah.englishName,
      text: reciter.name,
      playing: listen.status === 'playing' || listen.status === 'loading',
      artwork: reciter.photoUrl ? new URL(reciter.photoUrl, window.location.origin).toString() : undefined,
      canSkip: true,
    }
  }
  const nature = getNatureState()
  if (nature.live && nature.sounds.length) {
    return { title: nature.sounds.map(natureName).join(' · '), text: tr('Nature mode'), playing: nature.playing, canSkip: false }
  }
  return null
}

/**
 * In the Play Store app, keeps a recitation (Listen) or the nature sounds playing with the phone
 * locked or the app left, through Android's "Now playing" service
 * (android/…/NabaPlaybackService.java), with the player on the lock screen.
 *
 * While the app is open the page plays and the service only shows it. As the app is left (or the
 * phone locked) the page hands the playing to Android's own player, which carries on from the same
 * place: a page in the background gets too little of the processor to keep its audio steady, and
 * crackles. As the app opens again the page takes it back from where it got to.
 *
 * Qari and Read stop when the app is left, so they are not in it. On the website it does nothing.
 */
export default function NativePlayback() {
  useEffect(() => {
    const capacitor = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    if (!capacitor?.isNativePlatform?.()) return
    let cancelled = false
    const cleanups: Array<() => void> = []
    void import('@capacitor/core').then(({ registerPlugin }) => {
      if (cancelled) return
      const playback = registerPlugin<NabaPlayback>('NabaPlayback')
      // Only ever started by playing something, never by a paused surah merely restored.
      let shown = ''
      let started = false
      // An app built before the service existed has no such plugin: then nothing more is asked of it.
      let missing = false
      // Android's player has it now (the app is in the background); the page's own state is held.
      let handedOff = false
      // An app built before the handover existed plays on in the page, as before.
      let noHandoff = false

      const sync = () => {
        if (missing || handedOff) return
        const now = nowPlaying()
        if (!now) {
          if (started) void playback.hide().catch(() => {})
          started = false
          shown = ''
          return
        }
        if (!started && !now.playing) return
        const progress = getListenState().surah ? getListenProgress() : { position: 0, duration: 0 }
        const options = {
          ...now,
          pauseLabel: tr('Pause'),
          playLabel: tr('Play'),
          stopLabel: tr('Stop'),
          nextLabel: tr('Next'),
          previousLabel: tr('Previous'),
          channelName: tr('Now playing'),
          positionMs: Math.round(progress.position * 1000),
          durationMs: Math.round(progress.duration * 1000),
          rate: getListenState().surah ? getListenRate() : 1,
        }
        const key = JSON.stringify({ ...options, positionMs: Math.round(options.positionMs / 5000) })
        if (key === shown) return
        shown = key
        started = true
        void playback.show(options).catch((err: unknown) => {
          // Refused (Android does not let a service start from the background): tried again on the next change.
          started = false
          shown = ''
          if ((err as { code?: string } | null)?.code === 'UNIMPLEMENTED') missing = true
        })
      }

      /** The app is being left: Android's player takes over from here, if there is something to carry on. */
      const handOff = async () => {
        if (missing || noHandoff || handedOff || !started) return
        const surah = await nativeSurahPlan()
        const nature = nativeNaturePlan()
        if (!surah && !nature) return
        // Came back before the plan was ready.
        if (document.visibilityState === 'visible') return
        const sleep = getListenState().sleep
        handedOff = true
        // The audio focus moving to Android's player pauses the page's audio; that is not the person pausing.
        markHeldByNative(true)
        try {
          await playback.handoff({
            at: Date.now(),
            ...(surah ? { surah } : {}),
            ...(nature ? { nature } : {}),
            ...(sleep ? { sleep: { endsAt: sleep.endsAt ?? 0, endOfSurah: sleep.choice === 'surah' } } : {}),
          })
        } catch (err) {
          handedOff = false
          markHeldByNative(false)
          if ((err as { code?: string } | null)?.code === 'UNIMPLEMENTED') noHandoff = true
        }
      }

      /** The app is open again: the page plays on from where Android's player got to. */
      const takeBack = async () => {
        if (!handedOff) return
        handedOff = false
        let result: TakeBack = { handedOff: false }
        try {
          result = await playback.takeBack()
        } catch {
          // Gone (stopped from the notification meanwhile): the page stays as it was held.
        }
        if (result.handedOff) {
          await resumeFromNative(result.surah ?? null, Boolean(result.sleepDone))
          if (result.nature) resumeNatureFromNative(result.nature.playing)
        } else {
          markHeldByNative(false)
        }
        shown = ''
        sync()
      }

      const onVisibility = () => {
        if (document.visibilityState === 'hidden') void handOff()
        else void takeBack()
      }
      document.addEventListener('visibilitychange', onVisibility)
      cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility))

      void playback
        .addListener('action', ({ action, positionMs }) => {
          if (action === 'started') {
            // Android's player is playing: the page goes still, so the two never play at once.
            if (!handedOff) return
            holdForNative()
            holdNatureForNative()
            return
          }
          const listening = Boolean(getListenState().surah)
          if (action === 'stop') {
            handedOff = false
            markHeldByNative(false)
            if (listening) stopListening()
            else stopNature()
            return
          }
          if (action === 'next' || action === 'previous') {
            if (listening) void playNeighbour(action === 'next' ? 1 : -1)
            return
          }
          if (action === 'seek') {
            if (listening && typeof positionMs === 'number') seekTo(positionMs / 1000)
            return
          }
          if (listening) togglePlay()
          else toggleNature()
        })
        .then((handle) => {
          if (cancelled) handle.remove()
          else cleanups.push(() => handle.remove())
        })
        .catch(() => {
          missing = true
        })
      cleanups.push(subscribeListen(sync), subscribeNature(sync))
      sync()
    })
    return () => {
      cancelled = true
      cleanups.forEach((cleanup) => cleanup())
    }
  }, [])

  return null
}
