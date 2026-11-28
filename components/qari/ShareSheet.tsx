'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Ban,
  ChevronRight,
  Download,
  Film,
  Flag,
  Globe,
  Check,
  Image as ImageIcon,
  Languages,
  LayoutGrid,
  LayoutList,
  Link2,
  Lock,
  Music2,
  Pencil,
  RotateCcw,
  Send,
  Share2,
  Trash2,
  X,
} from 'lucide-react'
import { shareVerseBlob } from '@/lib/verse-image'
import { prefetchRecitationAudio, type Recitation } from '@/lib/qari'
import {
  canMakeVideo,
  canMixBackground,
  canShareMedia,
  copyText,
  DEFAULT_VIDEO_OPTIONS,
  downloadReadyVideo,
  loadVideoOptions,
  makeRecitationAudio,
  makeRecitationVideo,
  recitationLink,
  saveMedia,
  saveMixClips,
  saveVideoOptions,
  saveVideoQuality,
  shareMedia,
  ShareCancelled,
  FEATURED_VIDEO_BACKGROUND_IDS,
  VIDEO_BACKGROUND_GROUPS,
  VIDEO_BACKGROUNDS,
  VIDEO_QUALITIES,
  VIDEO_QUALITY_ORDER,
  videoSizeMb,
  type ShareKind,
  type ShareMedia,
  type VideoOptions,
} from '@/lib/qari-share-media'
import BackgroundGallery from '@/components/share/BackgroundGallery'
import Switch from '@/components/qari/Switch'
import { successFeedback, tapFeedback } from '@/lib/haptics'
import { cn } from '@/lib/cn'
import { tr, useT } from '@/lib/i18n'
import { useCloseOnBack } from '@/lib/native-back'
import { useAppSettings } from '@/hooks/useAppSettings'
import { useQariTextMode } from '@/lib/qari-text-mode'
import { setAppSettings } from '@/lib/app-settings'
import { DEFAULT_TRANSLATION_EDITION, TRANSLATION_LANGUAGES, translationLanguageLabel } from '@/lib/translations'
import type { ComponentType } from 'react'
import WhatsAppIcon from '@/components/icons/WhatsAppIcon'

type Stage =
  | { name: 'choose' }
  | { name: 'customize' }
  /** The ⋯ sheet's own steps: how sharp to save the video, and which language the translation is in. */
  | { name: 'download' }
  | { name: 'language' }
  | { name: 'working'; kind: ShareKind; progress: number }
  | { name: 'ready'; media: ShareMedia }
  | { name: 'error'; kind: ShareKind; message: string }

/** What else the full-screen view's ⋯ sheet offers, under the ways to share. */
export interface MoreActions {
  isOwner: boolean
  isPrivate: boolean
  onEditTitle?: () => void
  onTogglePrivacy?: () => void
  onChangeBackground?: () => void
  onDelete: () => void
  onReport: () => void
  blockUsername?: string
  onBlock?: () => void
  /** Qari's list of recitations to listen to, instead of this full-screen view. */
  onShowList?: () => void
}

interface ShareSheetProps {
  recitation: Recitation
  open: boolean
  onClose: () => void
  onNotice?: (message: string) => void
  /**
   * The full-screen video view's ⋯ sheet: where to share it in one row (WhatsApp,
   * Telegram, the link, the phone's own list), and what else can be done with it in
   * the next (save the video, and `actions`: report, block, or the owner's own).
   */
  videoView?: boolean
  actions?: MoreActions
}

/**
 * Share as a video (the one that travels: TikTok, Reels, Status, carrying the
 * app's name) or as audio, or just the link.
 *
 * Making the file and sharing it are two taps on purpose — a phone only opens
 * its share sheet inside a fresh tap, and making a video takes a few seconds.
 */
