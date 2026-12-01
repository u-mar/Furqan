import { NextRequest, NextResponse, after } from 'next/server'
import { FOR_YOU_LOVED, FOR_YOU_NEWEST, forYouOrder } from '@/lib/qari-foryou'
import { parseVerseTimeline } from '@/lib/qari-verse-timeline'
import { prisma } from '@/lib/prisma'
import { ownsUsername } from '@/lib/qari-owner'
import { isAdminRequestAuthenticated } from '@/lib/admin-auth-server'
import { likedIdsFor, toClientRecitation, verifiedUsernamesFor } from '@/lib/qari-serialize'
import {
  joinAudioPieces,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_PIECES,
  MAX_DURATION_SEC,
  MAX_IMAGE_BYTES,
  putAudio,
  putImage,
  removeAudioPieces,
} from '@/lib/qari-storage'
import { mayUploadRecordings } from '@/lib/qari-upload-access'
import { isSheikhId, matchSheikh } from '@/lib/sheikhs'
import { isVideoBackgroundId } from '@/lib/qari-backgrounds'
import { blockedUsernamesFor } from '@/lib/qari-blocks-server'
import { searchRecitationIds } from '@/lib/qari-search-server'
import { isGuestId } from '@/lib/guest-id'
import { warmRecitationCaptions } from '@/lib/part-translation-store'
import { requestCloudVideo } from '@/lib/qari-cloud-video'

export const runtime = 'nodejs'

const FEED_PAGE_SIZE = 20
const MAX_PEAKS = 64
const ALLOWED_MIME = ['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav']

const MAX_TAGS = 6
const MAX_TAG_LEN = 24

function clean(value: FormDataEntryValue | null, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/**
 * Accepts whatever shape the reciter typed — "#tajweed, baqarah  #night" —
 * and returns a tidy, de-duplicated list with no '#' and no empties.
 */
function parseHashtags(raw: string): string[] {
  const seen = new Set<string>()
  for (const piece of raw.split(/[\s,]+/)) {
    const tag = piece
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9_؀-ۿ]/g, '')
      .slice(0, MAX_TAG_LEN)
    if (tag) seen.add(tag)
    if (seen.size >= MAX_TAGS) break
  }
  return [...seen]
}

/** A waveform sent from the phone: at most MAX_PEAKS whole numbers from 0 to 100. */
function parsePeaks(raw: string): number[] {
  try {
    const value: unknown = JSON.parse(raw || '[]')
    if (!Array.isArray(value)) return []
    return value
      .slice(0, MAX_PEAKS)
      .map((n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0))))
  } catch {
    return []
  }
}


