/**
 * Reads a Word / Google Docs .docx file and turns it into BlockNote blocks, the shape the editor saves:
 * paragraphs, headings, lists and images (with their captions), with bold / italic and links kept.
 *
 *   const { blocks, images } = convertDocx('/path/file.docx', '/empty/folder/for/the/unzipped/files')
 *
 * Images come back as blocks whose `props.url` is a placeholder like "docx-image:media/image3.png"; `images` maps each
 * placeholder to the extracted file, so the caller can upload them and swap in the real address.
 *
 * What it does on purpose:
 *  - headings: Title / Subtitle are returned apart (`title`, `subtitle`); Heading 1 becomes an H2 in the article, Heading 2 an H3 …
 *    (the article title is an H1 and lives in its own field)
 *  - text that is struck through is dropped, deleted text of tracked changes is dropped, inserted text is kept
 *  - adjacent runs with the same style are merged (Google Docs splits text into many runs)
 *  - an image caption is the text in the same paragraph as the picture, or the short centred / italic paragraph right after it
 *  - empty paragraphs are dropped; tables, footnotes and text boxes are reported in `warnings` instead of guessed at
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { JSDOM } from 'jsdom'

type Inline = Record<string, any>
export type Block = Record<string, any>

const BASE = { textColor: 'default', textAlignment: 'left', backgroundColor: 'default' }

export interface ConvertOptions {
  /** A numbered list item that is entirely bold becomes a heading (the questions of an interview) */
  numberedBoldAsHeading?: boolean
  /** The longest paragraph (in characters) that may be taken as the caption of the image above it */
  maxCaptionLength?: number
}

export interface ConvertResult {
  blocks: Block[]
  /** placeholder used in an image block's url → absolute path of the extracted picture */
  images: Record<string, string>
  title: string | null
  subtitle: string | null
  warnings: string[]
}

interface Run {
  text: string
  bold: boolean
  italic: boolean
  href: string | null
}

const attr = (el: Element | null | undefined, name: string): string | null => (el ? el.getAttribute(name) : null)
const kids = (el: Element, name?: string): Element[] =>
  Array.from(el.children).filter((c) => (name ? c.nodeName === name : true))
const first = (el: Element, name: string): Element | null => kids(el, name)[0] ?? null
const flag = (rPr: Element | null, name: string): boolean => {
  const e = rPr ? first(rPr, name) : null
  if (!e) return false
  const v = e.getAttribute('w:val')
  return v === null || !['0', 'false', 'off'].includes(v)
}

function parseXml(xml: string): Document {
  return new JSDOM(xml, { contentType: 'text/xml' }).window.document
}

