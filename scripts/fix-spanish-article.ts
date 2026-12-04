/**
 * Applies approved corrections to the Spanish (source) text of one article, safely.
 *
 * Input: a JSON list of fixes, e.g.
 *   [ { "unit": 12, "find": "exact mark-up now in the unit", "replace": "corrected mark-up" },
 *     { "field": "featured_summary", "find": "Ese artículo", "replace": "Este artículo" },   // title | excerpt | featured_summary
 *     { "op": "paragraph", "unit": 0 },              // turn the block holding unit 0 into a normal paragraph (all languages)
 *     { "op": "move", "unit": 54, "before": 53 } ]   // move the block holding unit 54 before the block holding unit 53 (all languages)
 * `unit` is the position in the list of text units (same numbering as scripts/dump-article-units.ts). `find` must appear exactly once
 * in that unit's mark-up (**bold**, *italic*, [label](url), {{fn:key}}). Text fixes change only the Spanish; block operations
 * (paragraph, move) change the Spanish and every hand-written translation, so the languages keep the same structure.
 *
 * Every changed unit must rebuild to exactly the mark-up asked for, with no raw mark-up left in the text.
 * Each row is copied to .claude/backups/spanish-fixes-<date>/ before saving.
 *
 * Run: npx tsx --env-file=.env.local scripts/fix-spanish-article.ts <content id> <fixes.json> [--dry]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { collectUnits, inlineToMarkup, markupToInline } from './lib/translate-blocks'

const [contentId, fixFile] = process.argv.slice(2)
const dry = process.argv.includes('--dry')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })

type Fix =
  | { unit: number; find: string; replace: string; op?: undefined; field?: undefined }
  | { field: 'title' | 'excerpt' | 'featured_summary'; find: string; replace: string; op?: undefined }
  | { op: 'paragraph'; unit: number }
  | { op: 'move'; unit: number; before: number }

function setAt(root: any, path: string, value: unknown): void {
  const parts = path.split('.')
  let cur = root
  for (let i = 0; i < parts.length - 1; i++) cur = Array.isArray(cur) ? cur[Number(parts[i])] : cur[parts[i]]
  const last = parts[parts.length - 1]
  if (Array.isArray(cur)) cur[Number(last)] = value
  else cur[last] = value
}
const textOf = (items: any[]): string => (items ?? []).map((i) => (i.type === 'link' ? textOf(i.content) : i.text ?? '')).join('')
const topBlock = (path: string) => Number(path.split('.')[0])

function replaceOnce(text: string, find: string, rep: string, where: string): string {
  const n = text.split(find).length - 1
  if (n !== 1) throw new Error(`${where}: "${find.slice(0, 60)}" appears ${n} times (must be exactly once)`)
  return text.replace(find, () => rep)
}

/** Block operations, applied to any language's body (same block structure in every language). */
function applyOps(body: any[], ops: Fix[], unitsEs: ReturnType<typeof collectUnits>, label: string): any[] {
  const out = JSON.parse(JSON.stringify(body))
  for (const f of ops) {
    if (f.op === 'paragraph') {
      const b = topBlock(unitsEs[f.unit].path)
      if (!out[b]) throw new Error(`${label}: no block ${b}`)
      out[b] = { ...out[b], type: 'paragraph', props: { textColor: out[b].props?.textColor ?? 'default', backgroundColor: out[b].props?.backgroundColor ?? 'default', textAlignment: out[b].props?.textAlignment ?? 'left' } }
    } else if (f.op === 'move') {
      const from = topBlock(unitsEs[f.unit].path)
      const to = topBlock(unitsEs[f.before].path)
      if (!out[from] || !out[to]) throw new Error(`${label}: no block ${from} or ${to}`)
      const [blk] = out.splice(from, 1)
      out.splice(from < to ? to - 1 : to, 0, blk)
    }
  }
  return out
}