/**
 * GET /api/qari?sort=recent|top|foryou&seed=&user=username&likedBy=userId&imitating=sheikhId
 *   &following=1&viewerId=&guestId=&q=&skip=&take=
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const sortParam = searchParams.get('sort')
  const sort = sortParam === 'top' ? 'top' : sortParam === 'foryou' ? 'foryou' : 'recent'
  const seed = (searchParams.get('seed') || 'naba').slice(0, 40)
  const username = searchParams.get('user')?.trim()
  const viewerId = searchParams.get('viewerId')?.trim()
  const likedBy = searchParams.get('likedBy')?.trim()
  const query = searchParams.get('q')?.trim().slice(0, 60)
  const imitatingParam = searchParams.get('imitating')?.trim() ?? ''
  const imitating = isSheikhId(imitatingParam) ? imitatingParam : null
  const onlyFollowing = searchParams.get('following') === '1'
  const skip = Math.max(0, Number(searchParams.get('skip') || '0'))
  const take = Math.min(50, Math.max(1, Number(searchParams.get('take') || FEED_PAGE_SIZE)))
  // A search for "#tajweed" should find the tag, not the literal text.
  const tagQuery = query?.startsWith('#') ? query.slice(1).toLowerCase() : null
  // "sheikh sufi" also finds everything imitating him.
  const sheikhQuery = query && !imitating ? matchSheikh(query) : null

  try {
    // People this viewer blocked are left out everywhere; their own profile shows nothing.
    const blocked = await blockedUsernamesFor(viewerId)
    if (username && blocked.includes(username.toLowerCase())) return NextResponse.json({ items: [], hasMore: false })

    // Only the people this viewer follows.
    let followingFilter: { userUsername: { in: string[] } } | null = null
    if (onlyFollowing) {
      if (!viewerId) return NextResponse.json({ items: [], hasMore: false })
      const follows = await prisma.qariFollow.findMany({
        where: { followerId: viewerId },
        select: { followingUsername: true },
      })
      if (follows.length === 0) return NextResponse.json({ items: [], hasMore: false })
      followingFilter = { userUsername: { in: follows.map((f) => f.followingUsername) } }
    }

    // The favourites tab: the ids this user has hearted. Collected first so
    // the recitations themselves are still one findMany.
    let likedFilter: { id: { in: string[] } } | null = null
    if (likedBy) {
      const likes = await prisma.recitationLike.findMany({
        where: { userId: likedBy },
        select: { recitationId: true },
      })
      if (likes.length === 0) {
        return NextResponse.json({ items: [], hasMore: false })
      }
      likedFilter = { id: { in: likes.map((l) => l.recitationId) } }
    }

    // Matches a reciter's name or handle, what they called the recording, or
    // one of its hashtags.
    const search = tagQuery
      ? {
          OR: [
            { hashtags: { has: tagQuery } },
            ...(sheikhQuery ? [{ imitating: sheikhQuery.id }] : []),
          ],
        }
      : query
        ? {
            OR: [
              { userName: { contains: query, mode: 'insensitive' as const } },
              { userUsername: { contains: query, mode: 'insensitive' as const } },
              { title: { contains: query, mode: 'insensitive' as const } },
              { hashtags: { has: query.toLowerCase() } },
              ...(sheikhQuery ? [{ imitating: sheikhQuery.id }] : []),
            ],
          }
        : {}

    // Private recordings belong to their reciter alone. They surface only on
    // that person's own profile, and only once the server has confirmed the
    // caller really is them — or to the admin on that profile, who may change
    // who can hear them and so has to be able to find them again.
    const ownProfile =
      Boolean(username) &&
      ((Boolean(viewerId) && (await ownsUsername(username!, viewerId!))) || (await isAdminRequestAuthenticated(request)))

    const where = {
      hidden: false,
      // Every row carries `isPrivate` — the ones made before it existed were
      // backfilled to false. Prisma on MongoDB cannot match an absent field,
      // so this has to stay true of anything written here.
      ...(ownProfile ? {} : { isPrivate: false }),
      ...(username ? { userUsername: username } : {}),
      ...(followingFilter ?? {}),
      ...(imitating ? { imitating } : {}),
      ...(likedFilter ?? {}),
      ...search,
      ...(blocked.length ? { AND: [{ userUsername: { notIn: blocked } }] } : {}),
    }

    // A plain search across Qari: close matches count too, ranked best first (lib/qari-search-server.ts).
    const fuzzy = Boolean(query) && !tagQuery && !username && !likedBy && !onlyFollowing && !imitating

    let recitations
    if (fuzzy) {
      const ids = (await searchRecitationIds(query!, { blocked, sheikhId: sheikhQuery?.id })).slice(skip, skip + take)
      const rows = ids.length ? await prisma.recitation.findMany({ where: { id: { in: ids }, hidden: false, isPrivate: false } }) : []
      const byId = new Map(rows.map((r) => [r.id, r]))
      recitations = ids.map((id) => byId.get(id)).filter((r): r is (typeof rows)[number] => Boolean(r))
    } else if (sort === 'foryou') {
      // A mix drawn by weight (lib/qari-foryou.ts): the pool's few fields first, then only the page's rows.
      const fields = { id: true, userUsername: true, likeCount: true, playCount: true, createdAt: true } as const
      const [newest, loved] = await Promise.all([
        prisma.recitation.findMany({ where, select: fields, orderBy: { createdAt: 'desc' }, take: FOR_YOU_NEWEST }),
        prisma.recitation.findMany({ where, select: fields, orderBy: { likeCount: 'desc' }, take: FOR_YOU_LOVED }),
      ])
      const pool = [...new Map([...newest, ...loved].map((c) => [c.id, c])).values()]
      const ids = forYouOrder(pool, seed).slice(skip, skip + take)
      const rows = await prisma.recitation.findMany({ where: { id: { in: ids } } })
      const byId = new Map(rows.map((r) => [r.id, r]))
      recitations = ids.map((id) => byId.get(id)).filter((r): r is (typeof rows)[number] => Boolean(r))
    } else {
      recitations = await prisma.recitation.findMany({
        where,
        orderBy: sort === 'top' ? [{ likeCount: 'desc' }, { createdAt: 'desc' }] : { createdAt: 'desc' },
        skip,
        take,
      })
    }

    // Someone without an account sees their own hearts too, by their phone's guest id.
    const guestId = searchParams.get('guestId')?.trim()
    const likerId = viewerId || (isGuestId(guestId) ? guestId : null)
    const [likedIds, verified] = await Promise.all([
      likedIdsFor(likerId, recitations.map((r) => r.id)),
      verifiedUsernamesFor(recitations.map((r) => r.userUsername)),
    ])

    return NextResponse.json({
      items: recitations.map((r) => toClientRecitation(r, likedIds.has(r.id), verified.has(r.userUsername))),
      hasMore: recitations.length === take,
    })
  } catch (err) {
    console.error('[qari] feed failed:', err)
    return NextResponse.json({ error: 'Could not load recitations.' }, { status: 500 })
  }
}

/** POST /api/qari — publish a recording (multipart form). */
const VERSE_KEY_ONLY_RE = /^\d{1,3}:\d{1,3}$/
const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp']

