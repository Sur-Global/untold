import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/image-upload', () => ({
  processAndStoreImage: vi.fn(async () => 'https://cdn.example/inline/u/abc.webp'),
}))

import { externalizeInlineImages } from '@/lib/externalize-inline-images'
import { processAndStoreImage } from '@/lib/image-upload'

const png = 'data:image/png;base64,iVBORw0KGgo='

describe('externalizeInlineImages', () => {
  it('replaces data: pictures (also inside children) with the stored address and leaves the rest alone', async () => {
    const body = [
      { type: 'paragraph', content: [{ type: 'text', text: 'hola', styles: {} }] },
      { type: 'image', props: { url: png, caption: 'x' } },
      { type: 'bulletListItem', children: [{ type: 'image', props: { url: png } }] },
      { type: 'image', props: { url: 'https://example.com/a.webp' } },
    ]
    const moved = await externalizeInlineImages(body, 'user-1')
    expect(moved).toBe(2)
    expect((body[1] as any).props.url).toBe('https://cdn.example/inline/u/abc.webp')
    expect((body[2] as any).children[0].props.url).toBe('https://cdn.example/inline/u/abc.webp')
    expect((body[3] as any).props.url).toBe('https://example.com/a.webp')
    expect(processAndStoreImage).toHaveBeenCalledWith(expect.any(Buffer), 'content', 'user-1')
  })

  it('does nothing for text without pictures', async () => {
    expect(await externalizeInlineImages([{ type: 'paragraph', content: [] }], 'u')).toBe(0)
    expect(await externalizeInlineImages(null, 'u')).toBe(0)
  })
})
