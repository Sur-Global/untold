import { describe, it, expect, vi, beforeEach } from 'vitest'
import { getRelatedTopics, getTagTotals } from '@/lib/data/tag-stats'
import { loadAllTopics, loadContentTopics, loadTagCounts, mostRelatedTopic, relatedTopics } from '@/lib/data/topics'

vi.mock('@/lib/data/tag-stats', () => ({
  getTagTotals: vi.fn(),
  getRelatedTopics: vi.fn(),
}))

const totals = vi.mocked(getTagTotals)
const related = vi.mocked(getRelatedTopics)

const stat = (slug: string, names: Record<string, string> | null, content_count: number, is_topic = true) => ({ slug, names, is_topic, content_count })

beforeEach(() => {
  totals.mockReset()
  related.mockReset()
  totals.mockResolvedValue([])
  related.mockResolvedValue([])
})

describe('loadTagCounts', () => {
  it('gives how much published content each tag has', async () => {
    totals.mockResolvedValue([stat('a', null, 2), stat('b', null, 1)])
    expect([...(await loadTagCounts())]).toEqual([['a', 2], ['b', 1]])
  })
})

describe('relatedTopics', () => {
  it('lists the topics that most often go with a topic, the closest first, at most the asked number', async () => {
    related.mockResolvedValue([
      stat('diseno', { es: 'Diseño' }, 2),
      stat('tecnologia', { es: 'Tecnología' }, 3),
      stat('arte', { es: 'Arte' }, 1),
    ])
    expect(await relatedTopics('futuros', 'es', 2)).toEqual([{ slug: 'tecnologia', name: 'Tecnología' }, { slug: 'diseno', name: 'Diseño' }])
  })

  it('breaks ties by name', async () => {
    related.mockResolvedValue([stat('diseno', { es: 'Diseño' }, 2), stat('arte', { es: 'Arte' }, 2)])
    expect(await relatedTopics('futuros', 'es')).toEqual([{ slug: 'arte', name: 'Arte' }, { slug: 'diseno', name: 'Diseño' }])
  })

  it('passes the excluded topics to the database', async () => {
    await relatedTopics('futuros', 'es', 3, ['tecnologia'])
    expect(related).toHaveBeenCalledWith('futuros', ['tecnologia'])
  })

  it('is empty for a topic that has no related topics', async () => {
    expect(await relatedTopics('x', 'es')).toEqual([])
  })
})

describe('mostRelatedTopic', () => {
  it('is the topic that most often goes with the given one', async () => {
    related.mockResolvedValue([stat('diseno', { es: 'Diseño' }, 1), stat('tecnologia', { es: 'Tecnología' }, 2)])
    expect(await mostRelatedTopic('futuros', 'es')).toEqual({ slug: 'tecnologia', name: 'Tecnología' })
  })

  it('skips the topics it is told to', async () => {
    related.mockResolvedValue([stat('diseno', { es: 'Diseño' }, 1)])
    expect(await mostRelatedTopic('futuros', 'es', ['tecnologia'])).toEqual({ slug: 'diseno', name: 'Diseño' })
    expect(related).toHaveBeenCalledWith('futuros', ['tecnologia'])
  })

  it('is nothing when the topic never goes with another', async () => {
    expect(await mostRelatedTopic('x', 'es')).toBeNull()
  })
})

describe('loadContentTopics', () => {
  const tag = (slug: string, es: string, is_topic = true) => ({ slug, names: { es }, is_topic })

  it('gives the main topic, the one to explore also and the other tags', async () => {
    totals.mockResolvedValue([stat('futuros', { es: 'Futuros' }, 2), stat('ia', { es: 'IA' }, 1)])
    const result = await loadContentTopics([tag('futuros', 'Futuros'), tag('ia', 'IA'), tag('ai', 'AI', false)], 'es')
    expect(result.primary?.slug).toBe('ia')
    expect(result.related?.slug).toBe('futuros')
    expect(result.others.map((t) => t.slug)).toEqual(['ai'])
  })

  it('with a single topic, suggests the topic that most often goes with it', async () => {
    totals.mockResolvedValue([stat('ia', { es: 'IA' }, 1)])
    related.mockResolvedValue([stat('tecnologia', { es: 'Tecnología' }, 2)])
    const result = await loadContentTopics([tag('ia', 'IA')], 'es')
    expect(result.primary?.slug).toBe('ia')
    expect(result.related).toEqual({ slug: 'tecnologia', name: 'Tecnología' })
  })

  it('does not look for a suggestion when there is no topic', async () => {
    expect(await loadContentTopics([tag('ai', 'AI', false)], 'es')).toEqual({ primary: null, related: null, others: [{ slug: 'ai', name: 'AI' }] })
    expect(related).not.toHaveBeenCalled()
  })
})

describe('loadAllTopics', () => {
  it('lists each topic with its published content, A to Z, leaving out tags that are not topics', async () => {
    totals.mockResolvedValue([stat('futuros', { es: 'Futuros' }, 2), stat('arte', { es: 'Arte' }, 1), stat('ai', { es: 'AI' }, 4, false)])
    expect(await loadAllTopics('es')).toEqual([{ slug: 'arte', name: 'Arte', count: 1 }, { slug: 'futuros', name: 'Futuros', count: 2 }])
  })
})
