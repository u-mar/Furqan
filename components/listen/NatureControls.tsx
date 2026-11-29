'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  AudioWaveform,
  Bird,
  Bug,
  CloudDrizzle,
  CloudLightning,
  CloudRain,
  CloudRainWind,
  Cloudy,
  Droplets,
  Flame,
  House,
  Leaf,
  type LucideIcon,
  MoonStar,
  Mountain,
  Pause,
  Play,
  Trees,
  Volume1,
  Volume2,
  Waves,
  Wind,
  X,
  Zap,
} from 'lucide-react'
import { SleepLeft, SleepPanel } from '@/components/listen/SleepControls'
import SettingsSheet from '@/components/settings/SettingsSheet'
import { useListenState } from '@/hooks/useListen'
import { BOTTOM_NAV_HEIGHT_REM, BOTTOM_NAV_RAISE_REM } from '@/lib/bottom-nav'
import { tapFeedback } from '@/lib/haptics'
import {
  NATURE_GROUPS,
  NATURE_SOUNDS,
  getNatureOffline,
  getNatureState,
  getServerNatureOffline,
  getServerNatureState,
  natureName,
  AHEAD_NATURE_IDS,
  saveAheadNatureSounds,
  setNatureVolume,
  stopNature,
  subscribeNature,
  subscribeNatureOffline,
  toggleNature,
  toggleNatureSound,
  type NatureId,
} from '@/lib/nature-sounds'
import { useT } from '@/lib/i18n'

const ICONS: Record<NatureId, LucideIcon> = {
  rain: CloudRain,
  'light-rain': CloudDrizzle,
  roof: House,
  'rain-window': CloudRainWind,
  thunderstorm: CloudLightning,
  thunder: Cloudy,
  thunderclap: Zap,
  waves: Waves,
  stream: Mountain,
  waterfall: Droplets,
  birds: Bird,
  forest: Trees,
  wind: Wind,
  night: MoonStar,
  crickets: Bug,
  fire: Flame,
  'brown-noise': AudioWaveform,
}

export function useNature() {
  return useSyncExternalStore(subscribeNature, getNatureState, getServerNatureState)
}

function useNatureOffline() {
  return useSyncExternalStore(subscribeNatureOffline, getNatureOffline, getServerNatureOffline)
}