export function convertDocx(file: string, outDir: string, options: ConvertOptions = {}): ConvertResult {
  if (!existsSync(file)) throw new Error(`File not found: ${file}`)
  mkdirSync(outDir, { recursive: true })
  if (readdirSync(outDir).length) throw new Error(`The folder for the unzipped files must be empty: ${outDir}`)
  execFileSync('unzip', ['-q', '-o', file, '-d', outDir])

  const warnings: string[] = []
  const read = (rel: string): string | null => (existsSync(join(outDir, rel)) ? readFileSync(join(outDir, rel), 'utf8') : null)

  const docXml = read('word/document.xml')
  if (!docXml) throw new Error('This is not a .docx file (no word/document.xml)')
  const doc = parseXml(docXml)
  const body = doc.getElementsByTagName('w:body')[0]

  // relationships: id → target (links and pictures)
  const rels = new Map<string, { target: string; external: boolean }>()
  const relsXml = read('word/_rels/document.xml.rels')
  if (relsXml) {
    for (const r of Array.from(parseXml(relsXml).getElementsByTagName('Relationship'))) {
      rels.set(r.getAttribute('Id')!, { target: r.getAttribute('Target') ?? '', external: r.getAttribute('TargetMode') === 'External' })
    }
  }

  // numbering: numId → level → 'bullet' | 'number'
  const listKind = new Map<string, Map<number, 'bullet' | 'number'>>()
  const numXml = read('word/numbering.xml')
  if (numXml) {
    const nd = parseXml(numXml)
    const abstract = new Map<string, Map<number, 'bullet' | 'number'>>()
    for (const a of Array.from(nd.getElementsByTagName('w:abstractNum'))) {
      const levels = new Map<number, 'bullet' | 'number'>()
      for (const l of kids(a, 'w:lvl')) {
        const fmt = attr(first(l, 'w:numFmt'), 'w:val')
        levels.set(Number(l.getAttribute('w:ilvl') ?? 0), fmt === 'bullet' || fmt === 'none' ? 'bullet' : 'number')
      }
      abstract.set(a.getAttribute('w:abstractNumId')!, levels)
    }
    for (const n of Array.from(nd.getElementsByTagName('w:num'))) {
      const levels = abstract.get(attr(first(n, 'w:abstractNumId'), 'w:val') ?? '')
      if (levels) listKind.set(n.getAttribute('w:numId')!, levels)
    }
  }

  const footnotesXml = read('word/footnotes.xml')
  if (footnotesXml) {
    const real = Array.from(parseXml(footnotesXml).getElementsByTagName('w:footnote')).filter((f) => !['separator', 'continuationSeparator'].includes(f.getAttribute('w:type') ?? ''))
    if (real.length) warnings.push(`The document has ${real.length} footnote(s); they are NOT converted (add them by hand).`)
  }

  const images: Record<string, string> = {}

  // ── runs ──────────────────────────────────────────────────────────────────────
  const collectRuns = (el: Element, href: string | null, out: Run[], pics: string[]): void => {
    for (const c of kids(el)) {
      switch (c.nodeName) {
        case 'w:r': {
          const rPr = first(c, 'w:rPr')
          if (flag(rPr, 'w:strike') || flag(rPr, 'w:dstrike')) break
          const bold = flag(rPr, 'w:b')
          const italic = flag(rPr, 'w:i')
          let text = ''
          for (const part of kids(c)) {
            if (part.nodeName === 'w:t') text += part.textContent ?? ''
            else if (part.nodeName === 'w:tab') text += ' '
            else if (part.nodeName === 'w:br' || part.nodeName === 'w:cr') {
              if (part.getAttribute('w:type') !== 'page') text += '\n'
            } else if (part.nodeName === 'w:drawing' || part.nodeName === 'w:pict') {
              const blip = part.getElementsByTagName('a:blip')[0] ?? part.getElementsByTagName('v:imagedata')[0]
              const id = blip ? (blip.getAttribute('r:embed') ?? blip.getAttribute('r:id')) : null
              const target = id ? rels.get(id)?.target : null
              if (target) {
                const key = `docx-image:${target}`
                images[key] = join(outDir, 'word', target)
                pics.push(key)
              } else if (part.getElementsByTagName('wps:txbx').length) warnings.push('A text box was skipped.')
            }
          }
          if (text) out.push({ text, bold, italic, href })
          break
        }
        case 'w:hyperlink': {
          const id = c.getAttribute('r:id')
          const anchor = c.getAttribute('w:anchor')
          const link = id ? rels.get(id) : null
          collectRuns(c, link?.external ? link.target : anchor ? null : (link?.target ?? null), out, pics)
          break
        }
        case 'w:ins':
        case 'w:smartTag':
        case 'w:sdt':
        case 'w:sdtContent':
        case 'w:fldSimple':
          collectRuns(c, href, out, pics)
          break
        case 'w:del':
        case 'w:moveFrom':
          break // deleted text of a tracked change
        default:
          break
      }
    }
  }

  const toInline = (runs: Run[]): Inline[] => {
    // merge neighbours with the same style and the same link
    const merged: Run[] = []
    for (const r of runs) {
      const last = merged[merged.length - 1]
      if (last && last.bold === r.bold && last.italic === r.italic && last.href === r.href) last.text += r.text
      else merged.push({ ...r })
    }
    if (merged.length) {
      merged[0].text = merged[0].text.replace(/^\s+/, '')
      merged[merged.length - 1].text = merged[merged.length - 1].text.replace(/\s+$/, '')
    }
    const out: Inline[] = []
    for (const r of merged) {
      if (!r.text) continue
      const styles: Record<string, boolean> = {}
      if (r.bold) styles.bold = true
      if (r.italic) styles.italic = true
      const piece = { type: 'text', text: r.text, styles }
      const last = out[out.length - 1]
      if (r.href) {
        if (last && last.type === 'link' && last.href === r.href) last.content.push(piece)
        else out.push({ type: 'link', href: r.href, content: [piece] })
      } else out.push(piece)
    }
    return out
  }

  const plain = (inline: Inline[]): string => inline.map((i) => (i.type === 'link' ? i.content.map((c: Inline) => c.text).join('') : i.text)).join('')
  const allBold = (inline: Inline[]): boolean =>
    inline.length > 0 && inline.every((i) => (i.type === 'link' ? i.content.every((c: Inline) => c.styles?.bold) : i.styles?.bold || !i.text.trim()))
  const allItalic = (inline: Inline[]): boolean =>
    inline.length > 0 && inline.every((i) => (i.type === 'link' ? i.content.every((c: Inline) => c.styles?.italic) : i.styles?.italic || !i.text.trim()))

  // ── paragraphs ───────────────────────────────────────────────────────────────
  const blocks: Block[] = []
  let title: string | null = null
  let subtitle: string | null = null
  // a paragraph that may still receive a caption (the picture just above)
  let pendingCaption: Block | null = null
  const maxCaption = options.maxCaptionLength ?? 240

  const imageBlock = (key: string, caption = ''): Block => ({
    id: randomUUID(),
    type: 'image',
    props: { url: key, name: '', caption, showPreview: true, textAlignment: 'center', backgroundColor: 'default' },
    children: [],
  })

  for (const el of kids(body)) {
    if (el.nodeName === 'w:tbl') {
      warnings.push('A table was skipped (tables are not converted yet).')
      pendingCaption = null
      continue
    }
    if (el.nodeName !== 'w:p') continue

    const pPr = first(el, 'w:pPr')
    const style = attr(first(pPr ?? el, 'w:pStyle'), 'w:val') ?? ''
    const align = attr(pPr ? first(pPr, 'w:jc') : null, 'w:val')
    const numPr = pPr ? first(pPr, 'w:numPr') : null

    const runs: Run[] = []
    const pics: string[] = []
    collectRuns(el, null, runs, pics)
    const inline = toInline(runs)
    const text = plain(inline).trim()

    // pictures come first: one block each, the caption goes on the last one
    if (pics.length) {
      const imgs = pics.map((k) => imageBlock(k))
      if (text && text.length <= maxCaption) imgs[imgs.length - 1].props.caption = text
      else if (text) {
        blocks.push(...imgs)
        blocks.push({ id: randomUUID(), type: 'paragraph', props: { ...BASE }, content: inline, children: [] })
        pendingCaption = null
        continue
      }
      blocks.push(...imgs)
      pendingCaption = text ? null : imgs[imgs.length - 1]
      continue
    }

    if (!text) continue // empty paragraph

    // the short, centred or italic paragraph right under a picture is its caption
    if (pendingCaption && text.length <= maxCaption && !numPr && !/^Heading/i.test(style) && (align === 'center' || allItalic(inline) || /caption|subtitle/i.test(style))) {
      pendingCaption.props.caption = text
      pendingCaption = null
      continue
    }
    pendingCaption = null

    if (/^Title$/i.test(style)) { title = text; continue }
    if (/^Subtitle$/i.test(style)) { subtitle = text; continue }
    const heading = /^Heading([1-6])$/i.exec(style)
    if (heading) {
      const level = Math.min(3, Number(heading[1]) + 1) as 2 | 3
      blocks.push({ id: randomUUID(), type: 'heading', props: { ...BASE, level, isToggleable: false }, content: inline.map((i) => (i.type === 'text' ? { ...i, styles: {} } : i)), children: [] })
      continue
    }

    if (numPr) {
      const numId = attr(first(numPr, 'w:numId'), 'w:val') ?? ''
      const ilvl = Number(attr(first(numPr, 'w:ilvl'), 'w:val') ?? 0)
      if (numId !== '0') {
        const kind = listKind.get(numId)?.get(ilvl) ?? 'bullet'
        if (kind === 'number' && options.numberedBoldAsHeading && allBold(inline)) {
          blocks.push({ id: randomUUID(), type: 'heading', props: { ...BASE, level: 2, isToggleable: false }, content: inline.map((i) => (i.type === 'text' ? { ...i, styles: {} } : i)), children: [] })
          continue
        }
        if (ilvl > 0) warnings.push(`A nested list item was flattened: "${text.slice(0, 50)}"`)
        blocks.push({ id: randomUUID(), type: kind === 'bullet' ? 'bulletListItem' : 'numberedListItem', props: { ...BASE }, content: inline, children: [] })
        continue
      }
    }

    blocks.push({ id: randomUUID(), type: 'paragraph', props: { ...BASE, textAlignment: align === 'center' ? 'center' : align === 'right' ? 'right' : 'left' }, content: inline, children: [] })
  }

  return { blocks, images, title, subtitle, warnings }
}

/** A plain-text outline of the blocks, to read the result at a glance */
export function outline(blocks: Block[]): string {
  const txt = (c: any): string => (Array.isArray(c) ? c.map((i: any) => (i.type === 'link' ? `[${txt(i.content)}](${i.href})` : (i.styles?.bold ? '**' : '') + (i.styles?.italic ? '_' : '') + i.text + (i.styles?.italic ? '_' : '') + (i.styles?.bold ? '**' : ''))).join('') : '')
  return blocks
    .map((b, i) => {
      const n = String(i).padStart(3, ' ')
      if (b.type === 'image') return `${n} IMAGE ${b.props.url.replace('docx-image:', '')}${b.props.caption ? `  — caption: ${b.props.caption}` : ''}`
      if (b.type === 'heading') return `${n} H${b.props.level} ${txt(b.content)}`
      const tag = b.type === 'bulletListItem' ? ' •' : b.type === 'numberedListItem' ? ' 1.' : ''
      return `${n}${tag} ${txt(b.content).slice(0, 160)}`
    })
    .join('\n')
}
