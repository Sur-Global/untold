-- Tag statistics for the public site, computed in the database.
-- Before: every page that showed topics downloaded all tag links (up to 5000 rows) and counted them in JavaScript.
-- Now: each question returns a few dozen rows. All objects run with the caller's permissions (security invoker),
-- so the row level security of content, content_tags and tags still applies.

create or replace view public.tag_totals
with (security_invoker = true) as
select
  t.id,
  t.slug,
  t.names,
  t.is_topic,
  count(c.id) as content_count
from public.tags t
join public.content_tags ct on ct.tag_id = t.id
join public.content c on c.id = ct.content_id
where c.status = 'published' and c.is_curated = true
group by t.id, t.slug, t.names, t.is_topic;

-- Tags of one kind of content ('video', 'podcast', 'article'...), most used first
create or replace function public.tag_cloud(p_type text)
returns table (slug text, names jsonb, is_topic boolean, content_count bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select t.slug, t.names, t.is_topic, count(*)
  from public.content_tags ct
  join public.tags t on t.id = ct.tag_id
  join public.content c on c.id = ct.content_id
  where c.type::text = p_type and c.status = 'published' and c.is_curated = true
  group by t.slug, t.names, t.is_topic
  order by count(*) desc, t.slug
$$;

-- Topics that appear most often together with a topic, in published curated content
create or replace function public.related_topics(p_slug text, p_limit int default 50, p_exclude text[] default '{}')
returns table (slug text, names jsonb, content_count bigint)
language sql
stable
security invoker
set search_path = public
as $$
  with with_topic as (
    select ct.content_id
    from public.content_tags ct
    join public.tags t on t.id = ct.tag_id
    join public.content c on c.id = ct.content_id
    where t.slug = p_slug and c.status = 'published' and c.is_curated = true
  )
  select t.slug, t.names, count(*) as content_count
  from public.content_tags ct
  join with_topic w on w.content_id = ct.content_id
  join public.tags t on t.id = ct.tag_id
  where t.is_topic = true and t.slug <> p_slug and not (t.slug = any (p_exclude))
  group by t.slug, t.names
  order by count(*) desc, t.slug
  limit p_limit
$$;

-- The most trending topics: each piece of content adds its recency weight, plus half a point per like.
-- Mirrors lib/trending-topics.ts (recencyWeight and rankTrendingTopics).
create or replace function public.trending_topics(p_limit int default 12)
returns table (slug text, names jsonb, content_count bigint, score double precision)
language sql
stable
security invoker
set search_path = public
as $$
  with weighted as (
    select
      t.slug,
      t.names,
      case
        when coalesce(extract(epoch from (now() - c.published_at)) / 86400, 1e9) <= 90 then 1.0
        when coalesce(extract(epoch from (now() - c.published_at)) / 86400, 1e9) <= 180 then 0.6
        when coalesce(extract(epoch from (now() - c.published_at)) / 86400, 1e9) <= 365 then 0.3
        else 0.15
      end * (1 + 0.5 * coalesce(c.likes_count, 0)) as weight
    from public.content_tags ct
    join public.tags t on t.id = ct.tag_id
    join public.content c on c.id = ct.content_id
    where c.status = 'published' and c.is_curated = true
      and t.is_topic is not false
      and t.slug not in ('editorial', 'entrevista')
  )
  select slug, names, count(*) as content_count, sum(weight) as score
  from weighted
  group by slug, names
  order by sum(weight) desc, count(*) desc, slug
  limit p_limit
$$;