/** "Nature mode" at the top of Listen: the words while quiet, the sound playing (and any sleep time) once on. */
export function NatureButton({ onOpen }: { onOpen: (tab?: NatureTab) => void }) {
  const t = useT()
  const { sounds, playing } = useNature()
  const { sleep } = useListenState()
  const open = (tab?: NatureTab) => {
    tapFeedback()
    onOpen(tab)
  }

  if (playing && sounds.length) {
    const Icon = ICONS[sounds[sounds.length - 1]]
    return (
      <button
        type="button"
        onClick={() => open('nature')}
        aria-label={t('Nature mode is on')}
        className="nature-accent fx-pop-in fx-press ed-focus flex h-[42px] min-w-0 shrink-0 items-center gap-[7px] rounded-full bg-[var(--home-card-bg)] pl-3 pr-3.5 text-[0.84375rem] font-semibold tabular-nums text-[var(--home-sage-deep)] shadow-[var(--home-lift-sm)]"
      >
        <Icon className="h-4 w-4 shrink-0 text-[var(--home-sage)]" strokeWidth={2} />
        <span className="max-w-[7.5rem] truncate">
          {natureName(sounds[sounds.length - 1])}
          {sounds.length > 1 ? ` +${sounds.length - 1}` : ''}
        </span>
        {sleep ? (
          <span className="font-medium text-[var(--home-muted)]">
            · <SleepLeft fallback={t('On')} />
          </span>
        ) : null}
      </button>
    )
  }

  if (sleep) {
    return (
      <button
        type="button"
        onClick={() => open('sleep')}
        aria-label={t('Sleep mode is on')}
        className="nature-accent fx-pop-in fx-press ed-focus flex h-[42px] shrink-0 items-center gap-1 rounded-full bg-[var(--home-card-bg)] px-4 text-[0.84375rem] font-semibold tabular-nums text-[var(--home-sage-deep)] shadow-[var(--home-lift-sm)]"
      >
        {t('Sleep')}
        <span className="font-medium text-[var(--home-muted)]">
          · <SleepLeft fallback={t('On')} />
        </span>
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={() => open()}
      className="fx-press ed-focus flex h-[42px] shrink-0 items-center rounded-full bg-[var(--home-card-bg)] px-4 text-[0.84375rem] font-semibold text-[var(--home-heading)] shadow-[var(--home-lift-sm)]"
    >
      {t('Nature mode')}
    </button>
  )
}

/**
 * Nature mode in the middle of Now playing's header: a leaf and its name while
 * quiet, the sound playing (and how many more) once one is on.
 */
export function NatureChip({ onOpen }: { onOpen: () => void }) {
  const t = useT()
  const { sounds, playing } = useNature()
  const live = playing && sounds.length > 0
  const latest = sounds[sounds.length - 1]
  const Icon = live && latest ? ICONS[latest] : Leaf
  return (
    <button
      type="button"
      onClick={() => {
        tapFeedback()
        onOpen()
      }}
      aria-label={live ? t('Nature mode is on') : t('Nature mode')}
      className="nature-accent fx-press ed-focus flex h-[42px] min-w-0 max-w-[11rem] items-center gap-2 rounded-full bg-[var(--home-card-bg)] px-3.5 text-[0.84375rem] font-semibold shadow-[var(--home-lift-sm)]"
    >
      <Icon className={`h-4 w-4 shrink-0 ${live ? 'text-[var(--home-sage)]' : 'text-[var(--home-heading)]'}`} strokeWidth={2} aria-hidden />
      <span className={`truncate ${live ? 'text-[var(--home-sage-dark)]' : 'text-[var(--home-heading)]'}`}>
        {live && latest ? `${natureName(latest)}${sounds.length > 1 ? ` +${sounds.length - 1}` : ''}` : t('Nature mode')}
      </span>
    </button>
  )
}

export type NatureTab = 'nature' | 'sleep'

/** Nature mode: the sounds (up to three at once) and how loud, with Sleep mode in the tab beside them. */
export function NatureSheet({ open, onClose, tab: initialTab = 'nature' }: { open: boolean; onClose: () => void; tab?: NatureTab }) {
  const t = useT()
  const [tab, setTab] = useState<NatureTab>(initialTab)
  // Each time it opens, on the tab it was opened for.
  const [seen, setSeen] = useState({ open, initialTab })
  if (seen.open !== open || seen.initialTab !== initialTab) {
    setSeen({ open, initialTab })
    if (open) setTab(initialTab)
  }
  const { sounds, playing, volume } = useNature()
  const { saved, saving, online } = useNatureOffline()
  const { sleep } = useListenState()
  const percent = Math.round(volume * 100)

  // The sounds most played (lib/nature-sounds.ts, `ahead`: about 12 MB) kept on the phone the first time
  // this opens with a connection, so they then work offline with nothing to do; every other sound is
  // kept the first time it plays. Not while the phone asks to save data.
  const aheadSaved = AHEAD_NATURE_IDS.every((id) => saved.has(id))
  useEffect(() => {
    if (!open || !online || aheadSaved || saving !== null) return
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
    if (connection?.saveData) return
    void saveAheadNatureSounds()
  }, [open, online, aheadSaved, saving])
  const on = sounds.length > 0
  const latest = sounds[sounds.length - 1]
  const StatusIcon = on && latest ? ICONS[latest] : Leaf

  return (
    <SettingsSheet
      open={open}
      title={t('Nature mode')}
      onClose={onClose}
      panelClassName="nature-sheet"
    >
      <div role="tablist" aria-label={t('Nature mode')} className="ed-seg mb-2.5 grid-cols-2">
        {(['nature', 'sleep'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-pressed={tab === id}
            onClick={() => {
              tapFeedback()
              setTab(id)
            }}
            className="ed-seg__item ed-focus flex h-8 items-center justify-center gap-1.5 px-4 text-[0.75rem] font-semibold"
          >
            {id === 'nature' ? t('Nature') : t('Sleep')}
            {id === 'nature' && on && playing ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--home-sage)]" aria-hidden /> : null}
            {id === 'sleep' && sleep ? (
              <span className="font-medium tabular-nums opacity-70">
                <SleepLeft fallback={t('On')} />
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {tab === 'sleep' ? (
        <SleepPanel hint={false} />
      ) : (
        <div className="nature-accent">
          {/* What is playing now, large, with pause and the way to turn it all off beside it (as in Sleep mode). */}
          <div className="sleep-status" data-on={on && playing ? 'true' : 'false'}>
            <span className="sleep-status__moon" aria-hidden>
              <StatusIcon className="h-[18px] w-[18px]" strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[0.9375rem] font-semibold leading-tight text-[var(--home-heading)]">
                {on ? sounds.map(natureName).join(' · ') : t('Off')}
              </span>
              <span className="block text-[0.6875rem] text-[var(--home-muted)]">
                {on ? (playing ? t('Playing') : t('Paused')) : t('Choose up to three sounds')}
              </span>
            </span>
            {on ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    tapFeedback()
                    toggleNature()
                  }}
                  aria-label={playing ? t('Pause') : t('Play')}
                  className="fx-press ed-focus flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--home-heading)_10%,transparent)] text-[var(--home-heading)]"
                >
                  {playing ? (
                    <Pause className="h-[14px] w-[14px] fill-current" strokeWidth={1.9} />
                  ) : (
                    <Play className="ml-0.5 h-[14px] w-[14px] fill-current" strokeWidth={1.9} />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    tapFeedback()
                    stopNature()
                  }}
                  aria-label={t('Turn off')}
                  className="fx-press ed-focus flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--home-heading)_10%,transparent)] text-[var(--home-heading)]"
                >
                  <X className="h-[15px] w-[15px]" strokeWidth={2.2} />
                </button>
              </>
            ) : null}
          </div>

          {/* The sounds, as Sleep mode's choices, under their headings: a tap adds one to the mix, or takes it out. */}
          <div className="mt-1">
            {NATURE_GROUPS.map((group) => {
              const members = NATURE_SOUNDS.filter((sound) => sound.group === group.id)
              if (!members.length) return null
              return (
                <section key={group.id} className="mt-2.5" aria-label={t(group.name)}>
                  <h3 className="mx-1 mb-1 text-[0.625rem] font-semibold text-[var(--home-muted)]">{t(group.name)}</h3>
                  <div className="grid grid-cols-4 gap-1.5">
                    {members.map((sound) => {
                      const Icon = ICONS[sound.id]
                      const chosen = sounds.includes(sound.id)
                      return (
                        <button
                          key={sound.id}
                          type="button"
                          role="checkbox"
                          aria-checked={chosen}
                          onClick={() => {
                            tapFeedback()
                            toggleNatureSound(sound.id)
                          }}
                          // Offline, a sound never kept cannot play: shown faded (a tap says why).
                          className={`sleep-chip nature-chip ed-focus${!online && !saved.has(sound.id) ? ' nature-chip--away' : ''}`}
                        >
                          <Icon className="h-[15px] w-[15px]" strokeWidth={1.8} aria-hidden />
                          <span className="mt-0.5 line-clamp-2 px-1 text-center text-[0.5625rem] font-semibold leading-tight">
                            {natureName(sound.id)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>

          {on ? (
            // Left to right in Arabic too: the slider's fill is drawn from the left.
            <div dir="ltr" className="sleep-status mt-2.5 !py-2.5">
              <Volume1 className="h-4 w-4 shrink-0 text-[var(--home-muted)]" strokeWidth={1.9} aria-hidden />
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={percent}
                onChange={(e) => setNatureVolume(Number(e.target.value) / 100)}
                aria-label={t('Volume')}
                className="listen-seek min-w-0 flex-1"
                style={{ ['--fill' as string]: `${percent}%` }}
              />
              <Volume2 className="h-4 w-4 shrink-0 text-[var(--home-muted)]" strokeWidth={1.9} aria-hidden />
            </div>
          ) : null}

          {saving !== null ? (
            <p className="mx-1 mt-2.5 text-[0.75rem] tabular-nums text-[var(--home-muted)]">
              {t('Saving the sounds for offline · {percent}%', { percent: saving })}
            </p>
          ) : null}

        </div>
      )}
    </SettingsSheet>
  )
}

/** Docked just above the bottom tab bar, where Listen's own player sits. */
const DOCK_BOTTOM = `calc(${BOTTOM_NAV_HEIGHT_REM + BOTTOM_NAV_RAISE_REM}rem + env(safe-area-inset-bottom) + 0.5rem)`

/**
 * Listen's player for the nature sounds once they have started, so they can be
 * paused or stopped. Tapping it opens Nature mode.
 */
export function NatureDock({ onOpen }: { onOpen: () => void }) {
  const t = useT()
  const { sounds, playing, live } = useNature()
  const { sleep } = useListenState()
  const showing = live && sounds.length > 0

  // Listen leaves room for it, and messages sit above it.
  useEffect(() => {
    if (!showing) return
    const root = document.documentElement.style
    root.setProperty('--listen-dock', '4.75rem')
    root.setProperty('--toast-lift', '9.5rem')
    return () => {
      root.removeProperty('--listen-dock')
      root.removeProperty('--toast-lift')
    }
  }, [showing])

  if (!showing) return null

  return (
    <div className="listen-mini nature-accent fixed inset-x-0 z-40 px-3" style={{ bottom: DOCK_BOTTOM }}>
      <div className="listen-float mx-auto flex max-w-lg items-center gap-1.5 rounded-[20px] py-2 pl-2.5 pr-2">
        <button
          type="button"
          onClick={() => {
            tapFeedback()
            onOpen()
          }}
          aria-label={t('Open Nature mode')}
          className="ed-focus flex min-w-0 flex-1 items-center gap-2.5 rounded-xl text-left"
        >
          <span className="min-w-0 flex-1 pl-1.5 pr-1">
            <span className="block truncate text-[0.9375rem] font-semibold text-[var(--home-heading)]">
              {sounds.map(natureName).join(' · ')}
            </span>
            <span className="block truncate text-[0.78125rem] tabular-nums text-[var(--home-muted)]">
              {sleep ? <SleepLeft prefix={t('Stops in ')} fallback={t('Stops at the end of this surah')} /> : t('Nature mode')}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            tapFeedback()
            toggleNature()
          }}
          aria-label={playing ? t('Pause') : t('Play')}
          className="ed-ink ed-focus fx-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full"
        >
          {playing ? (
            <Pause className="h-4 w-4 fill-current" strokeWidth={0} />
          ) : (
            <Play className="ml-0.5 h-4 w-4 fill-current" strokeWidth={0} />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            tapFeedback()
            stopNature()
          }}
          aria-label={t('Stop nature sounds')}
          className="ed-focus fx-press flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--home-muted)]"
        >
          <X className="h-[19px] w-[19px]" strokeWidth={2} />
        </button>
      </div>
    </div>
  )
}
