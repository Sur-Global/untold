/**
 * Turns the notes of an article imported from Ghost into the editor's own footnotes, in every language.
 *
 * Ghost left two kinds of notes, neither of which works on the site (the links point at anchors that do not exist):
 *   - links: a link "[3]" → #fn3 in the text, and at the end a numbered list whose items end with a "↩︎" link → #fnref3
 *   - bare digits (--digits): a plain "3" glued to a word ("región3."), and a numbered list after a "Notas:" line
 * Both become what the editor makes: a `footnoteRef` number in the text and a `footnote` block per note (lib/footnotes.ts), so the
 * site numbers them, links them both ways and shows the "Notes" section itself. The note's number is its place in the list
 * (so a crossed "↩︎" no longer matters); a "[5]" left as plain text is converted too. The same note id is used in every language.
 * The heading line just above the list ("Notas:", "Referencias:", "Notes:", …) is removed, because the site adds its own.
 * A note that no number in the text points to (e.g. a note about the title) is kept as an italic paragraph where the list was.
 *
 * Run: npx tsx --env-file=.env.local scripts/convert-ghost-footnotes.ts <slug> [--digits] [--dry]
 * Every row is copied to .claude/backups/footnotes-<date>/ before saving. Only hand-written rows are changed besides the Spanish.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const args = process.argv.slice(2)
const slug = args.find((a) => !a.startsWith('--'))
const dry = args.includes('--dry')
const digits = args.includes('--digits')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })

type Item = any
type Block = any
const HEADING = /^\s*(notas?|referencias|references|notes?|références|referências|notas de rodapé|notes de bas de page)\s*:?\s*$/i
const textOf = (items: Item[]): string => (items ?? []).map((i) => (i?.type === 'link' ? textOf(i.content) : typeof i?.text === 'string' ? i.text : '')).join('')
const isBackLink = (i: Item) => i?.type === 'link' && /^#fnref\d+$/.test(String(i.href ?? ''))
const markerNum = (i: Item): number | null => {
  const m = i?.type === 'link' && String(i.href ?? '').match(/^#fn(\d+)$/)
  return m ? Number(m[1]) : null
}

function noteRun(blocks: Block[]): { start: number; end: number } | null {
  // the numbered list that holds the notes: the run of numberedListItems that contains a "↩︎" back link (links kind),
  // or the one right after a "Notas:" line (digits kind)
  let start = -1
  if (digits) {
    const h = blocks.findIndex((b) => Array.isArray(b.content) && HEADING.test(textOf(b.content).replace(/\*/g, '')))
    if (h < 0 || blocks[h + 1]?.type !== 'numberedListItem') return null
    start = h + 1
  } else {
    const any = blocks.findIndex((b) => b.type === 'numberedListItem' && (b.content ?? []).some(isBackLink))
    if (any < 0) return null
    start = any
    while (start > 0 && blocks[start - 1].type === 'numberedListItem') start--
  }
  let end = start
  while (end + 1 < blocks.length && blocks[end + 1].type === 'numberedListItem') end++
  return { start, end }
}

function cleanNoteContent(items: Item[]): Item[] {
  const out = (items ?? []).filter((i) => !isBackLink(i)).map((i) => ({ ...i }))
  // trailing spaces / line breaks left before the removed "↩︎"
  for (let k = out.length - 1; k >= 0; k--) {
    if (out[k]?.type !== 'text') break
    out[k].text = String(out[k].text).replace(/[\s ]+$/, '')
    if (out[k].text) break
    out.splice(k, 1)
  }
  return out
}

