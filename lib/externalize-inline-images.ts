import { processAndStoreImage } from '@/lib/image-upload'

const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/i
const MAX_BYTES = 12 * 1024 * 1024

/**
 * A picture pasted into the editor can arrive as a data: address (the whole file inside the text). That makes the article
 * heavy to save, to open and to serve (and a save over the size limit fails). This walks a saved body and, for every such
 * picture, stores it like any other uploaded image (WebP, 1200 px) and puts the normal address in its place.
 * Changes the body in place; returns how many pictures were moved. A picture that cannot be processed is left as it was.
 */
export async function externalizeInlineImages(body: unknown, userId: string): Promise<number> {
  let moved = 0
  const walk = async (node: unknown): Promise<void> => {
    if (Array.isArray(node)) {
      for (const n of node) await walk(n)
      return
    }
    if (!node || typeof node !== 'object') return
    const obj = node as Record<string, unknown>
    for (const key of Object.keys(obj)) {
      const v = obj[key]
      if (key === 'url' && typeof v === 'string' && DATA_IMAGE.test(v)) {
        try {
          const buffer = Buffer.from(v.slice(v.indexOf(',') + 1), 'base64')
          if (buffer.length > 0 && buffer.length <= MAX_BYTES) {
            obj[key] = await processAndStoreImage(buffer, 'content', userId)
            moved++
          }
        } catch {
          // leave the picture as it is
        }
      } else {
        await walk(v)
      }
    }
  }
  await walk(body)
  return moved
}
