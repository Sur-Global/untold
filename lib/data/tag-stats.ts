import { unstable_cache } from 'next/cache'
import { createClient } from '@supabase/supabase-js'
import { TAG_STATS_TAG } from '@/lib/supabase/public-cache'

/**
 * The tag counts of the public site, computed by the database (migration 20261207210000_tag_stats).
 * Remembered for an hour: a count can lag that long only if a change does not clear the tag (see public-cache.ts).
 * Visitors do not need a session for public tag data, so one remembered answer serves everybody.
 */

const TAG_STATS_SECONDS = 3600

export type TagStat = {
  slug: string
  names: Record<string, string> | null
  is_topic?: boolean | null
  content_count: number
}

export type TrendingTag = {
  slug: string
  names: Record<string, string> | null
  content_count: number
  score: number
}

function publicDb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/** Throws on failure, so a failed read is never remembered */
async function read<T>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await query
  if (error) throw new Error(`tag stats: ${error.message}`)
  return (data ?? []) as T
}

function remembered<Args extends unknown[], Result>(name: string, fn: (...args: Args) => Promise<Result>) {
  return unstable_cache(fn, ['tag-stats', name], { tags: [TAG_STATS_TAG], revalidate: TAG_STATS_SECONDS })
}

/** Every tag with its count of published, curated content */
export const getTagTotals = remembered('totals', (): Promise<TagStat[]> =>
  read(publicDb().from('tag_totals').select('slug, names, is_topic, content_count')),
)

/** The tags of one kind of content ('video', 'podcast', 'pill'...), most used first */
export const getTagCloud = remembered('cloud', (type: string): Promise<TagStat[]> =>
  read(publicDb().rpc('tag_cloud', { p_type: type })),
)

/** The topics that most often go with a topic, not the topic itself nor the excluded ones */
export const getRelatedTopics = remembered('related', (slug: string, exclude: string[]): Promise<TagStat[]> =>
  read(publicDb().rpc('related_topics', { p_slug: slug, p_limit: 50, p_exclude: exclude })),
)

/** The most trending topics of the site */
export const getTrendingTopics = remembered('trending', (limit: number): Promise<TrendingTag[]> =>
  read(publicDb().rpc('trending_topics', { p_limit: limit })),
)