export default function ShareSheet({ recitation, open, onClose, onNotice, videoView = false, actions }: ShareSheetProps) {
  const t = useT()
  useCloseOnBack(open, onClose)
  const [stage, setStage] = useState<Stage>({ name: 'choose' })
  // Blocking and deleting ask for a second tap.
  const [confirming, setConfirming] = useState<'block' | 'delete' | null>(null)
  const [videoOptions, setVideoOptions] = useState<VideoOptions>(DEFAULT_VIDEO_OPTIONS)
  const abortRef = useRef<AbortController | null>(null)
  const videoPossible = useMemo(() => (open ? canMakeVideo() : true), [open])
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  // In English there is one video, made ahead of time in the cloud in full HD: nothing to choose.
  const settings = useAppSettings()
  const textMode = useQariTextMode()
  const english = settings.translationLanguage === 'en'
  const readyVideoUrl =
    english &&
    settings.translationEditionId === DEFAULT_TRANSLATION_EDITION.en &&
    textMode === 'both' &&
    !videoOptions.mix &&
    videoOptions.backgroundId === (recitation.background || 'black')
      ? recitation.videoUrl || null
      : null

  useEffect(() => {
    if (!open) return
    setStage({ name: 'choose' })
    setConfirming(null)
    // A recitation posted on a background is shared on it too.
    const saved = loadVideoOptions()
    setVideoOptions(recitation.background ? { ...saved, backgroundId: recitation.background } : saved)
    // Start the download now; by the time an option is picked it is usually here.
    if (recitation.kind !== 'ayah') void prefetchRecitationAudio(recitation)
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [open, recitation.id, recitation.background, recitation.kind])

  const previewUrl = useMemo(
    () => (stage.name === 'ready' ? URL.createObjectURL(stage.media.blob) : null),
    [stage]
  )
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  const make = useCallback(
    async (kind: ShareKind) => {
      tapFeedback()
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setStage({ name: 'working', kind, progress: 0 })

      const onProgress = (progress: number) => {
        if (!controller.signal.aborted) setStage({ name: 'working', kind, progress })
      }

      if (kind === 'video') saveVideoOptions(videoOptions)
      try {
        // The ready video when there is one; otherwise (or if it cannot be downloaded) the phone makes it,
        // in English at the standard 720p since there is no quality to choose.
        const ready =
          kind === 'video' && readyVideoUrl
            ? await downloadReadyVideo(recitation, readyVideoUrl, onProgress, controller.signal).catch((err) => {
                if (controller.signal.aborted) throw err
                return null
              })
            : null
        const media =
          ready ??
          (kind === 'video'
            ? await makeRecitationVideo(
                recitation,
                onProgress,
                controller.signal,
                english ? { ...videoOptions, quality: 'high' } : videoOptions
              )
            : await makeRecitationAudio(recitation, onProgress, controller.signal))
        if (controller.signal.aborted) return
        successFeedback()
        if (videoView && kind === 'video') {
          // "Download video" means exactly that: no second step, it goes straight to the phone.
          saveMedia(media)
          onNotice?.(tr('Video saved to your phone.'))
          onClose()
          return
        }
        setStage({ name: 'ready', media })
      } catch (err) {
        if (err instanceof ShareCancelled || controller.signal.aborted) return
        setStage({
          name: 'error',
          kind,
          message:
            err instanceof Error && err.message
              ? err.message
              : kind === 'video'
                ? tr('Could not make the video.')
                : tr('Could not prepare the audio.'),
        })
      }
    },
    [english, onClose, onNotice, readyVideoUrl, recitation, videoOptions, videoView]
  )

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setStage({ name: 'choose' })
  }, [])

  const close = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    onClose()
  }, [onClose])

  const handleShare = useCallback(
    async (media: ShareMedia) => {
      try {
        const result = await shareMedia(media, recitation)
        if (result === 'saved') {
          onNotice?.(media.kind === 'video' ? tr('Video saved to your phone.') : tr('Audio saved to your phone.'))
        } else {
          close()
        }
      } catch {
        // The sheet refused this file — saving always works.
        saveMedia(media)
        onNotice?.(tr('Saved to your phone instead.'))
      }
    },
    [close, onNotice, recitation]
  )

  const handleCopy = useCallback(async () => {
    tapFeedback()
    const ok = await copyText(`${recitation.userName} — ${recitation.title}\n${recitationLink(recitation)}`)
    onNotice?.(ok ? tr('Link copied.') : tr('Could not copy the link.'))
    if (ok) close()
  }, [close, onNotice, recitation])

  /** Hands the link to the phone's own share sheet, or copies it where there is none. */
  const handleShareLink = useCallback(async () => {
    tapFeedback()
    const url = recitationLink(recitation)
    const title = `${recitation.userName} — ${recitation.title}`
    try {
      if (navigator.share) {
        await navigator.share({ title, text: title, url })
        close()
        return
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
    }
    const ok = await copyText(`${title}
${url}`)
    onNotice?.(ok ? tr('Link copied.') : tr('Could not copy the link.'))
    if (ok) close()
  }, [close, onNotice, recitation])

  /** An ayah card's picture, fetched when it is shared or saved. */
  const cardPicture = useCallback(async (): Promise<Blob | null> => {
    if (!recitation.imageUrl) return null
    try {
      const res = await fetch(recitation.imageUrl)
      return res.ok ? await res.blob() : null
    } catch {
      return null
    }
  }, [recitation.imageUrl])

  const shareCard = useCallback(async () => {
    tapFeedback()
    const blob = await cardPicture()
    if (!blob) {
      onNotice?.(tr('Could not load the picture.'))
      return
    }
    try {
      const result = await shareVerseBlob(blob, { verseKey: recitation.verseKey ?? '', surahName: recitation.title })
      if (result === 'shared') close()
      else onNotice?.(tr('Saved to your downloads.'))
    } catch {
      onNotice?.(tr('Could not share the card.'))
    }
  }, [cardPicture, close, onNotice, recitation.title, recitation.verseKey])

  const saveCard = useCallback(async () => {
    tapFeedback()
    const blob = await cardPicture()
    if (!blob) {
      onNotice?.(tr('Could not load the picture.'))
      return
    }
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${recitation.title.replace(/[^\p{L}\p{N}\s-]/gu, '').trim() || 'ayah'}.jpg`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    successFeedback()
    onNotice?.(tr('Saved to your downloads.'))
    close()
  }, [cardPicture, close, onNotice, recitation.title])

  if (!open || typeof document === 'undefined') return null

  const isAyahCard = recitation.kind === 'ayah'
  const shareTitle = `${recitation.userName} — ${recitation.title}`
  const shareUrl = recitationLink(recitation)
  const pickTarget = videoView && stage.name === 'choose'

  // Rendered on the page itself: a card that animates in has its own layer,
  // and a sheet left inside it would sit under the cards that follow.
  return createPortal(
    <div
      className="qari-sheet fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qari-share-title"
      onClick={close}
    >
      <div
        className={cn(
          'qari-sheet__panel relative w-full max-w-md rounded-t-[1.75rem] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3 sm:rounded-[1.75rem]',
          videoView
            ? // Over the video, not a white card on it: dark glass, like the rest of the full-screen view.
              'qari-more qari-swipe bg-[#1c1c1e] shadow-[0_-12px_40px_rgba(0,0,0,0.5)]'
            : 'bg-[var(--home-card-bg)] shadow-[var(--home-card-shadow)]'
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--home-rule-strong)] sm:hidden" aria-hidden />

        <div className={cn('flex justify-between gap-3', pickTarget ? 'items-center' : 'items-start')}>
          {/* "Share to" sits small in the middle, as share sheets put it; a spacer the close button's width keeps it there. */}
          {pickTarget ? <span className="h-10 w-10 shrink-0" aria-hidden /> : null}
          <div className={cn('min-w-0', pickTarget && 'flex-1 text-center')}>
            <h2
              id="qari-share-title"
              className={cn(
                'font-semibold leading-tight text-[var(--home-heading)]',
                pickTarget ? 'text-[0.9375rem]' : 'home-serif text-[1.3125rem]'
              )}
            >
              {stage.name === 'ready'
                ? stage.media.kind === 'video'
                  ? t('Your video is ready')
                  : t('Your audio is ready')
                : stage.name === 'download'
                  ? t('Save video')
                  : stage.name === 'language'
                    ? t('Translation')
                    : pickTarget
                  ? t('Share to')
                  : isAyahCard
                    ? t('Share ayah card')
                    : t('Share recitation')}
            </h2>
            {pickTarget || stage.name === 'download' || stage.name === 'language' ? null : (
              <p className="mt-0.5 truncate text-[0.82rem] text-[var(--home-muted)]">
                {recitation.title} · {recitation.userName}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={close}
            aria-label={t('Close')}
            className="ed-focus -mr-1.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--home-muted)] transition-colors hover:bg-[var(--home-track)] hover:text-[var(--home-heading)]"
          >
            <X className="h-[18px] w-[18px]" strokeWidth={2} />
          </button>
        </div>

        {pickTarget ? (
          <>
            {/* Where to: the apps people share to most, the link, and the phone's own list. */}
            <div className="qari-more-row mt-4">
              <MoreTarget
                href={`https://wa.me/?text=${encodeURIComponent(`${shareTitle}\n${shareUrl}`)}`}
                tone="#25d366"
                icon={WhatsAppIcon}
                label="WhatsApp"
              />
              <MoreTarget
                href={`https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shareTitle)}`}
                tone="#229ed9"
                icon={Send}
                label="Telegram"
              />
              <MoreTarget icon={Link2} label={t('Copy link')} onClick={() => void handleCopy()} />
              {canNativeShare ? (
                <MoreTarget icon={Share2} label={t('More')} onClick={() => void (isAyahCard ? shareCard() : handleShareLink())} />
              ) : null}
            </div>
            <div className="my-4 h-px bg-white/10" aria-hidden />
            {/* What else: keep it, and the rest of what used to sit behind the ⋯ menu. */}
            <div className="qari-more-row pb-1">
              {isAyahCard ? (
                <MoreTarget icon={Download} label={t('Save picture')} onClick={() => void saveCard()} />
              ) : (
                <MoreTarget
                  icon={Download}
                  label={t('Save video')}
                  disabled={!videoPossible}
                  onClick={() => {
                    tapFeedback()
                    setStage({ name: 'download' })
                  }}
                />
              )}
              <MoreTarget
                icon={Languages}
                label={t('Translation')}
                onClick={() => {
                  tapFeedback()
                  setStage({ name: 'language' })
                }}
              />
              {actions?.onShowList ? (
                <MoreTarget
                  icon={LayoutList}
                  label={t('Audio list')}
                  onClick={() => {
                    close()
                    actions.onShowList?.()
                  }}
                />
              ) : null}
              {actions?.isOwner && actions.onEditTitle ? (
                <MoreTarget
                  icon={Pencil}
                  label={t('Edit title')}
                  onClick={() => {
                    close()
                    actions.onEditTitle?.()
                  }}
                />
              ) : null}
              {actions?.isOwner && actions.onChangeBackground ? (
                <MoreTarget
                  icon={ImageIcon}
                  label={t('Background')}
                  onClick={() => {
                    close()
                    actions.onChangeBackground?.()
                  }}
                />
              ) : null}
              {actions?.isOwner && actions.onTogglePrivacy ? (
                <MoreTarget
                  icon={actions.isPrivate ? Globe : Lock}
                  label={actions.isPrivate ? t('Make public') : t('Make private')}
                  onClick={() => {
                    close()
                    actions.onTogglePrivacy?.()
                  }}
                />
              ) : null}
              {actions?.isOwner ? (
                <MoreTarget
                  danger
                  icon={Trash2}
                  label={confirming === 'delete' ? t('Tap again to delete') : t('Delete')}
                  onClick={() => {
                    if (confirming !== 'delete') return setConfirming('delete')
                    close()
                    actions.onDelete()
                  }}
                />
              ) : null}
              {actions && !actions.isOwner ? (
                <MoreTarget
                  icon={Flag}
                  label={t('Report')}
                  onClick={() => {
                    close()
                    actions.onReport()
                  }}
                />
              ) : null}
              {actions && !actions.isOwner && actions.onBlock && actions.blockUsername ? (
                <MoreTarget
                  danger
                  icon={Ban}
                  label={confirming === 'block' ? t('Tap again to block') : t('Block')}
                  onClick={() => {
                    if (confirming !== 'block') return setConfirming('block')
                    close()
                    actions.onBlock?.()
                  }}
                />
              ) : null}
            </div>
          </>
        ) : null}

        {stage.name === 'choose' && isAyahCard && !videoView ? (
          <div className="mt-5 flex items-start justify-center gap-7 pb-2">
            {canNativeShare ? <ShareIconAction icon={Share2} label={t('Share picture')} onClick={() => void shareCard()} /> : null}
            <ShareIconAction icon={Download} label={t('Save picture')} onClick={() => void saveCard()} />
            <ShareIconAction icon={Link2} label={t('Copy link')} onClick={() => void handleCopy()} />
          </div>
        ) : null}

        {stage.name === 'download' ? (
          <div className="pb-1">
            {english ? null : (
              <QualityRow options={videoOptions} onChange={setVideoOptions} seconds={recitation.durationSec} />
            )}
            <MixClipsRow options={videoOptions} onChange={setVideoOptions} />
            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={() => setStage({ name: 'choose' })}
                className="ed-focus h-12 flex-1 rounded-full bg-white/10 text-[0.9375rem] font-semibold text-white"
              >
                {t('Back')}
              </button>
              <button
                type="button"
                onClick={() => void make('video')}
                className="qari-press ed-focus flex h-12 flex-[2] items-center justify-center gap-2 rounded-full bg-white text-[0.9375rem] font-semibold text-black"
              >
                <Download className="h-[18px] w-[18px]" strokeWidth={2.2} aria-hidden />
                {t('Download')}
              </button>
            </div>
          </div>
        ) : null}

        {stage.name === 'language' ? <LanguageList onBack={() => setStage({ name: 'choose' })} /> : null}

        {stage.name === 'choose' && !videoView && !isAyahCard ? (
          <div className="mt-4 overflow-hidden rounded-2xl border border-[var(--home-rule)]">
            <ShareOption
              icon={Film}
              title={t('Video')}
              hint={videoPossible ? t('For TikTok, Instagram and Status') : t('Needs a newer Chrome or Safari')}
              disabled={!videoPossible}
              onClick={() => {
                tapFeedback()
                setStage({ name: 'customize' })
              }}
            />
            <div className="set-row__divider" />
            <ShareOption
              icon={Music2}
              title={t('Audio')}
              hint={t('An MP3 for WhatsApp or Telegram')}
              onClick={() => void make('audio')}
            />
            <div className="set-row__divider" />
            <button type="button" onClick={() => void handleCopy()} className="set-row">
              <span className="set-row__icon">
                <Link2 className="h-[17px] w-[17px]" strokeWidth={1.9} />
              </span>
              <span className="set-row__label">{t('Copy link')}</span>
              <span className="text-sm font-semibold text-[var(--home-sage-deep)] dark:text-[var(--home-sage)]">{t('Copy')}</span>
            </button>
          </div>
        ) : null}

        {stage.name === 'customize' ? (
          <CustomizeVideo
            options={videoOptions}
            seconds={recitation.durationSec}
            showQuality={!english}
            onChange={setVideoOptions}
            onBack={() => setStage({ name: 'choose' })}
            onMake={() => void make('video')}
          />
        ) : null}

        {stage.name === 'working' ? (
          <div className="mt-6 pb-1">
            <div className="flex items-baseline justify-between">
              <p className="text-sm font-semibold text-[var(--home-heading)]">
                {stage.kind === 'video'
                  ? readyVideoUrl
                    ? t('Downloading your video…')
                    : t('Making your video…')
                  : t('Preparing the audio…')}
              </p>
              <span className="text-sm font-semibold tabular-nums text-[var(--home-sage)]">
                {Math.round(stage.progress * 100)}%
              </span>
            </div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--home-track)]">
              <div
                className="h-full rounded-full bg-[var(--home-sage)] transition-[width] duration-200 ease-out"
                style={{ width: `${Math.max(3, stage.progress * 100)}%` }}
              />
            </div>
            <p className="mt-3 text-xs leading-relaxed text-[var(--home-muted)]">
              {t('Keep the app open. Longer recitations take a little longer.')}</p>
            <button
              type="button"
              onClick={cancel}
              className="ed-focus mt-4 h-11 w-full rounded-full border border-[var(--home-rule-strong)] text-sm font-semibold text-[var(--home-heading)] transition-colors hover:bg-[var(--home-track)]"
            >
              {t('Cancel')}</button>
          </div>
        ) : null}

        {stage.name === 'ready' && previewUrl ? (
          <ReadyView
            media={stage.media}
            previewUrl={previewUrl}
            onShare={() => void handleShare(stage.media)}
            onSave={() => {
              tapFeedback()
              saveMedia(stage.media)
              onNotice?.(
                stage.media.kind === 'video'
                  ? tr('Saved. Upload it to TikTok from your gallery.')
                  : tr('Audio saved to your phone.')
              )
            }}
            onBack={() => setStage({ name: 'choose' })}
          />
        ) : null}

        {stage.name === 'error' ? (
          <div className="mt-5">
            <p className="rounded-2xl bg-[var(--home-track)] px-4 py-3 text-sm leading-relaxed text-[var(--home-heading)]">
              {stage.message}
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setStage({ name: 'choose' })}
                className="ed-focus h-11 flex-1 rounded-full border border-[var(--home-rule-strong)] text-sm font-semibold text-[var(--home-heading)] transition-colors hover:bg-[var(--home-track)]"
              >
                {t('Back')}</button>
              <button
                type="button"
                onClick={() => void make(stage.kind)}
                className="ed-ink ed-focus flex h-11 flex-1 items-center justify-center gap-2 rounded-full text-sm font-semibold transition-transform active:scale-[0.98]"
              >
                <RotateCcw className="h-4 w-4" strokeWidth={2} />
                {t('Try again')}</button>
            </div>
          </div>
        ) : null}
      </div>
    </div>,
    document.body
  )
}

