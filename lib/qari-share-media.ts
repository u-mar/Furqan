/**
 * Turns a recitation into files people can post anywhere: an MP3 of the
 * recording, or a vertical video carrying the app's name and the qari's —
 * made for TikTok, Reels and WhatsApp Status, so every share advertises the app.
 *
 * Recordings are stored as whatever the phone's recorder produced (WebM on
 * Android), which WhatsApp, TikTok and most other apps refuse. A share always
 * converts to MP3 or MP4, which they all accept, and puts the room the
 * recitation was published with back into the sound.
 *
 * Everything runs on the device. The encoder library is loaded only when
 * someone actually shares, so it costs nothing on the feed.
 */

import { dropOverlappingAyat } from '@/lib/qari-verse-timeline'
import { APP_NAME } from '@/lib/app-brand'
import { drawLogoMark, LOGO_GROUND } from '@/lib/app-logo'
import { createSpaceMixer, findSpace, type SpaceId } from '@/lib/audio-space'
import { prefetchRecitationAudio, type Recitation } from '@/lib/qari'
import { tr } from '@/lib/i18n-core'
import { loadAyah, viewerTranslation, type AyahView } from '@/lib/qari-ayah'
import { ayahParts, loadPhraseTranslations } from '@/lib/qari-ayah-parts'
import { getQariTextMode, type QariTextMode } from '@/lib/qari-text-mode'
import { getAppSettings } from '@/lib/app-settings'
import { encodeMp3, ensureMp3Encoder, sliceBuffer } from '@/lib/qari-mp3'
import { isRtlTranslationEdition } from '@/lib/translations'
import { backgroundReel, findVideoBackground, type VideoBackground } from '@/lib/qari-backgrounds'
import { shotStarts } from '@/lib/qari-shots'

export type ShareKind = 'audio' | 'video'

export interface ShareMedia {
  kind: ShareKind
  blob: Blob
  fileName: string
  mimeType: string
}

export class ShareCancelled extends Error {
  constructor() {
    super('Cancelled')
  }
}

type Progress = (fraction: number) => void

const SAMPLE_RATE = 44100

/**
 * The frame, vertical: 720 x 1280 or 1080 x 1920 as the person chooses (see VIDEO_QUALITIES).
 * Set by setFrameSize before each video, with everything laid out from it.
 */
let W = 720
let H = 1280
/** The cinema's frame rate: the look of the edits it is shared beside, and a fifth fewer frames to make than 30. */
const FPS = 24

/** True when this browser can make the video at all. Checked before offering it. */
export function canMakeVideo(): boolean {
  return typeof window !== 'undefined' && 'VideoEncoder' in window
}

function throwIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new ShareCancelled()
}

function fileStem(r: Pick<Recitation, 'title' | 'userName'>): string {
  const stem = `${APP_NAME} - ${r.userName} - ${r.title}`
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  return stem || APP_NAME
}

/** The recording as recorded, decoded. */
async function decodeRecitationAudio(r: Recitation, signal?: AbortSignal): Promise<AudioBuffer> {
  const blob = await prefetchRecitationAudio(r)
  if (!blob || blob.size === 0) throw new Error(tr('Could not download that recitation.'))
  throwIfCancelled(signal)
  // An offline context decodes without ever asking for the speaker.
  const decoder = new OfflineAudioContext(1, 1, SAMPLE_RATE)
  return decoder.decodeAudioData(await blob.arrayBuffer())
}

/** How long the room's echo rings on after the last word. */
function echoTail(r: Recitation): number {
  const space = findSpace(r.space as SpaceId)
  return space.wet > 0 ? Math.min(space.seconds, 2.5) : 0
}

/** The recording with its room put back: exactly what a listener hears in the app. */
function addRoom(r: Recitation, dry: AudioBuffer): Promise<AudioBuffer> {
  const space = findSpace(r.space as SpaceId)
  const ctx = new OfflineAudioContext(2, Math.ceil((dry.duration + echoTail(r)) * SAMPLE_RATE), SAMPLE_RATE)
  const source = ctx.createBufferSource()
  source.buffer = dry
  const mixer = createSpaceMixer(ctx, source)
  mixer.setSpace(space)
  mixer.output.connect(ctx.destination)
  source.start()
  return ctx.startRendering()
}

async function renderRecitationAudio(r: Recitation, signal?: AbortSignal): Promise<AudioBuffer> {
  const dry = await decodeRecitationAudio(r, signal)
  throwIfCancelled(signal)
  return addRoom(r, dry)
}

export async function makeRecitationAudio(
  r: Recitation,
  onProgress: Progress,
  signal?: AbortSignal
): Promise<ShareMedia> {
  onProgress(0.04)
  const buffer = await renderRecitationAudio(r, signal)
  onProgress(0.25)

  throwIfCancelled(signal)
  const blob = await encodeMp3(buffer, {
    onProgress: (fraction) => onProgress(0.25 + 0.73 * fraction),
    isCancelled: () => Boolean(signal?.aborted),
    onCancel: () => new ShareCancelled(),
  })
  onProgress(1)
  return {
    kind: 'audio',
    blob,
    fileName: `${fileStem(r)}.mp3`,
    mimeType: 'audio/mpeg',
  }
}

/* ------------------------------------------------------------------ video */

/**
 * The look is the swipe view's, so a shared video looks like the recitation
 * does in the app: the recitation's background (drifting slowly, or its clip
 * playing), the same shade over it, the ayah being recited in the mushaf's
 * script with its translation and number, a long ayah a screenful at a time,
 * and the reciter's name and title at the bottom, with the app's mark.
 *
 * Made quickly: everything that does not change from frame to frame (the
 * shade, each part of each ayah, the name) is drawn once and stamped onto
 * each frame, and a moving background is decoded straight through rather
 * than seeked to frame by frame.
 */

