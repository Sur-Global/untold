/**
 * Brings content.read_time_minutes in line with the text (listings, issue pages and cards show this number; it was only
 * recalculated when someone saved the article in the editor, so articles written by scripts or edited before the count
 * changed kept an old figure). Counts the source-language body like the editor does. Dry run by default.
 *
 * Run: npx tsx --env-file=.env.local scripts/recompute-read-times.ts [--apply]
 */
import { createClient } from '@supabase/supabase-js'
import { computeReadTime } from '../lib/readTime'

const apply = process.argv.includes('--apply')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })

async function main() {
  const { data: rows, error } = await sb.from('content').select('id, slug, source_locale, read_time_minutes').eq('type', 'article')
  if (error) throw error
  let changed = 0
  for (const c of rows ?? []) {
    const { data: tr } = await sb.from('content_translations').select('body').eq('content_id', c.id).eq('locale', c.source_locale ?? 'es').maybeSingle()
    if (!tr?.body) continue
    const minutes = computeReadTime(tr.body)
    if (minutes === c.read_time_minutes) continue
    changed++
    console.log(`${c.slug}: ${c.read_time_minutes ?? '—'} → ${minutes}`)
    if (apply) await sb.from('content').update({ read_time_minutes: minutes }).eq('id', c.id)
  }
  console.log(`${changed} article(s) ${apply ? 'updated' : 'would change (dry run, use --apply)'}`)
}
main().catch((e) => { console.error(e); process.exit(1) })