/** A round icon with its name underneath — the way TikTok lays out its share sheet. */
/**
 * One round button in the ⋯ sheet's rows, its name under it: a place to share to
 * (`href`, in that app's colour) or something to do. `danger` for blocking and deleting.
 */
function MoreTarget({
  icon: Icon,
  label,
  tone,
  href,
  danger,
  disabled,
  onClick,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number | string }>
  label: string
  tone?: string
  href?: string
  danger?: boolean
  disabled?: boolean
  onClick?: () => void
}) {
  const circle = (
    <span
      className={cn('qari-more-target__circle', danger && 'qari-more-target__circle--danger')}
      style={tone ? { background: tone, color: '#ffffff' } : undefined}
    >
      <Icon className="h-[22px] w-[22px]" strokeWidth={1.9} />
    </span>
  )
  const name = <span className={cn('qari-more-target__label', danger && 'text-rose-400')}>{label}</span>
  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className="qari-more-target qari-press ed-focus" onClick={() => tapFeedback()}>
        {circle}
        {name}
      </a>
    )
  }
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="qari-more-target qari-press ed-focus disabled:opacity-40">
      {circle}
      {name}
    </button>
  )
}

function ShareIconAction({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: typeof Film
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="qari-press ed-focus flex w-[4.5rem] flex-col items-center gap-2 rounded-2xl disabled:opacity-40"
    >
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/12 text-[var(--home-heading)]">
        <Icon className="h-6 w-6" strokeWidth={1.8} />
      </span>
      <span className="text-center text-[12px] font-medium leading-tight text-[var(--home-heading)]">{label}</span>
    </button>
  )
}