export {
  FEATURED_VIDEO_BACKGROUND_IDS,
  VIDEO_BACKGROUND_GROUPS,
  VIDEO_BACKGROUNDS,
  findVideoBackground,
  type VideoBackground,
} from '@/lib/qari-backgrounds'

import { DEFAULT_VIDEO_OPTIONS, MIX_CLIPS_OFFERED, VIDEO_QUALITIES, type VideoOptions, type VideoScene } from '@/lib/qari-video-options'

export {
  DEFAULT_VIDEO_OPTIONS,
  loadVideoOptions,
  saveMixClips,
  saveVideoOptions,
  saveVideoQuality,
  VIDEO_QUALITIES,
  VIDEO_QUALITY_ORDER,
  videoSizeMb,
  type VideoOptions,
  type VideoQuality,
  type VideoScene,
} from '@/lib/qari-video-options'

/** Whether this background has others of its kind to mix in, while mixing is offered (MIX_CLIPS_OFFERED). */
export function canMixBackground(backgroundId: string): boolean {
  return MIX_CLIPS_OFFERED && backgroundReel(findVideoBackground(backgroundId)).length > 1
}

/** The swipe view is laid out for a 375-point-wide phone; the video is that, scaled up. */
let S = W / 375

const IVORY = '#f3ead6'
const GOLD = '#d9b86a'

/** Where the ayah sits: in the middle of the frame, as in the swipe view. */
let CAPTION_CENTER_Y = Math.round(H * 0.5)
let CAPTION_MAX_HEIGHT = Math.round(H * 0.56)
let CAPTION_WIDTH = W - Math.round(28 * S) * 2

/** The ayah card is 1080 wide; its brand, scaled by this, reads the same here. */
let CARD = W / 1080
const BRAND_MUTED = 'rgba(255, 255, 255, 0.72)'
let FOOTER_LEFT = Math.round(64 * CARD)
let FOOTER_HEIGHT = Math.round(110 * CARD)
let FOOTER_BOTTOM = H - Math.round(48 * CARD)

/** Sets the frame's width (its height follows, 9:16) and everything laid out from it. */
function setFrameSize(width: number): void {
  W = width
  H = Math.round((width * 16) / 9)
  S = W / 375
  CAPTION_CENTER_Y = Math.round(H * 0.5)
  CAPTION_MAX_HEIGHT = Math.round(H * 0.56)
  CAPTION_WIDTH = W - Math.round(28 * S) * 2
  CARD = W / 1080
  FOOTER_LEFT = Math.round(64 * CARD)
  FOOTER_HEIGHT = Math.round(110 * CARD)
  FOOTER_BOTTOM = H - Math.round(48 * CARD)
  LINE_MAX = Math.round(18 * S)
  LINE_MIN = Math.round(14 * S)
}

/** A phrase drawn twice, every word lit and every word faint, and where each word is. */
interface CaptionArt {
  /** Every word lit, with the translation. */
  lit: HTMLCanvasElement
  /** Every word faint, without the translation. */
  unsaid: HTMLCanvasElement
  /** Each word's share of the canvas (the ornament included), to reveal the lit one word by word. */
  wordBoxes: { x0: number; x1: number; y0: number; y1: number }[]
  /** Where the translation is, always shown lit. */
  translationBox: { y0: number; y1: number } | null
}

/** One screenful: a phrase of an ayah with its translation. */
interface Caption {
  /** Shown from here until the next one starts. */
  atSeconds: number
  /** When each of its words starts (the ornament with the last), or null when not known: all lit. */
  wordStarts: number[] | null
  /** Drawn only when it comes on screen, and let go once it has passed, so a long recitation never holds them all. */
  draw: () => CaptionArt
  art?: CaptionArt
}

/** How faint a word is before the reciter reaches it, as in the swipe view. */
const UNSAID_ALPHA = 0.38
/** Lighting each word as it is said: off, as in the swipe view. */
const WORD_BY_WORD = false

interface Scene {
  /** A still background, drawn larger than the frame so it can drift. null for plain black or a clip. */
  still: HTMLCanvasElement | null
  /** The moving background — one clip, or several of a kind cut between — frame by frame. */
  clip: Reel | null
  /** Whether there is a picture behind the ayah (a photo or a clip), to be graded as film is; false on plain black. */
  picture: boolean
  /** The shade over the background, and the soft black when there is none. */
  shade: HTMLCanvasElement
  captions: Caption[]
  /** Shown when no ayat were marked: the title, as the swipe view does. */
  titleCard: HTMLCanvasElement | null
  /** The app's mark and name with the reciter's @username under it, bottom left. */
  footer: HTMLCanvasElement
  frames: number
  seconds: number
}

function cssFont(varName: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(varName).trim()
  return value ? `${value}, ${fallback}` : fallback
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

function makeCanvas(width = W, height = H): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(tr('Could not draw the video on this device.'))
  return [canvas, ctx]
}

function wrapLines(ctx: CanvasRenderingContext2D, words: string[], maxWidth: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (!line || ctx.measureText(candidate).width <= maxWidth) line = candidate
    else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  return lines
}

interface FittedBlock {
  lines: string[]
  font: string
  lineHeight: number
  height: number
}

/** Wraps `words` at `size`, shrinking until the block is no taller than `maxHeight`. */
function fitBlock(
  ctx: CanvasRenderingContext2D,
  words: string[],
  opts: { family: string; weight?: string; maxWidth: number; maxHeight: number; size: number; minSize: number; lineHeightRatio: number }
): FittedBlock {
  let size = opts.size
  for (;;) {
    const font = `${opts.weight ?? ''} ${size}px ${opts.family}`.trim()
    ctx.font = font
    const lines = wrapLines(ctx, words, opts.maxWidth)
    const lineHeight = size * opts.lineHeightRatio
    if (lines.length * lineHeight <= opts.maxHeight || size <= opts.minSize) {
      return { lines, font, lineHeight, height: lines.length * lineHeight }
    }
    size = Math.max(opts.minSize, size - 2)
  }
}

