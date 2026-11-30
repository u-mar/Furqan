import { NextResponse, after, type NextRequest } from 'next/server'
import { isAdminRequestAuthenticated, unauthorizedAdminResponse } from '@/lib/admin-auth-server'
import { cutMp3 } from '@/lib/mp3-cut'
import { prisma } from '@/lib/prisma'
import { r2PublicUrl } from '@/lib/r2'
import { isVideoBackgroundId } from '@/lib/qari-backgrounds'
import { MAX_DURATION_SEC, putAudio } from '@/lib/qari-storage'
import { sanitizeVerseTimeline } from '@/lib/qari-verse-timeline'
import { requestCloudVideo } from '@/lib/qari-cloud-video'
import { warmRecitationCaptions } from '@/lib/part-translation-store'

export const runtime = 'nodejs'
export const maxDuration = 60

const SPACE_IDS = ['clean', 'reciter', 'mosque', 'none']
const MAX_TAGS = 6

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function hashtags(raw: string): string[] {
  const seen = new Set<string>()
  for (const piece of raw.split(/[\s,]+/)) {
    const tag = piece
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_؀-ۿ]/g, '')
      .slice(0, 24)
    if (tag) seen.add(tag)
    if (seen.size >= MAX_TAGS) break
  }
  return [...seen]
}

function peaks(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 64).map((n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0))))
}

/**
 * POST /api/admin/listen-qaris/:id/post
 * { surah, from, to, preview?, title, caption, hashtags, background, space, peaks }
 *
 * A Qari post for a local qari who is too busy to make one: ayat `from`–`to` of their approved
 * recording of `surah`, cut from the file Listen plays (no re-encoding), with the ayah marks the
 * check found so the video shows each ayah as it is recited. Posted on their own Qari account.
 * With `preview`, only the cut audio comes back, to listen to before posting.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!(await isAdminRequestAuthenticated(req))) return unauthorizedAdminResponse()
  const id = (await context.params).id
  if (!/^[a-f0-9]{24}$/.test(id)) return NextResponse.json({ error: 'No such qari.' }, { status: 404 })
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const surah = Number(body.surah)
  const from = Number(body.from)
  const to = Number(body.to)
  if (!Number.isInteger(surah) || !Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
    return NextResponse.json({ error: 'Choose the surah and the ayat.' }, { status: 400 })
  }

  try {
    const reciter = await prisma.listenReciter.findUnique({ where: { id } })
    if (!reciter) return NextResponse.json({ error: 'No such qari.' }, { status: 404 })
    const recording = await prisma.listenSurah.findFirst({
      where: { reciterId: id, surah, status: 'approved' },
      orderBy: { approvedAt: 'desc' },
    })
    if (!recording) return NextResponse.json({ error: 'This surah is not approved for this qari yet.' }, { status: 400 })
    const timings = (recording.timings as Record<string, [number, number]> | null) ?? {}
    const first = timings[`${surah}:${from}`]
    const last = timings[`${surah}:${to}`]
    if (!first) return NextResponse.json({ error: `Ayah ${from} has no time yet. Mark it first.` }, { status: 400 })
    if (!last) return NextResponse.json({ error: `Ayah ${to} has no time yet. Mark it first.` }, { status: 400 })
    if ((last[1] - first[0]) / 1000 > MAX_DURATION_SEC) {
      return NextResponse.json({ error: `A Qari post can be at most ${MAX_DURATION_SEC / 60} minutes. Choose fewer ayat.` }, { status: 400 })
    }

    const res = await fetch(r2PublicUrl(recording.audioKey), { cache: 'no-store' })
    if (!res.ok) return NextResponse.json({ error: 'Could not read the recording.' }, { status: 502 })
    const cut = cutMp3(new Uint8Array(await res.arrayBuffer()), first[0] / 1000, last[1] / 1000)
    if (!cut || cut.seconds < 1) return NextResponse.json({ error: 'Could not cut those ayat from the recording.' }, { status: 500 })

    if (body.preview === true) {
      return new NextResponse(new Uint8Array(cut.data), { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' } })
    }

    if (!reciter.username) return NextResponse.json({ error: 'Link this qari to their Qari account first.' }, { status: 400 })
    const account = await prisma.user.findFirst({
      where: { username: { equals: reciter.username.trim(), mode: 'insensitive' } },
      select: { id: true, name: true, username: true },
    })
    if (!account) return NextResponse.json({ error: `There is no Qari account @${reciter.username}.` }, { status: 400 })

    const title = text(body.title, 80)
    if (!title) return NextResponse.json({ error: 'Give it a title.' }, { status: 400 })
    const background = text(body.background, 80)
    const space = SPACE_IDS.includes(String(body.space)) ? String(body.space) : 'clean'
    const durationSec = Math.max(1, Math.round(cut.seconds))

    // When each word starts, as the speech service heard the cut (the admin's browser sent it there):
    // the video moves on to each phrase of a long ayah as it is said, not at a guess.
    const heard = new Map(
      sanitizeVerseTimeline(body.marked, durationSec)
        .filter((m) => m.words?.length)
        .map((m) => [m.verseKey, m.words!] as const)
    )
    // Each ayah from where it starts in the cut (the check's times, which the admin can correct), with
    // its words where the service heard them inside that ayah.
    const starts = Array.from({ length: to - from + 1 }, (_, i) => from + i)
      .map((ayah) => ({ ayah, t: timings[`${surah}:${ayah}`] }))
      .filter((m) => m.t)
      .map(({ ayah, t }) => ({
        verseKey: `${surah}:${ayah}`,
        atSeconds: Math.max(0, Math.round((t[0] / 1000 - cut.startSeconds) * 100) / 100),
        endsAt: t[1] / 1000 - cut.startSeconds,
      }))
    const timeline = sanitizeVerseTimeline(
      starts.map(({ verseKey, atSeconds, endsAt }) => {
        const words = heard.get(verseKey)
        const inside = words && words.every((w) => w >= atSeconds - 0.5 && w <= endsAt + 0.5)
        return inside ? { verseKey, atSeconds, words } : { verseKey, atSeconds }
      }),
      durationSec
    )

    const audioId = await putAudio(cut.data, { filename: `${account.username}-${Date.now()}`, mimeType: 'audio/mpeg' })
    const created = await prisma.recitation.create({
      data: {
        userId: account.id,
        userName: account.name || account.username,
        userUsername: account.username,
        audioId,
        mimeType: 'audio/mpeg',
        durationSec,
        sizeBytes: cut.data.length,
        title,
        space,
        hashtags: hashtags(text(body.hashtags, 200)),
        isPrivate: false,
        peaks: peaks(body.peaks),
        ...(timeline.length ? { verseTimeline: timeline } : {}),
        ...(isVideoBackgroundId(background) ? { background } : {}),
        caption: text(body.caption, 280),
      },
    })
    if (timeline.length) after(() => warmRecitationCaptions(timeline.map((m) => m.verseKey)))
    after(() => requestCloudVideo(created.id))
    return NextResponse.json({ id: created.id, username: account.username }, { status: 201 })
  } catch (err) {
    console.error('[admin] qari post for listen qari failed:', err)
    return NextResponse.json({ error: 'Could not post it.' }, { status: 500 })
  }
}