function ShareOption({
  icon: Icon,
  title,
  hint,
  disabled,
  onClick,
}: {
  icon: typeof Film
  title: string
  hint: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="set-row" style={{ paddingBlock: '0.5625rem' }}>
      <span className="set-row__icon">
        <Icon className="h-[17px] w-[17px]" strokeWidth={1.9} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">{title}</span>
        <span className="mt-px block truncate text-[12.5px] text-[var(--home-muted)]">{hint}</span>
      </span>
      <ChevronRight className="h-[17px] w-[17px] shrink-0 text-[var(--home-muted)]" strokeWidth={2} />
    </button>
  )
}

function CustomizeVideo({
  options,
  seconds,
  showQuality,
  onChange,
  onBack,
  onMake,
}: {
  options: VideoOptions
  seconds: number
  showQuality: boolean
  onChange: (options: VideoOptions) => void
  onBack: () => void
  onMake: () => void
}) {
  const t = useT()
  const [galleryOpen, setGalleryOpen] = useState(false)
  // A few to pick from at a glance; the one in use is always among them.
  const featured = VIDEO_BACKGROUNDS.filter((b) => FEATURED_VIDEO_BACKGROUND_IDS.includes(b.id))
  const chosen = VIDEO_BACKGROUNDS.find((b) => b.id === options.backgroundId)
  const strip = chosen && !featured.includes(chosen) ? [chosen, ...featured] : featured
  return (
    <div className="mt-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--home-muted)]">{t('Background')}</p>
      <div className="qari-no-scrollbar mt-2 flex gap-2.5 overflow-x-auto pb-1">
        {strip.map((background) => {
          const active = background.id === options.backgroundId
          return (
            <button
              key={background.id}
              type="button"
              onClick={() => {
                tapFeedback()
                onChange({ ...options, backgroundId: background.id })
              }}
              aria-pressed={active}
              className="qari-press ed-focus flex shrink-0 flex-col items-center gap-1.5"
            >
              <span
                className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl bg-black bg-cover bg-center"
                style={{
                  backgroundImage: background.thumb ? `url(${background.thumb})` : undefined,
                  boxShadow: active
                    ? '0 0 0 2.5px var(--home-card-bg), 0 0 0 4.5px var(--home-sage)'
                    : '0 0 0 1px var(--home-rule)',
                }}
              />
              <span className="text-[11px] font-medium text-[var(--home-muted)]">{t(background.label)}</span>
            </button>
          )
        })}
        <button
          type="button"
          onClick={() => {
            tapFeedback()
            setGalleryOpen(true)
          }}
          className="qari-press ed-focus flex shrink-0 flex-col items-center gap-1.5"
        >
          <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--home-track)] text-[var(--home-heading)]">
            <LayoutGrid className="h-5 w-5" strokeWidth={1.9} />
          </span>
          <span className="text-[11px] font-medium text-[var(--home-muted)]">{t('More')}</span>
        </button>
      </div>
      <BackgroundGallery
        open={galleryOpen}
        items={VIDEO_BACKGROUNDS}
        groups={VIDEO_BACKGROUND_GROUPS}
        selectedId={options.backgroundId}
        onSelect={(id) => onChange({ ...options, backgroundId: id })}
        onClose={() => setGalleryOpen(false)}
      />
      {showQuality ? <QualityRow options={options} onChange={onChange} seconds={seconds} /> : null}
      <MixClipsRow options={options} onChange={onChange} />

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={onBack}
          className="ed-focus h-12 flex-1 rounded-full border border-[var(--home-rule-strong)] text-sm font-semibold text-[var(--home-heading)] transition-colors hover:bg-[var(--home-track)]"
        >
          {t('Back')}</button>
        <button
          type="button"
          onClick={onMake}
          className="ed-ink ed-focus flex h-12 flex-[1.4] items-center justify-center gap-2 rounded-full text-sm font-semibold transition-transform active:scale-[0.98]"
        >
          <Film className="h-4 w-4" strokeWidth={2} />
          {t('Make video')}</button>
      </div>
    </div>
  )
}