async function main() {
  if (!contentId || !fixFile) throw new Error('usage: fix-spanish-article.ts <content id> <fixes.json> [--dry]')
  const fixes: Fix[] = JSON.parse(readFileSync(fixFile, 'utf8'))
  const { data: rows, error } = await sb.from('content_translations').select('*').eq('content_id', contentId)
  if (error) throw new Error(error.message)
  const es = rows?.find((r) => r.locale === 'es')
  if (!es?.body || !Array.isArray(es.body)) throw new Error('Spanish text not found (or legacy format)')

  const units = collectUnits(es.body as any[])
  const markups = units.map((u) => u.markup)
  const touched = new Set<number>()
  const fields: Record<string, any> = { title: es.title, excerpt: es.excerpt, featured_summary: es.featured_summary }
  for (const f of fixes) {
    if (f.op) continue
    if (f.field) fields[f.field] = replaceOnce(String(fields[f.field] ?? ''), f.find, f.replace, f.field)
    else {
      if (!units[f.unit]) throw new Error(`no unit ${f.unit}`)
      markups[f.unit] = replaceOnce(markups[f.unit], f.find, f.replace, `unit ${f.unit}`)
      touched.add(f.unit)
    }
  }

  let body = JSON.parse(JSON.stringify(es.body))
  for (const i of touched) {
    const u = units[i]
    if (u.kind === 'caption') { setAt(body, u.path, markups[i]); continue }
    const next = markupToInline(markups[i])
    // the rebuilt text must read back the same (a unit may switch between the *star* and <i>tag</i> forms of the mark-up)
    const back = inlineToMarkup(next as any)
    if (back !== markups[i] && JSON.stringify(markupToInline(back)) !== JSON.stringify(next)) throw new Error(`unit ${i}: the corrected mark-up does not rebuild exactly: ${markups[i].slice(0, 80)}`)
    if (/\*\*|\]\(|\{\{/.test(textOf(next as any[]))) throw new Error(`unit ${i}: raw mark-up left in the text`)
    setAt(body, u.path, next)
  }
  const ops = fixes.filter((f) => f.op)
  body = applyOps(body, ops, units, 'es')

  // block operations reach the hand-written translations too
  const others = (rows ?? []).filter((r) => r.locale !== 'es' && Array.isArray(r.body) && !r.is_auto_translated)
  const otherBodies = ops.length ? others.map((r) => {
    if ((r.body as any[]).length !== (es.body as any[]).length) throw new Error(`${r.locale}: block count differs from the Spanish, cannot apply block operations`)
    return { row: r, body: applyOps(r.body as any[], ops, units, r.locale) }
  }) : []

  for (const f of fixes) {
    if (f.op === 'paragraph') console.log(`  block of unit ${f.unit} → paragraph (es${otherBodies.map((o) => ', ' + o.row.locale).join('')})`)
    else if (f.op === 'move') console.log(`  block of unit ${f.unit} moved before unit ${f.before} (es${otherBodies.map((o) => ', ' + o.row.locale).join('')})`)
    else console.log(`  ${f.field ?? 'unit ' + f.unit}: "${f.find.slice(0, 50)}" → "${f.replace.slice(0, 50)}"`)
  }
  if (dry) return console.log('  (dry run: nothing saved)')

  const dir = `.claude/backups/spanish-fixes-${new Date().toISOString().slice(0, 10)}`
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const stamp = Date.now()
  writeFileSync(`${dir}/${contentId}.es.${stamp}.json`, JSON.stringify(es, null, 1))
  const { error: e1 } = await sb.from('content_translations').update({ title: fields.title, excerpt: fields.excerpt, featured_summary: fields.featured_summary, body }).eq('id', es.id)
  if (e1) throw new Error(e1.message)
  for (const o of otherBodies) {
    writeFileSync(`${dir}/${contentId}.${o.row.locale}.${stamp}.json`, JSON.stringify(o.row, null, 1))
    const { error: e2 } = await sb.from('content_translations').update({ body: o.body }).eq('id', o.row.id)
    if (e2) throw new Error(e2.message)
  }
  console.log(`  ✓ saved (previous rows copied to ${dir})`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