/** A number at the very start of a text item belongs to the word before it when that item is a link or ends with a letter/quote. */
const gluedToPrevious = (prev: Item): boolean =>
  prev?.type === 'link' || (prev?.type === 'text' && /[^\s\d(\[]$/.test(String(prev.text ?? '')))

/** Replace, inside text items, the first match of `re` (group 1 = text kept before, the match itself is the marker) by a footnoteRef. */
function insertRef(items: Item[], find: (text: string, prevIsLink: boolean) => { at: number; len: number } | null, ref: Item): { items: Item[]; done: boolean } {
  const out: Item[] = []
  let done = false
  items.forEach((it, k) => {
    if (done || it?.type !== 'text') return void out.push(it)
    const hit = find(String(it.text), gluedToPrevious(items[k - 1]))
    if (!hit) return void out.push(it)
    const before = it.text.slice(0, hit.at)
    const after = it.text.slice(hit.at + hit.len)
    if (before) out.push({ ...it, text: before })
    out.push(ref)
    if (after) out.push({ ...it, text: after })
    done = true
  })
  return { items: out, done }
}

function convert(body: Block[], idFor: (n: number) => string, label: string): { body: Block[]; log: string[] } {
  const blocks: Block[] = JSON.parse(JSON.stringify(body))
  const log: string[] = []
  const run = noteRun(blocks)
  if (!run) throw new Error(`${label}: no notes list found`)
  const count = run.end - run.start + 1
  const ref = (n: number) => ({ type: 'footnoteRef', props: { id: idFor(n) } })
  const found = new Set<number>()

  // 1. numbers in the text (everything outside the notes list)
  const walk = (list: Block[], top: boolean) => list.forEach((b, bi) => {
    if (top && bi >= run.start && bi <= run.end) return
    if (Array.isArray(b.content)) {
      b.content = b.content.map((i: Item) => {
        const n = markerNum(i)
        if (n == null) return i
        if (n < 1 || n > count) throw new Error(`${label}: number [${n}] but only ${count} notes`)
        found.add(n)
        return ref(n)
      })
    }
    if (Array.isArray(b.children)) walk(b.children, false)
  })
  if (!digits) walk(blocks, true)

  // 2. numbers written as plain text: "[5]" (links kind) or a bare digit glued to a word (digits kind)
  for (let n = 1; n <= count; n++) {
    if (found.has(n)) continue
    const candidates: number[] = []
    const finder = (text: string, prevIsLink: boolean) => {
      if (!digits) { const at = text.indexOf(`[${n}]`); return at >= 0 ? { at, len: String(n).length + 2 } : null }
      const re = new RegExp(`(^|[^\\d\\s(\\[])${n}(?=[.,;:!?)\\s*]|$)`)
      const m = text.match(re)
      if (!m || m.index == null) return null
      if (m[1] === '' && !prevIsLink) return null
      return { at: m.index + m[1].length, len: String(n).length }
    }
    blocks.forEach((b, bi) => {
      if (bi >= run.start && bi <= run.end) return
      if (bi === run.start - 1 && digits) return
      if (Array.isArray(b.content) && b.content.some((i: Item, k: number) => i?.type === 'text' && finder(String(i.text), gluedToPrevious(b.content[k - 1])))) candidates.push(bi)
    })
    if (candidates.length === 1) {
      const b = blocks[candidates[0]]
      const r = insertRef(b.content, finder, ref(n))
      b.content = r.items
      found.add(n)
      const t = textOf(b.content.map((i: Item) => (i?.type === 'footnoteRef' && i.props?.id === idFor(n) ? { type: 'text', text: `⟦${n}⟧` } : i)))
      const at = t.indexOf(`⟦${n}⟧`)
      log.push(`number ${n} after "…${t.slice(Math.max(0, at - 25), at)}"`)
    } else if (candidates.length > 1) {
      throw new Error(`${label}: number ${n} could be in blocks ${candidates.join(', ')} — place it by hand`)
    }
  }

  // 3. the notes themselves
  const notes: Block[] = []
  const orphans: Block[] = []
  for (let k = 0; k < count; k++) {
    const b = blocks[run.start + k]
    const n = k + 1
    const content = cleanNoteContent(b.content)
    if (found.has(n)) notes.push({ id: b.id, type: 'footnote', props: { ref: idFor(n) }, content, children: [] })
    else {
      orphans.push({ id: b.id, type: 'paragraph', props: { textColor: 'default', backgroundColor: 'default', textAlignment: 'left' }, content: content.map((i: Item) => (i.type === 'text' ? { ...i, styles: { ...i.styles, italic: true } } : i)), children: [] })
      log.push(`note ${n} has no number in the text: kept as an italic paragraph`)
    }
  }
  // remove the list (and the heading line above it), put any orphan note where the list was, the notes at the end
  let start = run.start
  if (start > 0 && Array.isArray(blocks[start - 1].content) && HEADING.test(textOf(blocks[start - 1].content).replace(/\*/g, ''))) {
    log.push(`heading "${textOf(blocks[start - 1].content).trim()}" removed (the site adds its own)`)
    start--
  }
  blocks.splice(start, run.end - start + 1, ...orphans)
  let at = blocks.length
  while (at > 1 && blocks[at - 1].type === 'paragraph' && !textOf(blocks[at - 1].content ?? []).trim() && !(blocks[at - 1].children?.length)) at--
  blocks.splice(at, 0, ...notes)
  log.unshift(`${found.size} numbers → ${notes.length} notes`)
  return { body: blocks, log }
}

async function main() {
  if (!slug) throw new Error('usage: convert-ghost-footnotes.ts <slug> [--digits] [--dry]')
  const { data: c, error } = await sb.from('content').select('id, slug, source_locale, content_translations(*)').eq('slug', slug).single()
  if (error || !c) throw new Error(`article ${slug} not found`)
  const idFor = (n: number) => createHash('sha1').update(`${c.id}:note:${n}`).digest('hex').slice(0, 10)
  const rows = (c.content_translations as any[]).filter((r) => Array.isArray(r.body) && ['es', 'en', 'pt', 'fr'].includes(r.locale) && (r.locale === c.source_locale || !r.is_auto_translated))
  const results = rows.map((r) => ({ row: r, ...convert(r.body, idFor, r.locale) }))
  // every language must end with the same notes
  const sig = (b: Block[]) => b.filter((x) => x.type === 'footnote').map((x) => x.props.ref).join(',') + '|' + JSON.stringify(b).match(/"footnoteRef"/g)?.length
  const ref0 = sig(results[0].body)
  for (const r of results) {
    console.log(`  ${r.row.locale}: ${r.log.join('; ')}`)
    if (sig(r.body) !== ref0) throw new Error(`${r.row.locale}: notes differ from ${results[0].row.locale} (${sig(r.body)} vs ${ref0})`)
  }
  if (dry) return console.log('  (dry run: nothing saved)')
  const dir = `.claude/backups/footnotes-${new Date().toISOString().slice(0, 10)}`
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  for (const r of results) {
    writeFileSync(`${dir}/${slug}.${r.row.locale}.json`, JSON.stringify(r.row, null, 1))
    const { error: e } = await sb.from('content_translations').update({ body: r.body }).eq('id', r.row.id)
    if (e) throw new Error(e.message)
  }
  console.log(`  ✓ saved ${results.length} languages (previous rows in ${dir})`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
