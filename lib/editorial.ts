// Small helpers for the homepage "Lo más reciente" section.

interface BlockNoteBlock { type?: string; content?: { type?: string; text?: string; content?: { text?: string }[] }[]; children?: BlockNoteBlock[] }
interface TiptapNode { type?: string; text?: string; content?: TiptapNode[] }

const inlineText = (items: BlockNoteBlock['content']) =>
  (items ?? []).map((i) => (i.type === 'link' ? (i.content ?? []).map((c) => c.text ?? '').join('') : i.text ?? '')).join('')

const tiptapText = (n: TiptapNode): string => (n.text ?? '') + (n.content ?? []).map(tiptapText).join('')

/** The paragraphs of an article body (BlockNote blocks or older Tiptap JSON), as plain text */
function paragraphs(body: unknown): string[] {
  if (Array.isArray(body)) {
    return (body as BlockNoteBlock[])
      .filter((b) => b.type === 'paragraph')
      .map((b) => inlineText(b.content).replace(/\s+/g, ' ').trim())
  }
  if (body && typeof body === 'object') {
    const doc = body as TiptapNode
    return (doc.content ?? []).filter((n) => n.type === 'paragraph').map((n) => tiptapText(n).replace(/\s+/g, ' ').trim())
  }
  return []
}

/**
 * A short opening for an article that has no written summary: its first real paragraph
 * (skipping the "Por …" byline and one-liners), cut at a word.
 */
export function bodyExcerpt(body: unknown, max = 280): string {
  const first = paragraphs(body).find((p) => p.length >= 60 && !/^[-–\s]*por\s/i.test(p))
  if (!first) return ''
  if (first.length <= max) return first
  const cut = first.slice(0, max)
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:.\s]+$/, '') + '…'
}

/** Cuts a text to `max` characters at a word, with an ellipsis */
export function fitText(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const at = cut.lastIndexOf(' ')
  return (at > 0 ? cut.slice(0, at) : cut).replace(/[,;:.\s]+$/, '') + '…'
}

/**
 * How many characters of the editorial fit beside `articleCount` articles on the homepage, so the dark card
 * fills the height of the list: each article row is about 131px high, the card's fixed parts (title, author,
 * button, padding) about 254px, and a line of text about 25px and 46 characters.
 */
export function excerptBudget(articleCount: number): number {
  const lines = Math.round((articleCount * 131 - 254) / 25)
  return Math.min(1200, Math.max(6, lines) * 46)
}

/**
 * The opening of an editorial for the homepage card: as many whole paragraphs as fit in `max` characters
 * (separated by a blank line), the last one cut at a word if it does not fit.
 */
export function editorialExcerpt(body: unknown, max: number): string {
  const real = paragraphs(body).filter((p) => p.length >= 60 && !/^[-–\s]*por\s/i.test(p))
  const out: string[] = []
  let room = max
  for (const p of real) {
    if (room < 80) break
    if (p.length <= room) {
      out.push(p)
      room -= p.length + 40 // a paragraph break costs about a short line
    } else {
      out.push(fitText(p, room))
      break
    }
  }
  return out.join('\n\n')
}

/** True when a date is within the last `days` days */
export function isRecent(dateIso: string | null | undefined, days = 7, now: number = Date.now()): boolean {
  if (!dateIso) return false
  const t = new Date(dateIso).getTime()
  return Number.isFinite(t) && now - t >= 0 && now - t <= days * 86_400_000
}
