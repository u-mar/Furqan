import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { openFile } from '@/lib/qari-storage'
import { r2PublicUrl } from '@/lib/r2'

export const runtime = 'nodejs'

const NO_CACHE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/qari/avatar/[username] — stream a profile picture.
 *
 * 404 is the normal "no picture set" answer; the UI falls back to the
 * initial, so the client never has to ask whether one exists first.
 *
 * A verified Listen qari whose account has no picture of its own shows the
 * photo the admin gave them (Admin → Listen qaris).
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ username: string }> }
) {
  const { username: raw } = await context.params
  const username = decodeURIComponent(raw).toLowerCase()

  try {
    const record = await prisma.qariAvatar.findUnique({ where: { username } })
    if (!record) {
      const qari = await prisma.listenReciter.findFirst({
        where: { username: { equals: username, mode: 'insensitive' }, photoKey: { not: null } },
        select: { photoKey: true },
      })
      // Not cached either, so a new photo from the admin shows at once.
      if (qari?.photoKey) return NextResponse.redirect(r2PublicUrl(qari.photoKey), { status: 302, headers: NO_CACHE })
      // Never cached: a picture set moments ago must appear on every screen
      // that already asked and was told there wasn't one.
      return new NextResponse(null, { status: 404, headers: NO_CACHE })
    }

    const image = await openFile(record.imageId, 'qari_avatars')
    if (!image) return new NextResponse(null, { status: 404, headers: NO_CACHE })

    return new NextResponse(image.stream as unknown as ReadableStream, {
      headers: {
        'Content-Type': image.mimeType,
        'Content-Length': String(image.length),
        // Short cache: a new picture should appear without a hard refresh.
        'Cache-Control': 'public, max-age=60, must-revalidate',
      },
    })
  } catch (err) {
    console.error('[qari] avatar fetch failed:', err)
    return new NextResponse(null, { status: 404, headers: NO_CACHE })
  }
}
