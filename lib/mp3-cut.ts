/**
 * Cutting a stretch out of an MP3 without decoding it: an MP3 is a run of small frames (about
 * 26 ms each), each playable on its own, so the frames from one time to another are themselves a
 * valid MP3. Used to make a Qari post from part of a Listen qari's surah (the admin's "Make a Qari
 * video"), keeping the quality the check saved it at, with no encoder on the server.
 */

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12000, 8000], // MPEG 2.5
}

interface Frame {
  offset: number
  length: number
  /** Seconds from the start of the file. */
  at: number
  seconds: number
}

/** A Layer III frame header at `i`: its length and how long it plays, or null when there is none. */
function readHeader(data: Uint8Array, i: number): { length: number; seconds: number } | null {
  if (i + 4 > data.length || data[i] !== 0xff || (data[i + 1] & 0xe0) !== 0xe0) return null
  const version = (data[i + 1] >> 3) & 3
  const layer = (data[i + 1] >> 1) & 3
  if (version === 1 || layer !== 1) return null
  const bitrateIndex = data[i + 2] >> 4
  const rateIndex = (data[i + 2] >> 2) & 3
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null
  const rate = RATES[version][rateIndex]
  const bitrate = (version === 3 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex] * 1000
  const padding = (data[i + 2] >> 1) & 1
  const samples = version === 3 ? 1152 : 576
  const length = Math.floor(((samples / 8) * bitrate) / rate) + padding
  return length > 4 ? { length, seconds: samples / rate } : null
}

/** Where the audio starts: after an ID3v2 tag, if there is one. */
function audioStart(data: Uint8Array): number {
  if (data.length < 10 || data[0] !== 0x49 || data[1] !== 0x44 || data[2] !== 0x33) return 0
  const size = ((data[6] & 0x7f) << 21) | ((data[7] & 0x7f) << 14) | ((data[8] & 0x7f) << 7) | (data[9] & 0x7f)
  const footer = data[5] & 0x10 ? 10 : 0
  return 10 + size + footer
}

/** The "Xing"/"Info" frame some encoders put first: it describes the whole file, so it is left out of a cut. */
function isInfoFrame(data: Uint8Array, frame: Frame): boolean {
  const end = Math.min(frame.offset + 48, frame.offset + frame.length)
  for (let i = frame.offset + 4; i + 4 <= end; i++) {
    const tag = String.fromCharCode(data[i], data[i + 1], data[i + 2], data[i + 3])
    if (tag === 'Xing' || tag === 'Info') return true
  }
  return false
}

function frames(data: Uint8Array): Frame[] {
  const out: Frame[] = []
  let i = audioStart(data)
  let at = 0
  let lost = 0
  while (i + 4 <= data.length) {
    const header = readHeader(data, i)
    // Not a frame here (junk, or a tag at the end): step on until the frames pick up again.
    if (!header || i + header.length > data.length) {
      i++
      if (++lost > 64 * 1024) break
      continue
    }
    lost = 0
    out.push({ offset: i, length: header.length, at, seconds: header.seconds })
    at += header.seconds
    i += header.length
  }
  if (out.length && isInfoFrame(data, out[0])) {
    const first = out.shift()!
    for (const f of out) f.at -= first.seconds
  }
  return out
}

/**
 * The part of `mp3` from `fromSeconds` to `toSeconds`, as an MP3 of its own, with when it really
 * starts (to the frame) and how long it is. Two frames are kept before the start: a frame may lean
 * on the data of the one before it, and without them the first word could begin with a click.
 */
export function cutMp3(mp3: Uint8Array, fromSeconds: number, toSeconds: number): { data: Buffer; startSeconds: number; seconds: number } | null {
  const all = frames(mp3)
  if (!all.length) return null
  let first = all.findIndex((f) => f.at + f.seconds > fromSeconds)
  if (first < 0) return null
  first = Math.max(0, first - 2)
  let last = first
  while (last + 1 < all.length && all[last + 1].at < toSeconds) last++
  const kept = all.slice(first, last + 1)
  const data = Buffer.concat(kept.map((f) => mp3.subarray(f.offset, f.offset + f.length)))
  const startSeconds = kept[0].at
  const seconds = kept[kept.length - 1].at + kept[kept.length - 1].seconds - startSeconds
  return { data, startSeconds, seconds }
}
