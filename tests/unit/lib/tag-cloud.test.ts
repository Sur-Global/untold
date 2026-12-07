import { describe, it, expect, vi } from 'vitest'
import { buildTagCloud } from '@/lib/tag-cloud'
import { getTagCloud } from '@/lib/data/tag-stats'
import { loadTagCloud, contentIdsForTag } from '@/lib/data/tag-cloud'

vi.mock('@/lib/data/tag-stats', () => ({ getTagCloud: vi.fn() }))

const row = (slug: string, es: string, content_count: number, en?: string, is_topic = false) => ({
  slug,
  names: { es, ...(en ? { en } : {}) },
  is_topic,
  content_count,
})

describe('buildTagCloud', () => {
  it('names each tag in the reader’s language, and lists them alphabetically', () => {
    const rows = [row('futuros', 'futuros', 3, 'futures'), row('diseno', 'diseño', 1, 'design'), row('ciudades', 'ciudades', 1, 'cities')]
    expect(buildTagCloud(rows, 'es')).toEqual([
      { slug: 'ciudades', name: 'ciudades', count: 1, isTopic: false },
      { slug: 'diseno', name: 'diseño', count: 1, isTopic: false },
      { slug: 'futuros', name: 'futuros', count: 3, isTopic: false },
    ])
    expect(buildTagCloud(rows, 'en').map((t) => t.name)).toEqual(['cities', 'design', 'futures'])
  })
  it('falls back to English, then to the slug, when a language has no name', () => {
    expect(buildTagCloud([row('a', 'a', 1, 'Alpha')], 'fr')[0].name).toBe('Alpha')
    expect(buildTagCloud([{ slug: 'solo', names: {}, content_count: 1 }], 'fr')[0].name).toBe('solo')
  })
  it('says which tags are topics', () => {
    const cloud = buildTagCloud([row('futuros', 'futuros', 1, undefined, true), row('ai', 'AI', 1)], 'es')
    expect(cloud.map((t) => [t.slug, t.isTopic])).toEqual([['ai', false], ['futuros', true]])
  })
  it('keeps only the most used tags when there are too many', () => {
    const rows = [row('a', 'a', 5), row('b', 'b', 3), row('c', 'c', 1)]
    expect(buildTagCloud(rows, 'es', 2).map((t) => t.slug)).toEqual(['a', 'b'])
  })
})

function fakeDb(byTable: Record<string, any>) {
  return {
    from(table: string) {
      const result = byTable[table]
      const chain: any = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (res: any) => res(result) : prop === 'maybeSingle' ? () => Promise.resolve(result) : () => chain) })
      return chain
    },
  } as any
}

describe('loadTagCloud', () => {
  it('names the tags of the published content of that kind, with their counts', async () => {
    vi.mocked(getTagCloud).mockResolvedValue([row('ciudades', 'ciudades', 2), row('diseno', 'diseño', 1)])
    expect(await loadTagCloud('video', 'es')).toEqual([
      { slug: 'ciudades', name: 'ciudades', count: 2, isTopic: false },
      { slug: 'diseno', name: 'diseño', count: 1, isTopic: false },
    ])
    expect(getTagCloud).toHaveBeenCalledWith('video')
  })
})

describe('contentIdsForTag', () => {
  it('gives the content that has the topic', async () => {
    const db = fakeDb({ tags: { data: { id: 't1' } }, content_tags: { data: [{ content_id: 'c1' }, { content_id: 'c2' }] } })
    expect(await contentIdsForTag(db, 'ciudades')).toEqual(['c1', 'c2'])
  })
  it('matches nothing for a topic that does not exist or has no content', async () => {
    expect((await contentIdsForTag(fakeDb({ tags: { data: null } }), 'x'))[0]).toMatch(/^0{8}-/)
    expect((await contentIdsForTag(fakeDb({ tags: { data: { id: 't1' } }, content_tags: { data: [] } }), 'x'))[0]).toMatch(/^0{8}-/)
  })
})