/** The phrase's type, as in the swipe view: as large as this, and only as small as that before it takes two lines. */
let LINE_MAX = Math.round(18 * S)
let LINE_MIN = Math.round(14 * S)

function withShadow(ctx: CanvasRenderingContext2D) {
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)'
  ctx.shadowBlur = 16 * S
  ctx.shadowOffsetY = 2 * S
}

/** Words laid out in lines no wider than `maxWidth`, as indices, with each line's width. */
function layoutWords(ctx: CanvasRenderingContext2D, words: string[], maxWidth: number) {
  const space = ctx.measureText(' ').width
  const widths = words.map((w) => ctx.measureText(w).width)
  const lines: { words: number[]; width: number }[] = []
  for (let i = 0; i < words.length; i++) {
    const line = lines[lines.length - 1]
    if (line && line.width + space + widths[i] <= maxWidth) {
      line.words.push(i)
      line.width += space + widths[i]
    } else lines.push({ words: [i], width: widths[i] })
  }
  return { lines, widths, space }
}

/**
 * A phrase of an ayah as the swipe view draws it — one line (two if it must),
 * the translation under it — twice: every word lit, and every word faint. The
 * frame shows the faint one with the lit one revealed up to the word being said.
 */
function drawCaption(opts: {
  words: string[]
  arabicFont: string
  arabicWeight: string
  translation: string | null
  translationFont: string
  /** Style and weight before the size, e.g. "italic 500"; empty for the face's regular. */
  translationStyle: string
  translationRtl: boolean
  /** The ayah and its translation, or either alone, as chosen on the swipe view. */
  mode: QariTextMode
}): CaptionArt {
  const showAyah = opts.mode !== 'translation'
  const translationText = opts.mode === 'ayah' ? null : opts.translation
  // On its own the translation is the text to read, so it is set larger. The italic serif's
  // letters are small for their size, so it is set a little larger than Amiri.
  const translationSize = opts.mode === 'translation' ? (opts.translationRtl ? 15 : 16) : opts.translationRtl ? 12 : 13
  const [, measure] = makeCanvas(10, 10)
  // On one line, as large as fits; a phrase too long even at the smallest size takes more.
  let size = LINE_MAX
  for (; size > LINE_MIN; size -= 2) {
    measure.font = `${opts.arabicWeight} ${size}px ${opts.arabicFont}`.trim()
    if (measure.measureText(opts.words.join(' ')).width <= CAPTION_WIDTH) break
  }
  const arabicFont = `${opts.arabicWeight} ${size}px ${opts.arabicFont}`.trim()
  measure.font = arabicFont
  const layout = layoutWords(measure, showAyah ? opts.words : [], CAPTION_WIDTH)
  const lineHeight = size * 1.9
  const arabicHeight = layout.lines.length * lineHeight

  const translation = translationText
    ? fitBlock(measure, translationText.split(/\s+/), {
        family: opts.translationFont,
        weight: opts.translationStyle,
        maxWidth: Math.min(CAPTION_WIDTH, Math.round(300 * S)),
        maxHeight: CAPTION_MAX_HEIGHT * (showAyah ? 0.3 : 0.6),
        size: Math.round(translationSize * S),
        minSize: Math.round(11 * S),
        lineHeightRatio: 1.6,
      })
    : null
  const gap = showAyah ? Math.round(8 * S) : 0
  const pad = Math.round(24 * S)
  const height = Math.ceil(pad + arabicHeight + (translation ? gap + translation.height : 0) + pad)

  const [lit, litCtx] = makeCanvas(W, height)
  const [unsaid, unsaidCtx] = makeCanvas(W, height)
  const wordBoxes: CaptionArt['wordBoxes'] = new Array(opts.words.length)

  for (const ctx of [litCtx, unsaidCtx]) {
    withShadow(ctx)
    ctx.direction = 'rtl'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    ctx.font = arabicFont
    ctx.fillStyle = IVORY
    ctx.globalAlpha = ctx === unsaidCtx ? UNSAID_ALPHA : 1
  }
  // Right to left, word by word; each word's box reaches halfway to its neighbours
  // (and to the edge for the first and last) so revealing it never clips a stroke.
  layout.lines.forEach((line, row) => {
    const y0 = pad + row * lineHeight
    let right = W / 2 + line.width / 2
    line.words.forEach((index, k) => {
      const width = layout.widths[index]
      for (const ctx of [litCtx, unsaidCtx]) ctx.fillText(opts.words[index], right, y0 + lineHeight / 2)
      wordBoxes[index] = {
        x0: k === line.words.length - 1 ? 0 : right - width - layout.space / 2,
        x1: k === 0 ? W : right + layout.space / 2,
        y0,
        y1: y0 + lineHeight,
      }
      right -= width + layout.space
    })
  })

  let translationBox: CaptionArt['translationBox'] = null
  if (translation) {
    let y = pad + arabicHeight + gap
    translationBox = { y0: y - gap / 2, y1: height }
    litCtx.globalAlpha = 1
    // A softer glow than the ayah's, so the translation's strokes stay thin.
    litCtx.shadowBlur = 8 * S
    litCtx.shadowColor = 'rgba(0, 0, 0, 0.55)'
    litCtx.shadowOffsetY = S
    litCtx.direction = opts.translationRtl ? 'rtl' : 'ltr'
    litCtx.textAlign = 'center'
    litCtx.fillStyle = showAyah ? 'rgba(250, 247, 240, 0.92)' : IVORY
    litCtx.font = translation.font
    for (const line of translation.lines) {
      litCtx.fillText(line, W / 2, y + translation.lineHeight / 2)
      y += translation.lineHeight
    }
  }
  return { lit, unsaid, wordBoxes, translationBox }
}

