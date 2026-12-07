import { AsyncLocalStorage } from 'node:async_hooks'
import { revalidateTag } from 'next/cache'
import { createClient } from '@supabase/supabase-js'

/**
 * Remembering database answers for visitors who are not signed in.
 *
 * Why: without this, every page view (readers and search-engine bots alike) asked Supabase again for
 * everything on the page, about 21,000 requests a day, which went over the free plan's 5 GB a month of
 * data sent out (egress). Visitors who are not signed in all see the same published content, so one
 * answer can serve all of them for a few minutes.
 *
 * - Only reads (GET) of the database API (/rest/v1/) by visitors WITHOUT a session are remembered.
 *   Signed-in people (editors, authors, readers with an account) always get live data.
 * - Anything saved through the server (server actions, API routes) clears the remembered answers, so a
 *   published change shows for everyone on the next visit. Saves made straight from the browser show
 *   within PUBLIC_CACHE_SECONDS at most. Saves of an unpublished item (an editor's autosave of a draft)
 *   clear nothing, because no visitor can see the draft yet.
 * - The tag counts have their own tag (TAG_STATS_TAG). Only writes that change them clear it: tags, tag links,
 *   and content whose status, curation, kind or existence changes. Saving the text of an article does not.
 */

export const PUBLIC_CACHE_TAG = 'public-data'
export const PUBLIC_CACHE_SECONDS = 300
export const TAG_STATS_TAG = 'tag-stats'

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])
const CONTENT_TABLE = /\/rest\/v1\/content(\?|$)/

/** Whether the save running now is for an unpublished item. Set by the save action once it knows the status. */
const unpublishedSave = new AsyncLocalStorage<boolean>()

/**
 * Called by a save action once it has read the item's status, before it writes. Each server action runs in its
 * own request context, so the flag ends with the request.
 */
export function markSaveOfUnpublished(isUnpublished: boolean) {
  unpublishedSave.enterWith(isUnpublished)
}

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase()
  if (typeof input === 'object' && 'method' in input) return input.method.toUpperCase()
  return 'GET'
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

/** True for a write to a table (not a stored function call: those are mostly reads, like counters and searches). */
function isTableWrite(method: string, url: string): boolean {
  return WRITE_METHODS.has(method) && url.includes('/rest/v1/') && !url.includes('/rest/v1/rpc/')
}

/**
 * True for a write that can change the tag counts: tags and tag links always, and content when it is deleted
 * or its status, curation or kind is set. A save of the text (title, body, cover) does not change them.
 */
function changesTagStats(method: string, url: string, body: BodyInit | null | undefined): boolean {
  if (!WRITE_METHODS.has(method) || !url.includes('/rest/v1/')) return false
  if (url.includes('/rest/v1/content_tags') || url.includes('/rest/v1/tags')) return true
  if (CONTENT_TABLE.test(url)) {
    if (method === 'DELETE') return true
    return typeof body === 'string' && /"(status|is_curated|type)"/.test(body)
  }
  return false
}

/** Clear the remembered public answers. Only possible while saving (server action / API route); during a page render it is skipped. */
export function clearPublicCache() {
  try {
    revalidateTag(PUBLIC_CACHE_TAG, { expire: 0 })
  } catch {
    // Called while drawing a page (not allowed there): the answers expire on their own within PUBLIC_CACHE_SECONDS.
  }
}

function clearTagStats() {
  try {
    revalidateTag(TAG_STATS_TAG, { expire: 0 })
  } catch {
    // Same as above: the tag counts expire on their own within an hour.
  }
}

/** The clears that a successful write needs: the public answers (unless it is a draft's save) and the tag counts (when they change). */
function clearAfterWrite(method: string, url: string, body: BodyInit | null | undefined) {
  if (isTableWrite(method, url) && unpublishedSave.getStore() !== true) clearPublicCache()
  if (changesTagStats(method, url, body)) clearTagStats()
}

/** fetch for a visitor without a session: database reads are remembered; writes clear what was remembered. */
export const publicCachedFetch: typeof fetch = async (input, init) => {
  const method = methodOf(input, init)
  const url = urlOf(input)
  if (method === 'GET' && url.includes('/rest/v1/')) {
    return fetch(input, { ...init, next: { revalidate: PUBLIC_CACHE_SECONDS, tags: [PUBLIC_CACHE_TAG] } })
  }
  const res = await fetch(input, init)
  if (res.ok) clearAfterWrite(method, url, init?.body)
  return res
}

/**
 * A client for data that is the same for everybody (for example platform_settings, which anyone can read). It
 * remembers its reads even when the page is for a signed-in person, and the usual writes clear them.
 * Do not use it for rows that depend on who is asking (drafts, a person's own data).
 */
export function createSharedPublicClient() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: publicCachedFetch },
  })
}

/** fetch for signed-in people and the service-role client: never remembered, but a successful save clears the public answers. */
export const liveFetchClearingCache: typeof fetch = async (input, init) => {
  const method = methodOf(input, init)
  const url = urlOf(input)
  const res = await fetch(input, init)
  if (res.ok) clearAfterWrite(method, url, init?.body)
  return res
}
