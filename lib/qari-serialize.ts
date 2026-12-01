import type { Recitation as RecitationRecord } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { r2AudioUrl } from '@/lib/qari-storage'
import { r2PublicUrl } from '@/lib/r2'

/** Which of these recitations the viewer has hearted, in one query. */
export async function likedIdsFor(viewerId: string | null | undefined, ids: string[]): Promise<Set<string>> {
  if (!viewerId || ids.length === 0) return new Set()
  const likes = await prisma.recitationLike.findMany({
    where: { userId: viewerId, recitationId: { in: ids } },
    select: { recitationId: true },
  })
  return new Set(likes.map((l) => l.recitationId))
}

/** Which of these reciters are verified, for the mark on their picture in the feed. */
export async function verifiedUsernamesFor(usernames: string[]): Promise<Set<string>> {
  const unique = [...new Set(usernames)]
  if (!unique.length) return new Set()
  const users = await prisma.user
    .findMany({ where: { username: { in: unique }, verified: true }, select: { username: true } })
    .catch(() => [])
  return new Set(users.map((u) => u.username))
}

/** The shape the app reads — no author ids, no storage handles. */
export function toClientRecitation(r: RecitationRecord, liked: boolean, verified = false) {
  return {
    id: r.id,
    kind: r.kind === 'ayah' ? ('ayah' as const) : ('recitation' as const),
    verseKey: r.verseKey ?? null,
    // Its picture through the app's own route, which hides it with the post.
    imageUrl: r.imageId ? `/api/qari/image/${r.id}` : null,
    // A recording in R2 is fetched straight from there; one still in GridFS through the app.
    audioUrl: (r.audioId && r2AudioUrl(r.audioId)) || `/api/qari/audio/${r.id}`,
    userName: r.userName,
    userUsername: r.userUsername,
    title: r.title || 'Recitation',
    space: r.space || 'clean',
    hashtags: r.hashtags ?? [],
    isPrivate: r.isPrivate === true,
    imitating: r.imitating ?? null,
    peaks: r.peaks ?? [],
    verseTimeline: Array.isArray(r.verseTimeline) ? (r.verseTimeline as { verseKey: string; atSeconds: number; words?: number[] }[]) : [],
    background: r.background ?? null,
    // The English video made ahead of time, ready to download (lib/qari-cloud-video).
    videoUrl: r.videoKey ? r2PublicUrl(r.videoKey) || null : null,
    caption: r.caption,
    durationSec: r.durationSec,
    likeCount: r.likeCount,
    playCount: r.playCount,
    createdAt: r.createdAt.toISOString(),
    liked,
    /** Its reciter is verified: the mark on their picture. */
    verified,
  }
}