/** Every phrase of the recitation, in order: each ayah cut where the mushaf pauses. */
async function prepareCaptions(
  r: Recitation,
  translationFont: string,
  translationStyle: string,
  translationRtl: boolean
): Promise<Caption[]> {
  const timeline = dropOverlappingAyat(r.verseTimeline ?? [])
  if (!timeline.length) return []
  const mode = getQariTextMode()
  // In the language of whoever is sharing it: the translation they read the Quran with.
  const edition = viewerTranslation(getAppSettings().translationEditionId)
  const views = new Map<string, AyahView | null>()
  await Promise.all([...new Set(timeline.map((e) => e.verseKey))].map(async (key) => views.set(key, await loadAyah(key, edition))))
  // Each long ayah's phrases with their share of the translation, one ayah after another so the
  // translation service is not asked for them all at once (the swipe view has usually asked already).
  const phraseTexts = new Map<string, (string | null)[]>()
  for (const [key, view] of views) {
    const parts = view ? ayahParts(view.pauseAfter) : []
    if (parts.length > 1) phraseTexts.set(key, await loadPhraseTranslations(key, edition, parts))
  }

  const captions = await Promise.all(
    timeline.map(async (entry, i): Promise<Caption[]> => {
      const view = views.get(entry.verseKey)
      if (!view) return []
      const parts = ayahParts(view.pauseAfter)
      const endsAt = timeline[i + 1]?.atSeconds ?? r.durationSec
      const texts = phraseTexts.get(entry.verseKey) ?? [view.translation]
      return parts.map((part, k): Caption => {
        const last = k === parts.length - 1
        // The last phrase ends with the ayah's ornament and its number.
        const words = [...view.words.slice(part.start, part.end + 1), ...(last && view.endMark ? [view.endMark] : [])]
        const starts = entry.words?.length === view.words.length ? entry.words.slice(part.start, part.end + 1) : null
        return {
          // A part starts with its first word: when it was heard, or its share of the ayah's time.
          atSeconds:
            k === 0
              ? entry.atSeconds
              : (entry.words?.[part.start] ?? entry.atSeconds + (part.start / view.words.length) * (endsAt - entry.atSeconds)),
          // The ornament lights with the ayah's last word. Without the ayah there are no words to light.
          wordStarts:
            starts && mode !== 'translation' ? [...starts, ...(words.length > starts.length ? [starts[starts.length - 1]] : [])] : null,
          draw: () =>
            drawCaption({
              words,
              arabicFont: view.fontFamily,
              // The mushaf's glyph font has no bold face; Amiri, its stand-in, reads better bold.
              arabicWeight: view.qcf ? '' : '700',
              // A phrase with no translation of its own shows its ayah's whole one.
              translation: texts[k] ?? view.translation,
              translationFont,
              translationStyle,
              translationRtl,
              mode,
            }),
        }
      })
    })
  )
  return captions.flat().sort((a, b) => a.atSeconds - b.atSeconds)
}

/** The title, with the swipe view's ornament above it, for a recitation without marked ayat. */
function drawTitleCard(title: string, serif: string): HTMLCanvasElement {
  const [, measure] = makeCanvas(10, 10)
  const block = fitBlock(measure, title.split(/\s+/), {
    family: serif,
    weight: '500',
    maxWidth: CAPTION_WIDTH,
    maxHeight: 4 * 30 * S * 1.2,
    size: Math.round(30 * S),
    minSize: Math.round(20 * S),
    lineHeightRatio: 1.2,
  })
  const lines = block.lines.slice(0, 4)
  const icon = Math.round(56 * S)
  const gap = Math.round(16 * S)
  const [canvas, ctx] = makeCanvas(W, Math.ceil(icon + gap + lines.length * block.lineHeight + 40))

  // The square, the diamond and the circle, in gold.
  const cx = W / 2
  const cy = icon / 2
  const unit = icon / 64
  ctx.strokeStyle = GOLD
  ctx.globalAlpha = 0.8
  ctx.lineWidth = 1.2 * unit * 1.6
  ctx.strokeRect(cx - 14 * unit, cy - 14 * unit, 28 * unit, 28 * unit)
  ctx.beginPath()
  ctx.moveTo(cx, cy - 24 * unit)
  ctx.lineTo(cx + 24 * unit, cy)
  ctx.lineTo(cx, cy + 24 * unit)
  ctx.lineTo(cx - 24 * unit, cy)
  ctx.closePath()
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(cx, cy, 5 * unit, 0, Math.PI * 2)
  ctx.stroke()
  ctx.globalAlpha = 1

  withShadow(ctx)
  ctx.fillStyle = IVORY
  ctx.font = block.font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  let y = icon + gap
  for (const line of lines) {
    ctx.fillText(line, W / 2, y + block.lineHeight / 2)
    y += block.lineHeight
  }
  return canvas
}

/** The swipe view's shade: darker at the top and bottom so the text there reads, and plain black when there is no picture. */
function drawShade(hasPicture: boolean): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas()
  if (!hasPicture) {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, W, H)
    return canvas
  }
  const shade = ctx.createLinearGradient(0, 0, 0, H)
  shade.addColorStop(0, 'rgba(0, 0, 0, 0.6)')
  shade.addColorStop(0.5, 'rgba(0, 0, 0, 0.3)')
  shade.addColorStop(1, 'rgba(0, 0, 0, 0.75)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, W, H)
  if (hasPicture) {
    // The darker edges of a film frame, which also hold the eye on the ayah.
    const vignette = ctx.createRadialGradient(W / 2, H * 0.45, H * 0.22, W / 2, H * 0.45, H * 0.78)
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)')
    vignette.addColorStop(1, 'rgba(0, 0, 0, 0.55)')
    ctx.fillStyle = vignette
    ctx.fillRect(0, 0, W, H)
  }
  // The faint mist that drifts over the swipe view, held still.
  for (const [x, y, rx, a] of [
    [0.3, 0.4, 0.4, 0.11],
    [0.72, 0.62, 0.35, 0.08],
  ] as const) {
    const mist = ctx.createRadialGradient(W * x, H * y, 0, W * x, H * y, W * rx * 1.6)
    mist.addColorStop(0, `rgba(243, 234, 214, ${a})`)
    mist.addColorStop(1, 'rgba(243, 234, 214, 0)')
    ctx.fillStyle = mist
    ctx.fillRect(0, 0, W, H)
  }
  return canvas
}

