// The topics shown in the "Explorar" menu and the footer: the most trending ones on the site. The ranking is done by
// the database (trending_topics, see supabase/migrations/20261207210000_tag_stats.sql), so this file only names them.

import { tagDisplayName } from '@/lib/tag-name'

/** `count` is how many published, curated pieces of content have the topic (the number the topic's own page shows) */
export type Topic = { slug: string; names: Record<string, string>; count: number }

/** "decolonización" → "Decolonización", in the reader's language, as the menu shows it */
export function topicLabel(topic: Topic, locale: string): string {
  const name = tagDisplayName(topic.names, locale, topic.slug)
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
}