function ReadyView({
  media,
  previewUrl,
  onShare,
  onSave,
  onBack,
}: {
  media: ShareMedia
  previewUrl: string
  onShare: () => void
  onSave: () => void
  onBack: () => void
}) {
  const t = useT()
  const shareable = canShareMedia(media)

  return (
    <div className="mt-4">
      {media.kind === 'video' ? (
        <video
          src={previewUrl}
          className="mx-auto block aspect-[9/16] max-h-[46vh] rounded-2xl bg-black"
          controls
          playsInline
          autoPlay
          muted
          loop
        />
      ) : (
        <audio src={previewUrl} controls className="w-full" />
      )}

      <div className="mt-4 flex gap-2">
        {shareable ? (
          <button
            type="button"
            onClick={onSave}
            className="ed-focus flex h-12 flex-1 items-center justify-center gap-2 rounded-full border border-[var(--home-rule-strong)] text-sm font-semibold text-[var(--home-heading)] transition-colors hover:bg-[var(--home-track)]"
          >
            <Download className="h-4 w-4" strokeWidth={2} />
            {t('Save')}</button>
        ) : null}
        <button
          type="button"
          onClick={shareable ? onShare : onSave}
          className="ed-ink ed-focus flex h-12 flex-[1.4] items-center justify-center gap-2 rounded-full text-sm font-semibold transition-transform active:scale-[0.98]"
        >
          {shareable ? <Share2 className="h-4 w-4" strokeWidth={2} /> : <Download className="h-4 w-4" strokeWidth={2} />}
          {shareable ? t('Share') : t('Save to phone')}
        </button>
      </div>

      <p className="mt-3 text-center text-xs leading-relaxed text-[var(--home-muted)]">
        {shareable
          ? media.kind === 'video'
            ? t('Pick TikTok in the share list, or save it and upload it from your gallery.')
            : t('Pick WhatsApp, Telegram or any app in the share list.')
          : media.kind === 'video'
            ? t('Save it, then upload it to TikTok or Instagram from your gallery.')
            : t('Save it, then send it from your downloads in any app.')}
      </p>
      <button
        type="button"
        onClick={onBack}
        className="ed-focus mx-auto mt-1 block h-10 px-4 text-xs font-semibold text-[var(--home-muted)] hover:text-[var(--home-heading)]"
      >
        {t('Make something else')}</button>
    </div>
  )
}