/**
 * Bottom left, small and out of the way of the ayah: the app's mark and name,
 * and the reciter's @username under it.
 */
function drawFooter(r: Recitation, serif: string, sans: string): HTMLCanvasElement {
  const height = FOOTER_HEIGHT
  const [canvas, ctx] = makeCanvas(W, height)
  const x = FOOTER_LEFT
  const maxWidth = W - x - FOOTER_LEFT
  const fit = (text: string) => {
    let shown = text
    while (shown.length > 1 && ctx.measureText(shown).width > maxWidth) shown = shown.slice(0, -1)
    return shown === text ? text : `${shown.trimEnd()}…`
  }

  // Drawn as the ayah card draws it (lib/verse-image.ts), at this frame's size:
  // the icon on its black tile, then "Naba App" in the card's soft white.
  const mark = Math.round(46 * CARD)
  const top = Math.round(4 * CARD)
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
  ctx.shadowBlur = 22 * CARD
  ctx.shadowOffsetY = 2 * CARD
  ctx.beginPath()
  ctx.roundRect(x, top, mark, mark, mark * 0.24)
  ctx.fillStyle = LOGO_GROUND
  ctx.fill()
  ctx.lineWidth = 1.5 * CARD
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)'
  ctx.stroke()
  ctx.save()
  ctx.shadowColor = 'transparent'
  drawLogoMark(ctx, x, top, mark)
  ctx.restore()

  // The name sits on the line the card uses: 8px above the tile's foot, in card pixels.
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = BRAND_MUTED
  ctx.font = `600 ${Math.round(26 * CARD)}px ${serif}`
  ctx.fillText(`${APP_NAME} App`, x + mark + Math.round(16 * CARD), top + mark - Math.round(14 * CARD))

  // The reciter under it, in the same soft white.
  ctx.font = `500 ${Math.round(22 * CARD)}px ${sans}`
  ctx.textBaseline = 'top'
  ctx.fillText(fit(`@${r.userUsername}`), x, top + mark + Math.round(14 * CARD))
  return canvas
}

/** A still background drawn once, a little larger than the frame, so drifting over it never shows an edge. */
const DRIFT_SCALE = 1.2

function drawStill(picture: HTMLImageElement): HTMLCanvasElement {
  const width = Math.round(W * DRIFT_SCALE)
  const height = Math.round(H * DRIFT_SCALE)
  const [canvas, ctx] = makeCanvas(width, height)
  const scale = Math.max(width / picture.naturalWidth, height / picture.naturalHeight)
  const dw = picture.naturalWidth * scale
  const dh = picture.naturalHeight * scale
  ctx.drawImage(picture, (width - dw) / 2, (height - dh) / 2, dw, dh)
  return canvas
}

type Mediabunny = typeof import('mediabunny')

/** A copy of a Cloudinary clip already the video's shape and size, so far less has to be decoded. */
function clipAtVideoSize(url: string): string {
  return url.includes('/video/upload/') ? url.replace('/video/upload/', `/video/upload/w_${W},h_${H},c_fill,q_auto/`) : url
}

/**
 * The moving background's frames for a video `frames` long, in order and the
 * frame's size, looped under a recitation longer than the clip. Decoded
 * straight through, which is many times faster than seeking to each frame.
 */
async function openClip(
  mb: Mediabunny,
  url: string,
  frames: number,
  hd?: string | null
): Promise<AsyncGenerator<CanvasImageSource | null> | null> {
  // A full-HD video is made from the full-HD clip where there is one; if it will not open
  // (no copy yet, or the media host not allowing this site), the 720p one serves.
  // Ours are cut to the video's size already; a resized copy would only mean waiting for Cloudinary to make it.
  const sources = [...(hd && W > 720 ? [hd] : []), url, clipAtVideoSize(url)]
  for (const src of sources) {
    try {
      const input = new mb.Input({ source: new mb.UrlSource(src), formats: mb.ALL_FORMATS })
      const track = await input.getPrimaryVideoTrack()
      if (!track || !(await track.canDecode())) continue
      const duration = await track.computeDuration()
      if (!(duration > 0.5)) continue
      // One more canvas than in use at once: the frame being drawn and the next being decoded.
      const sink = new mb.CanvasSink(track, { width: W, height: H, fit: 'cover', poolSize: 4 })
      return (async function* () {
        let i = 0
        while (i < frames) {
          const loopStart = Math.floor(i / FPS / duration) * duration
          const times: number[] = []
          while (i < frames && i / FPS < loopStart + duration) {
            times.push(Math.min(i / FPS - loopStart, duration - 1 / FPS))
            i += 1
          }
          for await (const wrapped of sink.canvasesAtTimestamps(times)) yield wrapped?.canvas ?? null
        }
      })()
    } catch {
      // Try the resized copy, then no clip at all.
    }
  }
  return null
}

/** One clip's stretch of the video, in frames: from `from` up to (not including) `to`. */
interface Shot {
  clip: VideoBackground
  from: number
  to: number
}


/**
 * The video's shots: a scene of its own for every ayah, cut on the moment the
 * reciter starts it, the same as the swipe view (lib/qari-shots.ts). A single
 * clip plays the whole way.
 */
