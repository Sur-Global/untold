import { topicLabel } from '@/lib/trending-topics'
import { getTrendingTopics as trendingTags } from '@/lib/data/tag-stats'

/** Topics of the menu, the footer and the home page in the reader's language: [{ slug, label, count }] */
export async function getTrendingTopics(locale: string, limit = 5): Promise<{ slug: string; label: string; count: number }[]> {
  const rows = await trendingTags(limit)
  return rows.map((row) => {
    const topic = { slug: row.slug, names: row.names ?? {}, count: row.content_count }
    return { slug: topic.slug, label: topicLabel(topic, locale), count: topic.count }
  })
}