/**
 * How sharp the video is made, each choice with about how large it comes out
 * for this recitation. Kept for the next video too.
 */
function QualityRow({
  options,
  onChange,
  seconds,
}: {
  options: VideoOptions
  onChange: (options: VideoOptions) => void
  seconds: number
}) {
  const t = useT()
  return (
    <div className="mt-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--home-muted)]">{t('Video quality')}</p>
      <div className="ed-seg mt-2 grid-cols-3" role="radiogroup" aria-label={t('Video quality')}>
        {VIDEO_QUALITY_ORDER.map((id) => {
          const q = VIDEO_QUALITIES[id]
          const on = options.quality === id
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-pressed={on}
              onClick={() => {
                tapFeedback()
                saveVideoQuality(id)
                onChange({ ...options, quality: id })
              }}
              className="ed-seg__item ed-focus flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 text-center leading-tight"
            >
              <span className="text-[0.8125rem] font-semibold">{t(q.label)}</span>
              <span className="whitespace-nowrap text-[0.6875rem] font-medium tabular-nums opacity-75">
                {t('{resolution} · {size} MB', { resolution: q.resolution, size: videoSizeMb(id, seconds, options.backgroundId) })}
              </span>
            </button>
          )
        })}
      </div>
      <p className="mt-1.5 text-xs leading-snug text-[var(--home-muted)]">{t('Sizes are approximate. Sharper videos take a little longer to make.')}</p>
    </div>
  )
}