function planShots(reel: VideoBackground[], ayahStarts: number[], frames: number): Shot[] {
  if (reel.length < 2) return [{ clip: reel[0], from: 0, to: frames }]
  const starts = shotStarts(ayahStarts, frames / FPS).map((t) => Math.round(t * FPS))
  return starts.map((from, i) => ({ clip: reel[i % reel.length], from, to: starts[i + 1] ?? frames }))
}

interface Reel {
  /** The frame for video frame `i`; called once for each frame, in order. */
  next: (i: number) => Promise<CanvasImageSource | null>
  close: () => void
}

/**
 * Plays the shots one after another. Each clip is opened as the one before it
 * starts, so it is ready by its cut, and let go once it has played.
 */
async function openReel(mb: Mediabunny, shots: Shot[]): Promise<Reel | null> {
  type Frames = AsyncGenerator<CanvasImageSource | null>
  const opened = new Map<number, Promise<Frames | null>>()
  const open = (k: number): Promise<Frames | null> => {
    let frames = opened.get(k)
    if (!frames) {
      const shot = shots[k]
      const length = shot.to - shot.from
      const first = shots[0].clip
      frames = (shot.clip.videoUrl ? openClip(mb, shot.clip.videoUrl, length, shot.clip.videoUrlHd) : Promise.resolve(null)).then(
        // A clip that will not load gives way to the first one again rather than a frozen frame.
        (opened) => opened ?? (k > 0 && first.videoUrl ? openClip(mb, first.videoUrl, length, first.videoUrlHd) : null)
      )
      opened.set(k, frames)
    }
    return frames
  }
  const release = (k: number) => void opened.get(k)?.then((frames) => frames?.return(undefined))

  if (!(await open(0))) return null
  if (shots.length > 1) void open(1)
  let k = 0

  return {
    async next(i) {
      while (k < shots.length - 1 && i >= shots[k].to) {
        release(k)
        k += 1
        if (k + 1 < shots.length) void open(k + 1)
      }
      const frames = await open(k)
      return frames ? ((await frames.next()).value ?? null) : null
    },
    close() {
      for (const key of opened.keys()) release(key)
    },
  }
}

/**
 * One colour for every clip, so a cut between two never jumps: darker and cooler
 * in the shadows, and the blacks lifted a touch toward warm, as on film. Two
 * plain blends, which cost a phone next to nothing per frame (a full colour
 * filter cost ten times as much where the canvas is drawn without a GPU).
 */
function grade(ctx: CanvasRenderingContext2D) {
  ctx.globalCompositeOperation = 'multiply'
  ctx.fillStyle = 'rgb(214, 222, 232)'
  ctx.fillRect(0, 0, W, H)
  ctx.globalCompositeOperation = 'screen'
  ctx.fillStyle = 'rgb(24, 15, 6)'
  ctx.fillRect(0, 0, W, H)
  ctx.globalCompositeOperation = 'source-over'
}

/** The ayat to show, with their translation in the viewer's language. */
function startCaptions(r: Recitation): Promise<Caption[]> {
  const edition = viewerTranslation(getAppSettings().translationEditionId)
  const rtl = isRtlTranslationEdition(edition)
  // In a light italic serif, as Quran edits set it; a right-to-left translation (Urdu, Persian…)
  // in Amiri, which has every Arabic-script letter.
  return rtl
    ? prepareCaptions(r, cssFont('--font-amiri', "'Amiri', serif"), '', true)
    : prepareCaptions(r, cssFont('--font-edit', "'Cormorant Garamond', Georgia, serif"), 'italic 500', false)
}

async function prepareScene(
  mb: Mediabunny,
  r: Recitation,
  seconds: number,
  options: VideoOptions,
  captionsReady: Promise<Caption[]>
): Promise<Scene> {
  const serif = cssFont('--font-home-serif', "'Fraunces', Georgia, serif")
  const sans = cssFont('--font-sans', 'system-ui, sans-serif')
  const amiri = cssFont('--font-amiri', "'Amiri', serif")
  const edit = cssFont('--font-edit', "'Cormorant Garamond', Georgia, serif")
  const background = findVideoBackground(options.backgroundId)
  const frames = Math.max(1, Math.ceil(seconds * FPS))

  const [still, captions] = await Promise.all([
    !background.videoUrl && background.url ? loadImage(background.url) : null,
    captionsReady,
    document.fonts
      ? Promise.all([
          document.fonts.load(`600 30px ${serif}`, `${APP_NAME} App`),
          document.fonts.load(`500 30px ${serif}`, r.title),
          document.fonts.load(`600 30px ${sans}`, r.userUsername),
          document.fonts.load(`700 30px ${amiri}`, 'ا'),
          document.fonts.load(`400 30px ${amiri}`, 'Aa ا'),
          document.fonts.load(`italic 500 30px ${edit}`, 'Aa'),
        ]).catch(() => null)
      : null,
  ])

  // Cut where the ayat change, so the captions are needed first.
  // Just the chosen clip, unless the clips like it were asked for too.
  const reel = options.mix ? backgroundReel(background) : [background]
  const ayahStarts = dropOverlappingAyat(r.verseTimeline ?? []).map((entry) => entry.atSeconds)
  const clip = background.videoUrl ? await openReel(mb, planShots(reel, ayahStarts, frames)) : null
  // A clip that cannot be read stands still on its poster frame instead.
  const fallback = background.videoUrl && !clip && background.url ? await loadImage(background.url) : null
  const picturePresent = Boolean(still || clip || fallback)

  return {
    still: still ? drawStill(still) : fallback ? drawStill(fallback) : null,
    clip,
    picture: picturePresent,
    shade: drawShade(picturePresent),
    captions,
    titleCard: captions.length ? null : drawTitleCard(r.title, serif),
    footer: drawFooter(r, serif, sans),
    frames,
    seconds,
  }
}

