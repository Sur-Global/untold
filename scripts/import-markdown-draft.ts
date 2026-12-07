/**
 * Creates an article DRAFT from a Google Doc (its markdown, as the Drive connector returns it) plus the picture files taken
 * from the doc's PDF export (`pdfimages -png file.pdf prefix`). Nothing is published.
 *
 * Run:  npx tsx --env-file=.env.local scripts/import-markdown-draft.ts <spec.json> [--dry]
 *
 * spec.json:
 * {
 *   "title": "…", "excerpt": "…"|null, "authorSlug": "…", "markdown": "/path/doc.md",
 *   "tags": ["slug", …], "issueNumber": 12,              // optional, the issue (magazine number) of that month
 *   "editorial": true,                                    // optional: the issue's editorial (also set as the issue's editorial)
 *   "cover": { "file": "/path/a.png", "credit": "…" },    // optional; the credit shows under the cover
 *   "images": [{ "caption": "caption starts with…", "files": ["/path/a.png", …], "marker": false }],   // marker: true = the matched start (e.g. "IMG1 ") is not part of the caption
 *   "options": { …MarkdownOptions of scripts/lib/markdown-draft.ts… }
 * }
 * --dry converts and prints the outline without uploading or saving anything.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import sharp from 'sharp'
import { saveDraft } from './lib/draft-blocks'
import { markdownToDraft, type MarkdownOptions } from './lib/markdown-draft'

// Elsie's profile: the uploads are filed under it, like the ones made from the editor
const UPLOADER_ID = 'a8e8b051-dd04-45f8-a68e-8cc37ff1000a'

interface Spec {
  title: string
  excerpt: string | null
  authorSlug: string
  markdown: string
  tags?: string[]
  issueNumber?: number
  /** the text is the issue's editorial: it is flagged as such and set as the issue's editorial */
  editorial?: boolean
  /** create it even if an article with this title already exists */
  allowSameTitle?: boolean
  cover?: { file: string; credit?: string }
  images?: { caption: string; files: string[]; marker?: boolean }[]
  options?: MarkdownOptions
}

const spec: Spec = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const dry = process.argv.includes('--dry')
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })

/** Same processing as lib/image-upload.ts: 1200 px wide at most, WebP, stored in content-images */
async function store(file: string, kind: 'inline' | 'covers'): Promise<string> {
  const buf = await sharp(readFileSync(file)).rotate().resize({ width: 1200, withoutEnlargement: true }).webp({ quality: kind === 'inline' ? 82 : 80 }).toBuffer()
  const path = `${kind}/${UPLOADER_ID}/${randomUUID()}.webp`
  const { error } = await sb.storage.from('content-images').upload(path, buf, { contentType: 'image/webp', upsert: true })
  if (error) throw new Error(`upload of ${file} failed: ${error.message}`)
  return sb.storage.from('content-images').getPublicUrl(path).data.publicUrl
}

async function main() {
  const { data: author, error: aErr } = await sb.from('profiles').select('id, display_name').eq('slug', spec.authorSlug).single()
  if (aErr || !author) throw new Error(`no author profile with slug "${spec.authorSlug}"`)
  let issueId: string | null = null
  if (spec.issueNumber != null) {
    const { data: issues } = await sb.from('issues').select('id, number, issue_date, status').eq('number', spec.issueNumber).order('issue_date', { ascending: false })
    if (!issues?.length) throw new Error(`no issue number ${spec.issueNumber}`)
    issueId = issues[0].id
    console.log(`issue ${spec.issueNumber}: ${issues[0].issue_date} (${issues[0].status})`)
  }

  const images = []
  for (const img of spec.images ?? []) {
    const urls = dry ? img.files.map((f) => `dry:${f}`) : await Promise.all(img.files.map((f) => store(f, 'inline')))
    images.push({ caption: img.caption, urls, marker: img.marker })
  }
  const { draft, warnings } = markdownToDraft(readFileSync(spec.markdown, 'utf8'), { ...spec.options, images })
  const body = draft.build()
  warnings.forEach((w) => console.log('⚠', w))

  if (dry) {
    body.forEach((b, i) => {
      const t = Array.isArray(b.content) ? b.content.map((x: any) => (x.type === 'link' ? x.content.map((c: any) => c.text).join('') + '⟨' + x.href + '⟩' : x.text ?? '')).join('') : ''
      console.log(String(i).padStart(3), b.type, b.props?.level ?? '', b.type === 'image' ? `${b.props.url} | ${b.props.caption}` : t.slice(0, 110))
    })
    writeFileSync(process.argv[2] + '.blocks.json', JSON.stringify(body, null, 1))
    return
  }

  const coverUrl = spec.cover ? await store(spec.cover.file, 'covers') : null
  const saved = await saveDraft({
    title: spec.title,
    excerpt: spec.excerpt,
    authorId: author.id,
    sourceLocale: 'es',
    imageCredits: spec.cover?.credit ?? null,
    coverImageUrl: coverUrl,
    issueId,
    isEditorial: spec.editorial,
    allowSameTitle: spec.allowSameTitle,
    tagSlugs: spec.tags,
    body,
  })
  if (spec.editorial && issueId) {
    const { error: eErr } = await sb.from('issues').update({ editorial_id: saved.id }).eq('id', issueId)
    if (eErr) throw new Error(`draft saved (${saved.id}) but the issue's editorial could not be set: ${eErr.message}`)
  }
  console.log(`✓ draft "${spec.title}" by ${author.display_name}: ${saved.id}  (${body.length} blocks, ${saved.readMinutes} min)  slug ${saved.slug}`)
}

main().catch((e) => {
  console.error(e.message ?? e)
  process.exit(1)
})
