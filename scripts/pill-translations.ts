/**
 * Knowledge pills in every language, for hand checking and hand translation.
 *
 *   npx tsx --env-file=.env.local scripts/pill-translations.ts export <file.json>
 *        every published pill: title + text (excerpt) per language (es/en/pt/fr, with DeepL or hand flag)
 *        and the carousel slides in Spanish next to their en/pt/fr translations
 *   npx tsx --env-file=.env.local scripts/pill-translations.ts apply <changes.json> [--dry]
 *        changes.json: [{ "slug": "…", "locale": "en"|"pt"|"fr", "title"?: "…", "excerpt"?: "…", "slides"?: [ …same shape as the
 *        Spanish slides, texts translated… ] }]. Saves titles/texts as hand-written (is_auto_translated=false) and the slides into
 *        pill_meta.slide_translations[locale]; backs up each pill first to .claude/backups/pills-<date>/<slug>.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createClient } from '@supabase/supabase-js'

const [cmd, file] = process.argv.slice(2)
const dry = process.argv.includes('--dry')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })
const LOCALES = ['en', 'pt', 'fr'] as const

async function pills() {
  const { data, error } = await sb
    .from('content')
    .select('id, slug, source_locale, published_at, profiles!content_author_id_fkey(display_name), content_translations(id, locale, title, excerpt, is_auto_translated), pill_meta(format, slides, slide_translations)')
    .eq('type', 'pill').eq('status', 'published').order('published_at')
  if (error) throw error
  return data ?? []
}

async function main() {
  if (!cmd || !file) throw new Error('usage: pill-translations.ts export <file.json> | apply <changes.json> [--dry]')
  if (cmd === 'export') {
    const out = (await pills()).map((p: any) => {
      const tr = (l: string) => p.content_translations.find((t: any) => t.locale === l)
      const meta = Array.isArray(p.pill_meta) ? p.pill_meta[0] : p.pill_meta
      return {
        slug: p.slug, author: p.profiles?.display_name, format: meta?.format,
        es: { title: tr('es')?.title, excerpt: tr('es')?.excerpt, slides: meta?.slides ?? [] },
        ...Object.fromEntries(LOCALES.map((l) => [l, {
          title: tr(l)?.title ?? null, excerpt: tr(l)?.excerpt ?? null, auto: tr(l)?.is_auto_translated ?? null,
          slides: meta?.slide_translations?.[l] ?? null,
        }])),
      }
    })
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(out, null, 1))
    console.log(`${out.length} pills → ${file}`)
  } else if (cmd === 'apply') {
    const changes: { slug: string; locale: string; title?: string; excerpt?: string; slides?: unknown }[] = JSON.parse(readFileSync(file, 'utf8'))
    const all = await pills()
    const dir = `.claude/backups/pills-${new Date().toISOString().slice(0, 10)}`
    for (const c of changes) {
      if (!(LOCALES as readonly string[]).includes(c.locale)) throw new Error(`bad locale ${c.locale}`)
      const p: any = all.find((x: any) => x.slug === c.slug)
      if (!p) throw new Error(`pill ${c.slug} not found`)
      const meta = Array.isArray(p.pill_meta) ? p.pill_meta[0] : p.pill_meta
      if (c.slides != null) {
        // [{ id, text }] — one entry for every Spanish slide that has text, same ids
        const want = (meta?.slides ?? []).filter((s: any) => s.text).map((s: any) => s.id)
        const got = Array.isArray(c.slides) ? (c.slides as any[]).map((s) => s?.id) : []
        if (!Array.isArray(c.slides) || (c.slides as any[]).some((s) => typeof s?.text !== 'string' || !s.text.trim()) || want.join() !== got.join())
          throw new Error(`${c.slug}/${c.locale}: slides must be [{id, text}] for the ${want.length} Spanish text slides, in order`)
      }
      console.log(`${c.slug} ${c.locale}:${c.title != null ? ' title' : ''}${c.excerpt != null ? ' text' : ''}${c.slides != null ? ' slides' : ''}`)
      if (dry) continue
      mkdirSync(dir, { recursive: true })
      writeFileSync(`${dir}/${c.slug}.${c.locale}.${Date.now()}.json`, JSON.stringify(p, null, 1))
      if (c.title != null || c.excerpt != null) {
        const row = p.content_translations.find((t: any) => t.locale === c.locale)
        const patch: any = { is_auto_translated: false, needs_review: false, ...(c.title != null ? { title: c.title } : {}), ...(c.excerpt != null ? { excerpt: c.excerpt } : {}) }
        const q = row
          ? sb.from('content_translations').update(patch).eq('id', row.id)
          : sb.from('content_translations').insert({ content_id: p.id, locale: c.locale, title: c.title ?? '', ...patch })
        const { error } = await q
        if (error) throw error
      }
      if (c.slides != null) {
        const { data: m, error: e1 } = await sb.from('pill_meta').select('slide_translations').eq('content_id', p.id).single()
        if (e1) throw e1
        const st = { ...(m?.slide_translations ?? {}), [c.locale]: c.slides }
        const { error: e2 } = await sb.from('pill_meta').update({ slide_translations: st }).eq('content_id', p.id)
        if (e2) throw e2
      }
    }
    console.log(dry ? '(dry run: nothing saved)' : `✓ saved ${changes.length} changes (backups in ${dir})`)
  } else throw new Error(`unknown step "${cmd}"`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : JSON.stringify(e))
  process.exit(1)
})
