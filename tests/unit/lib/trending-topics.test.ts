import { describe, it, expect } from 'vitest'
import { topicLabel } from '@/lib/trending-topics'

describe('topicLabel', () => {
  it('uses the name in the reader’s language, capitalised, falling back to English and then the slug', () => {
    expect(topicLabel({ slug: 'decolonizacion', names: { es: 'decolonización', en: 'decolonization' }, count: 1 }, 'es')).toBe('Decolonización')
    expect(topicLabel({ slug: 'x', names: { en: 'decolonization' }, count: 1 }, 'fr')).toBe('Decolonization')
    expect(topicLabel({ slug: 'solo', names: {}, count: 1 }, 'fr')).toBe('Solo')
  })
})
