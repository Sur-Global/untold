/**
 * Author bios in every language, for hand checking and hand translation.
 *
 *   npx tsx --env-file=.env.local scripts/author-bios.ts export <file.json>            every author with a published article:
 *        Spanish bio (bio + the Ghost-imported _source_bio_html), the en/pt/fr bio and button text, and what is missing
 *   npx tsx --env-file=.env.local scripts/author-bios.ts apply <changes.json> [--dry]  save hand-written bios / button texts
 *        changes.json: [{ "slug": "…", "locale": "en"|"pt"|"fr", "bio"?: "<p>…</p>", "cta_label"?: "…" }, …]
 *        Backs up each changed profile's profile_translations to .claude/backups/author-bios-<date>/<slug>.json first.
 *
 * Bios are shown as HTML (sanitized), so <p>, <a href>, <strong>, <em> are kept. Pages refresh within ~5 minutes (public cache).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createClient } from '@supabase/supabase-js'

const [cmd, file] = process.argv.slice(2)
const dry = process.argv.includes('--dry')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })
const LOCALES = ['en', 'pt', 'fr'] as const

async function authors() {
  const { data: rows, error } = await sb.from('content').select('author_id').eq('type', 'article').eq('status', 'published')
  if (error) throw error
  const ids = [...new Set((rows ?? []).map((r: any) => r.author_id))]
  const { data, error: e2 } = await sb.from('profiles').select('id, slug, display_name, bio, bio_cta_label, bio_cta_url, profile_translations').in('id', ids).order('display_name')
  if (e2) throw e2
  return data ?? []
}

async function main() {
  if (!cmd || !file) throw new Error('usage: author-bios.ts export <file.json> | apply <changes.json> [--dry]')
  if (cmd === 'export') {
    const out = (await authors()).map((p: any) => {
      const t = p.profile_translations ?? {}
      const missing = LOCALES.flatMap((l) => [
        ...(!t[l]?.bio ? [`bio-${l}`] : []),
        ...(p.bio_cta_label && !t[l]?.cta_label ? [`cta-${l}`] : []),
      ])
      return {
        slug: p.slug, name: p.display_name,
        es: { bio: p.bio, source_bio_html: t._source_bio_html ?? null, heading: t._source_bio_heading ?? null, cta_label: p.bio_cta_label, cta_url: p.bio_cta_url },
        ...Object.fromEntries(LOCALES.map((l) => [l, { bio: t[l]?.bio ?? null, cta_label: t[l]?.cta_label ?? null }])),
        missing,
      }
    })
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(out, null, 1))
    console.log(`${out.length} authors → ${file}`)
    out.filter((a) => a.missing.length).forEach((a) => console.log(`  ${a.name}: missing ${a.missing.join(', ')}`))
  } else if (cmd === 'apply') {
    const changes: { slug: string; locale: string; bio?: string; cta_label?: string }[] = JSON.parse(readFileSync(file, 'utf8'))
    const bySlug = new Map<string, typeof changes>()
    for (const c of changes) {
      if (!(LOCALES as readonly string[]).includes(c.locale)) throw new Error(`bad locale ${c.locale} for ${c.slug}`)
      if (c.bio == null && c.cta_label == null) throw new Error(`nothing to change for ${c.slug}/${c.locale}`)
      bySlug.set(c.slug, [...(bySlug.get(c.slug) ?? []), c])
    }
    const dir = `.claude/backups/author-bios-${new Date().toISOString().slice(0, 10)}`
    for (const [slug, cs] of bySlug) {
      const { data: p, error } = await sb.from('profiles').select('id, profile_translations').eq('slug', slug).single()
      if (error || !p) throw new Error(`profile ${slug} not found`)
      const t: Record<string, any> = { ...(p.profile_translations ?? {}) }
      for (const c of cs) {
        t[c.locale] = { ...(t[c.locale] ?? {}), ...(c.bio != null ? { bio: c.bio } : {}), ...(c.cta_label != null ? { cta_label: c.cta_label } : {}) }
      }
      console.log(`${slug}: ${cs.map((c) => `${c.locale}${c.bio != null ? ' bio' : ''}${c.cta_label != null ? ' button' : ''}`).join(', ')}`)
      if (dry) continue
      mkdirSync(dir, { recursive: true })
      writeFileSync(`${dir}/${slug}.json`, JSON.stringify(p.profile_translations, null, 1))
      const { error: e2 } = await sb.from('profiles').update({ profile_translations: t }).eq('id', p.id)
      if (e2) throw e2
    }
    console.log(dry ? '(dry run: nothing saved)' : `✓ saved ${bySlug.size} profiles (backups in ${dir})`)
  } else throw new Error(`unknown step "${cmd}"`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
