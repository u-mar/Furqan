import { isListenQariId } from '@/lib/listen-qaris'

const STORAGE_KEY = 'muyassar_favorite_reciters'
const EVENT_NAME = 'reciter-favorites-changed'

/**
 * You can keep a small, curated bench of favorites — not the whole list. Six of the well-known
 * reciters (Listen's "International reciters") and, apart from those, six of the verified qaris
 * the admin added ("Local reciters").
 */
export const MAX_FAVORITE_RECITERS = 6

/** Whether two reciters count towards the same six favourites. */
export function sameFavoriteGroup(a: string, b: string): boolean {
  return isListenQariId(a) === isListenQariId(b)
}

/** How many of `ids` share `id`'s six. */
export function favoritesInGroup(ids: string[], id: string): number {
  return ids.filter((existing) => sameFavoriteGroup(existing, id)).length
}

/** Shown until the user customizes their favorites — they're free to unfavorite any of these. */
const DEFAULT_FAVORITE_RECITER_IDS = [
  'ajmi',
  'soufi',
  'abdul_rahman_musaad',
  'nourin_siddig',
  'hassan_al_wajdi',
  'yusuf_kalo',
]

/**
 * Defaults added later, as [reciter, the mark that it was done]. Someone who had already chosen
 * their favourites gets the new one once, at the end, when there is room for it; one taken out by
 * hand is never put back.
 */
const ADDED_DEFAULTS: Array<[string, string]> = [['yusuf_kalo', 'muyassar_favorite_reciters_added_v1']]

/**
 * Defaults that were later replaced, as [old, new, the mark that it was done].
 * Someone who saved their favorites while the old default was in the list gets
 * the new one once, in the same place, instead of keeping a reciter the app no
 * longer suggests. Each has its own mark, so a later swap still reaches people
 * who had the earlier one, and a reciter put back by hand is never swapped again.
 */
const REPLACED_DEFAULTS: Array<[string, string, string]> = [
  ['hazaa_balushi', 'hassan_al_wajdi', 'muyassar_favorite_reciters_replaced_v1'],
  ['idris_abkar', 'abdul_rahman_musaad', 'muyassar_favorite_reciters_replaced_v2'],
]

function applyReplacedDefaults(ids: string[]): string[] {
  let next = ids
  for (const [from, to, mark] of REPLACED_DEFAULTS) {
    if (localStorage.getItem(mark)) continue
    localStorage.setItem(mark, '1')
    if (!next.includes(from)) continue
    next = next.includes(to) ? next.filter((id) => id !== from) : next.map((id) => (id === from ? to : id))
  }
  for (const [id, mark] of ADDED_DEFAULTS) {
    if (localStorage.getItem(mark)) continue
    localStorage.setItem(mark, '1')
    if (!next.includes(id) && favoritesInGroup(next, id) < MAX_FAVORITE_RECITERS) next = [...next, id]
  }
  if (next !== ids) localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  return next
}

function readIds(): string[] {
  if (typeof window === 'undefined') return DEFAULT_FAVORITE_RECITER_IDS
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return DEFAULT_FAVORITE_RECITER_IDS
    const parsed = JSON.parse(raw) as unknown
    const ids = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
    return applyReplacedDefaults(ids)
  } catch {
    return DEFAULT_FAVORITE_RECITER_IDS
  }
}

function writeIds(ids: string[]): void {
  if (typeof window === 'undefined') return
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ids))
  window.dispatchEvent(new CustomEvent<string[]>(EVENT_NAME, { detail: ids }))
}

export function getFavoriteReciterIds(): string[] {
  return readIds()
}

export function isFavoriteReciter(id: string): boolean {
  return readIds().includes(id)
}

/** Returns false (and leaves favorites unchanged) once MAX_FAVORITE_RECITERS is reached. */
export function addFavoriteReciter(id: string): boolean {
  const ids = readIds()
  if (ids.includes(id)) return true
  if (favoritesInGroup(ids, id) >= MAX_FAVORITE_RECITERS) return false
  writeIds([id, ...ids])
  return true
}

export function removeFavoriteReciter(id: string): string[] {
  const next = readIds().filter((existing) => existing !== id)
  writeIds(next)
  return next
}

/**
 * Toggle a reciter's favorite state.
 * Returns the new favorite/unfavorite status — stays `false` (no-op) if you're
 * trying to add a 6th favorite past the MAX_FAVORITE_RECITERS cap.
 */
export function toggleFavoriteReciter(id: string): boolean {
  if (isFavoriteReciter(id)) {
    removeFavoriteReciter(id)
    return false
  }
  return addFavoriteReciter(id)
}

export const RECITER_FAVORITES_EVENT = EVENT_NAME
