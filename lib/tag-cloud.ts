// The tags that the published content of one kind (/videos, /podcasts…) has, with how much content each has.
// Pure helpers; the counts come from the database (lib/data/tag-stats.ts) and the listing pages show the topics among them (lib/topics.ts).

import { tagDisplayName } from '@/lib/tag-name'

export type CloudTag = { slug: string; name: string; count: number; isTopic: boolean }

/** One tag with its count of content, as the database gives it */
export type CloudRow = { slug: string; names?: Record<string, string> | null; is_topic?: boolean | null; content_count: number }

/** Names the tags in the reader's language, most used first, and keeps the most used `limit`, then lists them alphabetically */
export function buildTagCloud(rows: CloudRow[], locale: string, limit = 1000): CloudTag[] {
  return rows
    .map((row) => ({ slug: row.slug, name: tagDisplayName(row.names, locale, row.slug), count: row.content_count, isTopic: !!row.is_topic }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale))
    .slice(0, limit)
    .sort((a, b) => a.name.localeCompare(b.name, locale))
}