/** An ayah card from the Read screen's share page, posted as a picture. */
async function postAyahCard(form: FormData, request: NextRequest): Promise<NextResponse> {
  const file = form.get('image')
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: 'No picture was attached.' }, { status: 400 })
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return NextResponse.json({ error: 'That picture is too large.' }, { status: 413 })
  }
  const mimeType = (file.type || 'image/jpeg').split(';')[0]
  if (!ALLOWED_IMAGE_MIME.includes(mimeType)) {
    return NextResponse.json({ error: 'Unsupported picture format.' }, { status: 415 })
  }

  const userId = clean(form.get('userId'), 64)
  const userName = clean(form.get('userName'), 60)
  const userUsername = clean(form.get('userUsername'), 40)
  if (!userId || !userUsername) {
    return NextResponse.json({ error: 'Sign in to post.' }, { status: 401 })
  }
  // Only on your own profile (the id must be the one this username's account answers to), or by the admin.
  if (!(await ownsUsername(userUsername.toLowerCase(), userId)) && !(await isAdminRequestAuthenticated(request))) {
    return NextResponse.json({ error: 'Sign in to post.' }, { status: 401 })
  }

  const verseKey = clean(form.get('verseKey'), 7)
  if (!VERSE_KEY_ONLY_RE.test(verseKey)) {
    return NextResponse.json({ error: 'Which ayah is this?' }, { status: 400 })
  }
  const title = clean(form.get('title'), 80) || verseKey

  const buffer = Buffer.from(await file.arrayBuffer())
  const imageId = await putImage(buffer, { filename: `${userUsername}-ayah-${Date.now()}`, mimeType })

  const created = await prisma.recitation.create({
    data: {
      kind: 'ayah',
      userId,
      userName: userName || userUsername,
      userUsername,
      imageId,
      verseKey,
      mimeType,
      durationSec: 0,
      sizeBytes: buffer.length,
      title,
      hashtags: parseHashtags(clean(form.get('hashtags'), 200)),
      isPrivate: clean(form.get('isPrivate'), 5) === 'true',
      peaks: [],
      caption: clean(form.get('caption'), 280),
    },
  })
  return NextResponse.json({ id: created.id }, { status: 201 })
}

