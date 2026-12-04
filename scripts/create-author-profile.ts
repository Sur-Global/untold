/**
 * Creates the profile of a guest author who has no account (the same way the Ghost import did: a login-less user with a
 * placeholder address, then the profile). Refuses if the slug already exists.
 *
 * Run:  npx tsx --env-file=.env.local scripts/create-author-profile.ts <spec.json> [--dry]
 *
 * spec.json: { "slug": "…", "name": "…", "bio": "<p>…</p>", "ctaLabel": "…", "ctaUrl": "…", "website"?: "…", "instagram"?: "…",
 *              "location"?: "…", "locationCountry"?: "US", "countries"?: ["PE"],
 *              "translations": { "en": { "bio": "<p>…</p>", "cta_label": "…" }, "pt": {…}, "fr": {…} } }
 * The photo is added afterwards (from the editor, or scripts/upload-avatars.ts).
 */
import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

const spec = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const dry = process.argv.includes('--dry')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })

async function main() {
  const { data: same } = await sb.from('profiles').select('id').eq('slug', spec.slug)
  if (same?.length) throw new Error(`a profile with slug "${spec.slug}" already exists (${same[0].id})`)
  const email = `${spec.slug}@authors.untold.ink`
  const row = {
    slug: spec.slug,
    display_name: spec.name,
    role: 'author',
    bio: spec.bio,
    bio_cta_label: spec.ctaLabel ?? null,
    bio_cta_url: spec.ctaUrl ?? null,
    website: spec.website ?? null,
    social_instagram: spec.instagram ?? null,
    location: spec.location ?? null,
    location_country: spec.locationCountry ?? null,
    countries: spec.countries ?? [],
    profile_translations: spec.translations ?? {},
  }
  if (dry) return console.log('dry run — would create', email, JSON.stringify(row, null, 1))

  const { data: created, error } = await sb.auth.admin.createUser({ email, email_confirm: true, user_metadata: { display_name: spec.name } })
  if (error || !created) throw new Error(`could not create the user: ${error?.message}`)
  const { error: pErr } = await sb.from('profiles').upsert({ id: created.user.id, ...row }, { onConflict: 'id' })
  if (pErr) {
    await sb.auth.admin.deleteUser(created.user.id) // do not leave a user without a profile behind
    throw new Error(`profile failed: ${pErr.message}`)
  }
  console.log(`✓ profile "${spec.name}" created: ${created.user.id}  → /es/author/${spec.slug}`)
}

main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