/**
 * Just the chosen clip, or the clips like it as well: the video then cuts to
 * another of the same kind as each ayah starts. Only offered for a clip that
 * has others of its kind.
 */
function MixClipsRow({ options, onChange }: { options: VideoOptions; onChange: (options: VideoOptions) => void }) {
  const t = useT()
  if (!canMixBackground(options.backgroundId)) return null
  return (
    <label className="mt-4 flex items-center gap-3 rounded-2xl border border-[var(--home-rule)] px-4 py-3">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-[var(--home-heading)]">{t('Mix similar clips')}</span>
        <span className="mt-0.5 block text-xs leading-snug text-[var(--home-muted)]">
          {options.mix
            ? t('Cuts to clips like this one as each ayah starts.')
            : t('Just the clip you chose, the whole way through.')}
        </span>
      </span>
      <Switch
        checked={options.mix}
        onChange={(mix) => {
          // A preference, not just for this video: the swipe view follows it too.
          saveMixClips(mix)
          onChange({ ...options, mix })
        }}
        label={t('Mix similar clips')}
      />
    </label>
  )
}

/**
 * The language of the translation under the ayat, changed without leaving the video. It is the
 * same choice as in Settings and Read, so it follows the person everywhere.
 */
function LanguageList({ onBack }: { onBack: () => void }) {
  const t = useT()
  const current = useAppSettings().translationLanguage
  return (
    <div className="mt-3 pb-1">
      <ul className="qari-no-scrollbar max-h-[46dvh] overflow-y-auto" role="radiogroup" aria-label={t('Translation')}>
        {TRANSLATION_LANGUAGES.map((lang) => {
          const on = lang === current
          return (
            <li key={lang}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  tapFeedback()
                  setAppSettings({ translationLanguage: lang, translationEditionId: DEFAULT_TRANSLATION_EDITION[lang] })
                }}
                className="ed-focus flex h-12 w-full items-center justify-between rounded-xl px-2 text-left text-[0.9375rem] font-medium text-white"
              >
                {translationLanguageLabel(lang)}
                {on ? <Check className="h-[18px] w-[18px] text-[#57c2a9]" strokeWidth={2.6} aria-hidden /> : null}
              </button>
            </li>
          )
        })}
      </ul>
      <button type="button" onClick={onBack} className="ed-focus mt-3 h-12 w-full rounded-full bg-white/10 text-[0.9375rem] font-semibold text-white">
        {t('Done')}
      </button>
    </div>
  )
}