export async function POST(request: NextRequest) {
  try {
    const form = await request.formData()
    if (clean(form.get('kind'), 10) === 'ayah') return await postAyahCard(form, request)
    const attached = form.get('audio')
    const file = attached instanceof File ? attached : null
    // A longer recording arrives in pieces beforehand (app/api/qari/audio-piece); this says which.
    const uploadId = clean(form.get('audioUpload'), 64)
    const pieceCount = Number(form.get('audioPieces'))
    const pieced = !file && Boolean(uploadId) && Number.isInteger(pieceCount) && pieceCount > 0 && pieceCount <= MAX_AUDIO_PIECES

    if (!file && !pieced) {
      return NextResponse.json({ error: 'No audio was attached.' }, { status: 400 })
    }
    if (file?.size === 0) {
      return NextResponse.json({ error: 'The recording is empty.' }, { status: 400 })
    }
    if (file && file.size > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: 'That recording is too long to upload.' }, { status: 413 })
    }

    const mimeType = ((file ? file.type : clean(form.get('audioType'), 60)) || 'audio/webm').split(';')[0]
    if (!ALLOWED_MIME.includes(mimeType)) {
      return NextResponse.json({ error: 'Unsupported audio format.' }, { status: 415 })
    }

    const userId = clean(form.get('userId'), 64)
    const userName = clean(form.get('userName'), 60)
    const userUsername = clean(form.get('userUsername'), 40)
    if (!userId || !userUsername) {
      return NextResponse.json({ error: 'Sign in to publish a recitation.' }, { status: 401 })
    }
    // Only on your own profile (the id must be the one this username's account answers to), or by the admin.
    if (!(await ownsUsername(userUsername.toLowerCase(), userId)) && !(await isAdminRequestAuthenticated(request))) {
      return NextResponse.json({ error: 'Sign in to publish a recitation.' }, { status: 401 })
    }

    // A file made outside the app is only for accounts the admin has approved.
    if (clean(form.get('source'), 10) === 'upload' && !(await mayUploadRecordings(request, userUsername, userId))) {
      return NextResponse.json({ error: 'Uploading files is not turned on for this account.' }, { status: 403 })
    }

    const title = clean(form.get('title'), 80)
    const space = clean(form.get('space'), 16) || 'clean'
    const hashtags = parseHashtags(clean(form.get('hashtags'), 200))
    const isPrivate = clean(form.get('isPrivate'), 5) === 'true'
    const imitatingRaw = clean(form.get('imitating'), 40)
    const imitating = isSheikhId(imitatingRaw) ? imitatingRaw : null
    const peaks = parsePeaks(clean(form.get('peaks'), 1200))
    const backgroundRaw = clean(form.get('background'), 80)
    const background = isVideoBackgroundId(backgroundRaw) ? backgroundRaw : null
    const durationSec = Math.round(Number(form.get('durationSec') || 0))
    if (!title) {
      return NextResponse.json({ error: 'Give your recitation a title.' }, { status: 400 })
    }
    if (durationSec <= 0 || durationSec > MAX_DURATION_SEC) {
      return NextResponse.json({ error: 'Recording length is out of range.' }, { status: 400 })
    }
    const verseTimelineRaw = form.get('verseTimeline')
    const verseTimeline = parseVerseTimeline(
      typeof verseTimelineRaw === 'string' ? verseTimelineRaw : '',
      durationSec
    )

    const buffer = file ? Buffer.from(await file.arrayBuffer()) : await joinAudioPieces(userUsername, uploadId, pieceCount)
    if (!buffer) {
      return NextResponse.json({ error: 'Part of the recording did not arrive. Try again.' }, { status: 400 })
    }
    if (buffer.length > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: 'That recording is too long to upload.' }, { status: 413 })
    }
    const audioId = await putAudio(buffer, {
      filename: `${userUsername}-${Date.now()}`,
      mimeType,
    })

    const created = await prisma.recitation.create({
      data: {
        userId,
        userName: userName || userUsername,
        userUsername,
        audioId,
        mimeType,
        durationSec,
        sizeBytes: buffer.length,
        title,
        space,
        hashtags,
        isPrivate,
        // Left off entirely rather than stored as null, so "imitating anyone"
        // stays a plain equality match on MongoDB.
        ...(imitating ? { imitating } : {}),
        peaks,
        // Left off entirely rather than stored as an empty array, matching
        // `imitating` above — keeps rows from before this existed and rows
        // genuinely marked with nothing indistinguishable, which is fine
        // since both read back as "no caption text to show."
        ...(verseTimeline.length ? { verseTimeline } : {}),
        ...(background ? { background } : {}),
        caption: clean(form.get('caption'), 280),
      },
    })

    // Once the reciter has their answer: the translation of every phrase the video view will
    // show, worked out now by the AI and kept, so no viewer waits for it.
    if (verseTimeline.length) after(() => warmRecitationCaptions(verseTimeline.map((entry) => entry.verseKey)))
    if (pieced) after(() => removeAudioPieces(userUsername, uploadId))
    // Its English share video, made in the cloud while nobody waits (lib/qari-cloud-video).
    if (!isPrivate) after(() => requestCloudVideo(created.id))

    return NextResponse.json({ id: created.id }, { status: 201 })
  } catch (err) {
    console.error('[qari] publish failed:', err)
    return NextResponse.json({ error: 'Could not publish the recitation.' }, { status: 500 })
  }
}
