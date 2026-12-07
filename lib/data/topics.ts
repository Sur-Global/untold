import { splitItemTags, type TopicLink } from '@/lib/topics'
import { tagDisplayName } from '@/lib/tag-name'
import { getRelatedTopics, getTagTotals } from '@/lib/data/tag-stats'

type RawTag = { slug: string; names?: Record<string, string> | null; is_topic?: boolean | null }

/** How much published content each tag has (by slug) */
export async function loadTagCounts(): Promise<Map<string, number>> {
  const totals = await getTagTotals()
  return new Map(totals.map((tag) => [tag.slug, tag.content_count]))
}

/** The topics that appear most often together with a topic in published content (not the topic itself nor one of `exclude`), the closest first */
export async function relatedTopics(slug: string, locale: string, limit = 3, exclude: string[] = []): Promise<TopicLink[]> {
  const rows = await getRelatedTopics(slug, exclude)
  return rows
    .map((row) => ({ slug: row.slug, name: tagDisplayName(row.names, locale, row.slug), count: row.content_count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ slug: otherSlug, name }) => ({ slug: otherSlug, name }))
}

/** The topic that appears most often together with a topic, in published content (not one of `exclude`) */
export async function mostRelatedTopic(slug: string, locale: string, exclude: string[] = []): Promise<TopicLink | null> {
  return (await relatedTopics(slug, locale, 1, exclude))[0] ?? null
}

/**
 * The tags of a piece of content as it shows them: its main topic, one to explore also and the other tags.
 * With a single topic, the suggestion is the topic that most often goes with it.
 */
export async function loadContentTopics(tags: RawTag[], locale: string) {
  const counts = await loadTagCounts()
  const split = splitItemTags(tags, counts, locale)
  if (split.primary && !split.related) {
    split.related = await mostRelatedTopic(split.primary.slug, locale)
    if (split.related) split.others = split.others.filter((other) => other.slug !== split.related!.slug)
  }
  return split
}

/** Every topic that has published content, with how much (for the page of all topics) */
export async function loadAllTopics(locale: string): Promise<(TopicLink & { count: number })[]> {
  const totals = await getTagTotals()
  return totals
    .filter((tag) => tag.is_topic === true)
    .map((tag) => ({ slug: tag.slug, name: tagDisplayName(tag.names, locale, tag.slug), count: tag.content_count }))
    .sort((a, b) => a.name.localeCompare(b.name, locale))
}
