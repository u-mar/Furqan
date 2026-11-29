/**
 * A recitation with its room already in it, made on the phone before it plays.
 *
 * The room (the reverb a reciter publishes with) used to be worked out live, as the recitation
 * played. That is real work every few milliseconds, and when the phone is busy with something else
 * too (the video behind a recitation in the full-screen view) it falls behind and the voice
 * crackles. Worked out once instead, ahead of time, and kept as an ordinary audio file, there is
 * nothing left to fall behind: playing it is no more work than any other file.
 *
 * Made with the same mixer as live playback and as sharing (lib/audio-space.ts), so it sounds the
 * same. Phones that cannot encode AAC themselves, and very long takes, keep the live room.
 */

import { createSpaceMixer, findSpace, type SpaceId } from '@/lib/audio-space'
import { sliceBuffer } from '@/lib/qari-mp3'
import { prefetchRecitationAudio, type Recitation } from '@/lib/qari'

const RATE = 44100
/** Longer takes keep the live room: the whole recording is held in memory while it is made. */
export const ROOM_MAX_SECONDS = 240
/** How long the room rings on after the last word. */
const TAIL_SECONDS = 2.5
/** Made files kept, most recently played last. */
const KEEP = 6

const ready = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()
/** One at a time: two being made at once would be the very load this is meant to take away. */
let queue: Promise<unknown> = Promise.resolve()
/** The one playing now, which must not be let go of while the element reads it. */
let inUse: string | null = null
let aacReady: Promise<boolean> | null = null

type RoomRecitation = Pick<Recitation, 'id' | 'audioUrl' | 'space' | 'durationSec'>

/** Whether `r` was published with a room at all (a dry one plays as it is). */
export function hasRoom(r: Pick<Recitation, 'space'>): boolean {
  const space = findSpace(r.space as SpaceId)
  return space.seconds > 0 && space.wet > 0
}

/** Whether it is short enough, and the phone able, to be made ahead. */
export function canMakeRoom(r: RoomRecitation): boolean {
  return hasRoom(r) && typeof OfflineAudioContext !== 'undefined' && (r.durationSec || 0) <= ROOM_MAX_SECONDS
}

/** The made file for `id`, if it is ready. */
export function roomedUrl(id: string): string | null {
  const url = ready.get(id)
  if (!url) return null
  // Kept in the order they were last wanted.
  ready.delete(id)
  ready.set(id, url)
  return url
}

/** Told which one the player is reading, so it is never let go of mid-play. */
export function markRoomInUse(id: string | null): void {
  inUse = id
}

/** Starts making `r` with its room (or joins the making already under way); null where it cannot be. */
export function makeRoom(r: RoomRecitation): Promise<string | null> {
  if (!canMakeRoom(r)) return Promise.resolve(null)
  const done = ready.get(r.id)
  if (done) return Promise.resolve(done)
  let job = pending.get(r.id)
  if (!job) {
    job = queue.then(() => make(r)).catch(() => null)
    queue = job
    pending.set(r.id, job)
    void job.finally(() => pending.delete(r.id))
  }
  return job
}

function canEncodeAac(): Promise<boolean> {
  if (!aacReady) {
    aacReady = import('mediabunny')
      .then((mb) => mb.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: RATE }))
      .catch(() => false)
  }
  return aacReady
}

async function make(r: RoomRecitation): Promise<string | null> {
  // Encoding MP3 in software instead would take longer than the live room costs.
  if (!(await canEncodeAac())) return null
  const blob = await prefetchRecitationAudio(r)
  if (!blob || blob.size === 0) return null

  const dry = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer())
  if (dry.duration > ROOM_MAX_SECONDS + 1) return null
  const ctx = new OfflineAudioContext(2, Math.ceil((dry.duration + TAIL_SECONDS) * RATE), RATE)
  const source = ctx.createBufferSource()
  source.buffer = dry
  const mixer = createSpaceMixer(ctx, source)
  mixer.setSpace(findSpace(r.space as SpaceId))
  mixer.output.connect(ctx.destination)
  source.start()
  const rendered = await ctx.startRendering()

  const mb = await import('mediabunny')
  const output = new mb.Output({ format: new mb.Mp4OutputFormat(), target: new mb.BufferTarget() })
  const track = new mb.AudioBufferSource({ codec: 'aac', bitrate: 128_000 })
  output.addAudioTrack(track)
  await output.start()
  // In pieces, as the recorder does, so the encoder is never handed minutes of audio at once.
  const chunk = RATE * 2
  for (let start = 0; start < rendered.length; start += chunk) {
    await track.add(sliceBuffer(rendered, start, Math.min(rendered.length, start + chunk)))
  }
  await output.finalize()
  const data = output.target.buffer
  if (!data) return null

  const url = URL.createObjectURL(new Blob([data], { type: 'audio/mp4' }))
  ready.set(r.id, url)
  // The oldest go, except the one playing.
  for (const [id, old] of ready) {
    if (ready.size <= KEEP) break
    if (id === inUse || id === r.id) continue
    ready.delete(id)
    URL.revokeObjectURL(old)
  }
  return url
}
