/**
 * Turns the markdown that the Google Drive connector returns for a Google Doc into the blocks the editor saves, so a doc
 * can become a draft with its pictures in place (see scripts/import-markdown-draft.ts).
 *
 * The doc's pictures do not come in the markdown, only their captions: the importer is told which caption belongs to
 * which picture file and puts the picture(s) right above the caption (the caption becomes the picture's caption).
 */
import { Draft } from './draft-blocks'

export interface ImageSpec {
  /** the caption paragraph starts with this text (accents and punctuation matter, markdown marks do not) */
  caption: string
  /** public addresses of the stored pictures; with several, the caption goes under the last one */
  urls: string[]
  /** the matched start is only a marker (e.g. "IMG1 ") and is not part of the caption */
  marker?: boolean
}

export interface MarkdownOptions {
  /** paragraphs (plain text) that are dropped from the body, matched exactly or as a start with `…` at the end */
  skip?: string[]
  /** headings (plain text) that are always level 2, whatever the markdown level */
  h2?: string[]
  /** a paragraph that is only bold text becomes a level-2 heading */
  boldIsHeading?: boolean
  /** numbered bold paragraphs ("1.  **Question?**", also with the literal \*\* Google leaves) become level-2 headings */
  numberedBoldIsHeading?: boolean
  /** the first n paragraphs are an italic level-5 introduction (the interview format) */
  introParagraphs?: number
  /** paragraphs (plain text, matched by their start) that are quote blocks */
  quotes?: string[]
  images?: ImageSpec[]
  /** footnotes: the text uses {{fn:key}} where a note's number goes; the value is the note, same mark-up as the paragraphs (use [url](url) for links) */
  notes?: Record<string, string>
  /** paragraphs (plain text, matched by their start) that carry these styles, e.g. a bold italic standfirst */
  styled?: { startsWith: string; styles: Record<string, boolean> }[]
  /** the body ends where this paragraph starts (that paragraph is not included) */
  stopAt?: string
}

const PH: Record<string, string> = { '*': '\u0001', '[': '\u0002', ']': '\u0003', '_': '\u0004', '(': '\u0005', ')': '\u0006' }
const PH_BACK = Object.fromEntries(Object.entries(PH).map(([k, v]) => [v, k]))

/** Drive escapes markdown characters with a backslash: keep them as plain characters while the mark-up is read */
const protect = (s: string) => s.replace(/\\([*\[\]_()])/g, (_m, c) => PH[c]).replace(/\\([\\`{}#+\-.!<>|~])/g, '$1')
const restore = (s: string) => s.replace(/[\u0001-\u0006]/g, (c) => PH_BACK[c])

const plain = (md: string) =>
  restore(protect(md))
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*]+/g, '')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()

const cleanHref = (h: string) => h.replace(/[.,;:]+$/, '')
const URL_RE = /https?:\/\/[^\s<>"')\]]+/g

/** Mark-up → inline content: links get cleaned (no trailing dot), bare web addresses become links */
function inlineOf(d: Draft, md: string, styles?: Record<string, boolean>) {
  let s = protect(md)
  s = s.replace(/<(https?:\/\/[^>\s]+)>/g, '[$1]($1)')
  // "[ text](url)" → " [text](url)"; an empty label is dropped
  s = s.replace(/\[(\s*)([^\]]*?)(\s*)\]\(([^)\s]+)\)/g, (_m, a, t, b, u) => (t.trim() ? `${a}[${t}](${u})${b}` : a + b))
  const items = (styles ? d.styled(s, styles) : d.inline(s)) as any[]
  const out: any[] = []
  for (const it of items) {
    if (it.type === 'link') {
      const href = cleanHref(restore(it.href))
      const content = it.content.map((c: any) => {
        const text = restore(c.text)
        return { ...c, text: /^https?:\/\//.test(text.trim()) ? text.trim().replace(/[.,;:]+$/, '') : text }
      })
      out.push({ ...it, href, content })
    } else if (it.type === 'text') {
      const text = restore(it.text)
      let last = 0
      for (const m of text.matchAll(URL_RE)) {
        const url = m[0]
        const before = text.slice(last, m.index)
        if (before) out.push({ ...it, text: before })
        const href = cleanHref(url)
        out.push({ type: 'link', href, content: [{ type: 'text', text: href, styles: it.styles }] })
        last = m.index! + href.length // a trailing dot stays in the text, outside the link
      }
      const rest = text.slice(last)
      if (rest) out.push({ ...it, text: rest })
    } else out.push(it)
  }
  return out
}

export function markdownToDraft(md: string, opts: MarkdownOptions = {}): { draft: Draft; warnings: string[] } {
  const d = new Draft()
  const warnings: string[] = []
  for (const [key, note] of Object.entries(opts.notes ?? {})) d.note(key, note)
  const used = new Set<ImageSpec>()
  const paras = md.replace(/\r/g, '').split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !/^\\?$/.test(p))
  let introLeft = opts.introParagraphs ?? 0

  for (const raw of paras) {
    const md1 = raw.replace(/\s+/g, ' ').trim()
    const text = plain(md1)
    if (!text) continue
    if (opts.stopAt && text.startsWith(opts.stopAt)) break
    if (opts.skip?.some((s) => (s.endsWith('…') ? text.startsWith(s.slice(0, -1)) : text === s))) continue

    // a picture caption → the picture(s), captioned
    const img = opts.images?.find((i) => text.startsWith(i.caption))
    if (img) {
      used.add(img)
      const caption = img.marker ? text.slice(img.caption.length).trim() : text
      img.urls.forEach((u, i) => d.image(u, i === img.urls.length - 1 ? caption : ''))
      continue
    }

    // headings
    const h = md1.match(/^(#{1,3})\s+(.*)$/)
    let level = 0
    let body = ''
    if (h) {
      level = Math.min(h[1].length + 1, 4)
      body = h[2]
    } else if (opts.numberedBoldIsHeading && /^\d+\.\s+\*\*/.test(md1)) {
      level = 2
      body = md1.replace(/^\d+\.\s+/, '').replace(/\\\*/g, '').replace(/^\*\*|\*\*$/g, '')
    } else if (opts.boldIsHeading && /^\*\*[^*]+\*\*$/.test(md1)) {
      level = 2
      body = md1.replace(/^\*\*|\*\*$/g, '')
    }
    if (level) {
      if (opts.h2?.includes(plain(body))) level = 2
      d.heading(level, inlineOf(d, body.replace(/^\*\*|\*\*$/g, '')))
      continue
    }

    if (introLeft > 0) {
      introLeft--
      d.heading(5, inlineOf(d, md1, { italic: true }))
      continue
    }
    const st = opts.styled?.find((x) => text.startsWith(x.startsWith))
    if (st) {
      d.p(inlineOf(d, md1.replace(/^\*+|\*+$/g, ''), st.styles))
      continue
    }
    if (opts.quotes?.some((q) => text.startsWith(q))) {
      d.quote(inlineOf(d, md1.replace(/^\*(.*)\*$/, '$1')))
      continue
    }
    d.p(inlineOf(d, md1))
  }
  for (const i of opts.images ?? []) if (!used.has(i)) warnings.push(`caption not found in the text: "${i.caption}"`)
  return { draft: d, warnings }
}
