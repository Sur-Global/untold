import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const revalidateTag = vi.fn()
vi.mock('next/cache', () => ({ revalidateTag: (...a: unknown[]) => revalidateTag(...a) }))

import { publicCachedFetch, liveFetchClearingCache, markSaveOfUnpublished, PUBLIC_CACHE_TAG, PUBLIC_CACHE_SECONDS, TAG_STATS_TAG } from '@/lib/supabase/public-cache'

const BASE = 'https://x.supabase.co'
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  revalidateTag.mockReset()
  fetchMock = vi.fn(async () => new Response('[]', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

describe('publicCachedFetch (visitors without a session)', () => {
  it('remembers database reads with the public tag', async () => {
    await publicCachedFetch(`${BASE}/rest/v1/content?select=id`, { method: 'GET' })
    expect(fetchMock.mock.calls[0][1].next).toEqual({ revalidate: PUBLIC_CACHE_SECONDS, tags: [PUBLIC_CACHE_TAG] })
  })

  it('does not remember sign-in calls or counts (HEAD)', async () => {
    await publicCachedFetch(`${BASE}/auth/v1/user`, { method: 'GET' })
    await publicCachedFetch(`${BASE}/rest/v1/content?select=id`, { method: 'HEAD' })
    expect(fetchMock.mock.calls[0][1].next).toBeUndefined()
    expect(fetchMock.mock.calls[1][1].next).toBeUndefined()
  })

  it('a save clears the remembered answers; a stored-function call does not', async () => {
    await publicCachedFetch(`${BASE}/rest/v1/subscribers`, { method: 'POST' })
    expect(revalidateTag).toHaveBeenCalledWith(PUBLIC_CACHE_TAG, { expire: 0 })
    revalidateTag.mockReset()
    await publicCachedFetch(`${BASE}/rest/v1/rpc/search`, { method: 'POST' })
    expect(revalidateTag).not.toHaveBeenCalled()
  })
})

describe('liveFetchClearingCache (signed-in people, service role)', () => {
  it('never remembers reads', async () => {
    await liveFetchClearingCache(`${BASE}/rest/v1/content?select=id`, { method: 'GET' })
    expect(fetchMock.mock.calls[0][1].next).toBeUndefined()
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it('clears the public answers after a successful save, not after a failed one', async () => {
    await liveFetchClearingCache(`${BASE}/rest/v1/content?id=eq.1`, { method: 'PATCH' })
    expect(revalidateTag).toHaveBeenCalledTimes(1)
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 400 }))
    await liveFetchClearingCache(`${BASE}/rest/v1/content?id=eq.1`, { method: 'PATCH' })
    expect(revalidateTag).toHaveBeenCalledTimes(1)
  })

  it('a clear that is not allowed (while drawing a page) is skipped quietly', async () => {
    revalidateTag.mockImplementationOnce(() => { throw new Error('not allowed during render') })
    await expect(liveFetchClearingCache(`${BASE}/rest/v1/content`, { method: 'DELETE' })).resolves.toBeInstanceOf(Response)
  })
})

describe('tag counts are cleared only by the writes that change them', () => {
  const tagStatsCleared = () => revalidateTag.mock.calls.some(([tag]) => tag === TAG_STATS_TAG)

  it('a change of tags or tag links clears them', async () => {
    await liveFetchClearingCache(`${BASE}/rest/v1/content_tags?content_id=eq.1`, { method: 'DELETE' })
    expect(tagStatsCleared()).toBe(true)
    revalidateTag.mockReset()
    await liveFetchClearingCache(`${BASE}/rest/v1/tags?id=eq.1`, { method: 'PATCH', body: '{"is_topic":true}' })
    expect(tagStatsCleared()).toBe(true)
  })

  it('publishing, unpublishing, curating or deleting content clears them', async () => {
    await liveFetchClearingCache(`${BASE}/rest/v1/content?id=eq.1`, { method: 'PATCH', body: '{"status":"published","published_at":"2026-12-07"}' })
    expect(tagStatsCleared()).toBe(true)
    revalidateTag.mockReset()
    await liveFetchClearingCache(`${BASE}/rest/v1/content?id=eq.1`, { method: 'PATCH', body: '{"is_curated":true}' })
    expect(tagStatsCleared()).toBe(true)
    revalidateTag.mockReset()
    await liveFetchClearingCache(`${BASE}/rest/v1/content?id=eq.1`, { method: 'DELETE' })
    expect(tagStatsCleared()).toBe(true)
  })

  it('saving the text of an article does not clear them', async () => {
    await liveFetchClearingCache(`${BASE}/rest/v1/content?id=eq.1`, { method: 'PATCH', body: '{"read_time_minutes":4,"cover_image_url":"x.webp"}' })
    expect(tagStatsCleared()).toBe(false)
    await liveFetchClearingCache(`${BASE}/rest/v1/content_translations?content_id=eq.1`, { method: 'PATCH', body: '{"title":"Hola","body":{}}' })
    expect(tagStatsCleared()).toBe(false)
  })

  it('a failed change does not clear them', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 400 }))
    await liveFetchClearingCache(`${BASE}/rest/v1/content_tags?content_id=eq.1`, { method: 'DELETE' })
    expect(tagStatsCleared()).toBe(false)
  })

  it('applies to visitors without a session too', async () => {
    await publicCachedFetch(`${BASE}/rest/v1/content_tags?content_id=eq.1`, { method: 'POST', body: '[{}]' })
    expect(tagStatsCleared()).toBe(true)
  })
})

describe('a save of an unpublished item keeps the public answers', () => {
  afterEach(() => markSaveOfUnpublished(false))

  it('does not clear the public answers for a draft, but still does for a published item', async () => {
    markSaveOfUnpublished(true)
    await liveFetchClearingCache(`${BASE}/rest/v1/content_translations?content_id=eq.1`, { method: 'PATCH', body: '{"title":"Borrador"}' })
    expect(revalidateTag).not.toHaveBeenCalledWith(PUBLIC_CACHE_TAG, { expire: 0 })
    markSaveOfUnpublished(false)
    await liveFetchClearingCache(`${BASE}/rest/v1/content_translations?content_id=eq.1`, { method: 'PATCH', body: '{"title":"Publicado"}' })
    expect(revalidateTag).toHaveBeenCalledWith(PUBLIC_CACHE_TAG, { expire: 0 })
  })
})