function drawFrame(ctx: CanvasRenderingContext2D, scene: Scene, i: number, clipFrame: CanvasImageSource | null) {
  const t = i / FPS
  ctx.fillStyle = '#070707'
  ctx.fillRect(0, 0, W, H)

  if (clipFrame) {
    // As it was filmed: the footage's own movement is the motion, as in an edit.
    ctx.drawImage(clipFrame, 0, 0, W, H)
  } else if (scene.still) {
    // The swipe view's slow drift: in a little and across, and back, every 26 seconds.
    const phase = (1 - Math.cos((t / 26) * Math.PI)) / 2
    const zoom = 1.08 + 0.12 * phase
    const dw = W * zoom
    const dh = H * zoom
    const x = (W - dw) / 2 + (-0.015 + 0.03 * phase) * W
    const y = (H - dh) / 2 + (-0.01 + 0.02 * phase) * H
    ctx.drawImage(scene.still, x, y, dw, dh)
  }
  if (scene.picture) grade(ctx)
  // No film grain over the picture, though an edit would have it. Specks that change every frame
  // are the one thing a video encoder cannot keep: measured, they took nearly all of 6 Mbps and
  // still came out as smear, the picture and the ayah no sharper than at 1.5 Mbps. Left clean, the
  // same frame is sharper at a third of the size (see VIDEO_QUALITIES), and stays so when TikTok
  // or WhatsApp encode it again.
  ctx.drawImage(scene.shade, 0, 0)

  // The ayah (or part) being recited: the last one whose time has come, held until the next.
  let caption: Caption | null = null
  for (const c of scene.captions) {
    if (c.atSeconds > t) break
    caption = c
  }
  if (!caption && scene.captions.length) caption = scene.captions[0]
  if (caption) {
    // Drawn as it comes on; the ones already past are let go.
    caption.art ??= caption.draw()
    for (const c of scene.captions) if (c.art && c.atSeconds < caption.atSeconds) c.art = undefined
    const art = caption.art
    const top = Math.round(CAPTION_CENTER_Y - art.lit.height / 2)
    // Each new phrase fades in, as in the swipe view.
    ctx.globalAlpha = Math.max(0, Math.min(1, (t - caption.atSeconds) / 0.35))
    // The whole phrase at once: words are not lit one by one (the phrase itself changes on time).
    if (caption.wordStarts && WORD_BY_WORD) {
      // The words not yet said faint, the rest (and the translation) lit.
      const said = caption.wordStarts.filter((start) => start <= t).length
      ctx.drawImage(art.unsaid, 0, top)
      ctx.save()
      ctx.beginPath()
      for (let i = 0; i < said && i < art.wordBoxes.length; i++) {
        const box = art.wordBoxes[i]
        ctx.rect(box.x0, top + box.y0, box.x1 - box.x0, box.y1 - box.y0)
      }
      if (art.translationBox) ctx.rect(0, top + art.translationBox.y0, W, art.translationBox.y1 - art.translationBox.y0)
      ctx.clip()
      ctx.drawImage(art.lit, 0, top)
      ctx.restore()
    } else {
      ctx.drawImage(art.lit, 0, top)
    }
    ctx.globalAlpha = 1
  } else if (scene.titleCard) {
    ctx.globalAlpha = Math.max(0, Math.min(1, t / 0.35))
    ctx.drawImage(scene.titleCard, 0, Math.round(CAPTION_CENTER_Y - scene.titleCard.height / 2))
    ctx.globalAlpha = 1
  }

  ctx.drawImage(scene.footer, 0, FOOTER_BOTTOM - scene.footer.height)

  // In from black, and slowly out again over the last moments of the tail.
  const fade = Math.min(1, t / 0.6, (scene.seconds - t) / 1.2)
  if (fade < 1) {
    ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(1, 1 - Math.max(0, fade))})`
    ctx.fillRect(0, 0, W, H)
  }
}

export async function makeRecitationVideo(
  r: Recitation,
  onProgress: Progress,
  signal?: AbortSignal,
  options: VideoOptions = DEFAULT_VIDEO_OPTIONS
): Promise<ShareMedia> {
  onProgress(0.02)
  // All at once: the encoder library, the recording, and the ayat to show over it.
  const captionsReady = startCaptions(r)
  captionsReady.catch(() => {})
  const [mb, dry] = await Promise.all([import('mediabunny'), decodeRecitationAudio(r, signal)])
  // The quality the person chose; a phone that cannot make full HD makes 720p instead.
  const quality = VIDEO_QUALITIES[options.quality] ?? VIDEO_QUALITIES.high
  let width = quality.width
  if (width > 720 && !(await mb.canEncodeVideo('avc', { width, height: Math.round((width * 16) / 9) }))) width = 720
  setFrameSize(width)
  const [canVideo, canAac] = await Promise.all([
    mb.canEncodeVideo('avc', { width: W, height: H }),
    mb.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SAMPLE_RATE }),
  ])
  if (!canVideo) throw new Error(tr('This browser cannot make videos yet. Update it, or share the audio instead.'))
  // AAC is what every app expects inside an MP4. Where the browser has no AAC
  // encoder, MP3 inside the MP4 plays just as widely.
  const audioCodec: 'aac' | 'mp3' = canAac ? 'aac' : 'mp3'
  if (!canAac) await ensureMp3Encoder()
  throwIfCancelled(signal)

  // The room's echo takes seconds to render; the pictures only need to know how
  // long it will be, so they are made while it renders.
  const seconds = dry.duration + echoTail(r)
  const rendering = addRoom(r, dry)
  rendering.catch(() => {})
  onProgress(0.08)

  const scene = await prepareScene(mb, r, seconds, options, captionsReady)
  onProgress(0.12)
  throwIfCancelled(signal)

  const [canvas, ctx] = makeCanvas()
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new mb.BufferTarget(),
  })
  // A set bitrate rather than a quality level: a phone's hardware encoder can take "high" to mean
  // 25+ Mbps, a hundred megabytes for half a minute. The person picks how much (VIDEO_QUALITIES);
  // full HD kept at 720p's rate would only be blurrier, so the rate goes with the size. Varying,
  // not held constant: a phone's encoder held to a constant rate spends it as evenly on a still
  // frame as on a moving one, and dark night scenes came out blocky even in big files. The rate is
  // what the picture needs: a clip that moves needs more than a photo that drifts, and plain black
  // least. What was actually drawn decides, since a clip that would not load became a still.
  const sceneKind: VideoScene = scene.clip ? 'moving' : scene.still ? 'still' : 'plain'
  const rates = width === quality.width ? quality.bitrate : VIDEO_QUALITIES.standard.bitrate
  const video = new mb.CanvasSource(canvas, {
    codec: 'avc',
    quality: new mb.Quality({ bitrate: rates[sceneKind], bitrateMode: 'variable' }),
    // A full picture every 4 seconds: often enough to seek, far fewer bits than every 2.
    keyFrameInterval: 4,
  })
  output.addVideoTrack(video, { frameRate: FPS })
  const audio = new mb.AudioBufferSource({ codec: audioCodec, quality: mb.QUALITY_HIGH })
  output.addAudioTrack(audio)
  await output.start()

  const totalFrames = scene.frames
  let buffer: AudioBuffer | null = null
  void rendering.then((b) => (buffer = b), () => {})
  let audioCursor = 0
  // Audio is fed alongside the frames, once it has rendered, so the file interleaves as it is written.
  const feedAudio = async (upTo: number) => {
    const b = buffer
    if (!b) return
    while (audioCursor < b.length && audioCursor / b.sampleRate <= upTo) {
      const end = Math.min(b.length, audioCursor + b.sampleRate)
      await audio.add(sliceBuffer(b, audioCursor, end))
      audioCursor = end
    }
  }
  let clipFrame: CanvasImageSource | null = null

  try {
    // The next frame is decoded while this one is drawn and encoded.
    let upcoming = scene.clip ? scene.clip.next(0) : null
    for (let i = 0; i < totalFrames; i += 1) {
      throwIfCancelled(signal)
      if (upcoming) {
        // A frame that did not decode keeps the one before it.
        clipFrame = (await upcoming) ?? clipFrame
        upcoming = scene.clip && i + 1 < totalFrames ? scene.clip.next(i + 1) : null
      }
      drawFrame(ctx, scene, i, clipFrame)
      await video.add(i / FPS, 1 / FPS)
      await feedAudio(i / FPS + 1)
      if (i % 6 === 0) onProgress(0.12 + 0.86 * (i / totalFrames))
    }
    buffer = await rendering
    await feedAudio(Infinity)
    await output.finalize()
  } catch (err) {
    if (output.state !== 'finalized') await output.cancel().catch(() => {})
    throw err
  } finally {
    scene.clip?.close()
  }

  const data = output.target.buffer
  if (!data) throw new Error(tr('Could not make the video.'))
  onProgress(1)
  return {
    kind: 'video',
    blob: new Blob([data], { type: 'video/mp4' }),
    fileName: `${fileStem(r)}.mp4`,
    mimeType: 'video/mp4',
  }
}

/**
 * The recitation's English video, already made in the cloud (lib/qari-cloud-video): downloaded,
 * not made. Full HD and a fraction of the size the phone would make; throws if it cannot be had,
 * and the phone then makes it itself.
 */
export async function downloadReadyVideo(
  r: Recitation,
  url: string,
  onProgress: Progress,
  signal?: AbortSignal
): Promise<ShareMedia> {
  onProgress(0.02)
  const res = await fetch(url, { signal, cache: 'force-cache' })
  if (!res.ok || !res.body) throw new Error(`video ${res.status}`)
  const total = Number(res.headers.get('content-length')) || 0
  const reader = res.body.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value as Uint8Array<ArrayBuffer>)
    received += value.length
    if (total) onProgress(0.02 + 0.98 * Math.min(1, received / total))
  }
  throwIfCancelled(signal)
  if (!received) throw new Error('empty video')
  onProgress(1)
  return {
    kind: 'video',
    blob: new Blob(parts, { type: 'video/mp4' }),
    fileName: `${fileStem(r)}.mp4`,
    mimeType: 'video/mp4',
  }
}

/* ------------------------------------------------------------ handing over */

export function recitationLink(r: Pick<Recitation, 'id' | 'userUsername'>): string {
  return `${window.location.origin}/qari/${encodeURIComponent(r.userUsername)}?r=${r.id}`
}

export function canShareMedia(media: ShareMedia): boolean {
  if (typeof navigator === 'undefined' || !navigator.canShare) return false
  try {
    return navigator.canShare({ files: [new File([media.blob], media.fileName, { type: media.mimeType })] })
  } catch {
    return false
  }
}

/**
 * Hand the file to the phone's share sheet. Call this straight from a tap:
 * phones only open the sheet inside a fresh gesture, which is why making the
 * file and sharing it are two separate steps.
 */
export async function shareMedia(media: ShareMedia, r: Recitation): Promise<'shared' | 'saved'> {
  const file = new File([media.blob], media.fileName, { type: media.mimeType })
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: `${r.userName} — ${r.title}`,
        text: `${r.userName} — ${r.title}\n${recitationLink(r)}`,
      })
      return 'shared'
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'shared'
      throw err
    }
  }
  saveMedia(media)
  return 'saved'
}

/** Download the file to the device, for uploading from the gallery or files later. */
export function saveMedia(media: ShareMedia): void {
  const url = URL.createObjectURL(media.blob)
  const link = document.createElement('a')
  link.href = url
  link.download = media.fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Clipboard access needs a secure page; the old copy command still works everywhere else. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to the old way.
  }
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.appendChild(field)
  field.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  field.remove()
  return ok
}
