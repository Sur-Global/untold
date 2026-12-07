'use server'

import { revalidatePath } from 'next/cache'
import { after } from 'next/server'
import { notifyFeatureRequest, readFeatureRequest, syncFeatureRequest } from '@/lib/feature-request'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { markSaveOfUnpublished } from '@/lib/supabase/public-cache'
import { requireCreator } from '@/lib/require-creator'
import { isEditorRole } from '@/lib/require-editor'
import { slugify } from '@/lib/utils'
import { resolveSourceLocale } from '@/lib/resolve-source-locale'
import { readLanguageAvailability } from '@/lib/language-availability'
import { readDeclaration, recordDeclaration } from '@/lib/declaration'
import { saveLanguageAvailability } from '@/lib/save-language-availability'
import { publishNewContent } from '@/lib/publish-new-content'
import { resolveAuthorId, requestedAuthorId } from '@/lib/resolve-author'
import { logActivity } from '@/lib/actions/activity-log'
import { markTranslationsStale, saveSourceText } from '@/lib/translation-sync'

export async function createVideo(formData: FormData) {
  const { user, profile } = await requireCreator()
  const supabase = await createClient()
  const sourceLocale = resolveSourceLocale(formData)
  const declared = readDeclaration(formData)
  if (formData.get('publish') === 'true' && !declared) {
    throw new Error('Please confirm the responsibility statement before publishing')
  }
  const authorId = await resolveAuthorId(supabase, formData, user, profile.role)

  const title = (formData.get('title') as string).trim()
  const bodyRaw = formData.get('body') as string | null
  const body = bodyRaw ? JSON.parse(bodyRaw) : null
  const embedUrl = (formData.get('embed_url') as string).trim()
  const thumbnailUrl = (formData.get('thumbnail_url') as string)?.trim() || null
  const duration = (formData.get('duration') as string)?.trim() || null
  const tagIdsRaw = formData.get('tag_ids') as string | null
  const featureRequested = formData.get('feature_requested') === 'true'
  const chaptersRaw = formData.get('chapters') as string | null
  const layoutStyle = (formData.get('layout_style') as string)?.trim() || 'standard'
  const transcriptRaw = formData.get('transcript') as string | null
  const transcript = transcriptRaw ? JSON.parse(transcriptRaw) : null

  const slug = `${slugify(title)}-${Date.now().toString(36)}`

  const { data: content, error } = await (supabase as any)
    .from('content')
    .insert({
      type: 'video',
      author_id: authorId,
      slug,
      source_locale: sourceLocale,
      ...(readLanguageAvailability(formData) ?? {}),
      declaration_accepted_at: declared ? new Date().toISOString() : null,
      status: 'draft',
      cover_image_url: thumbnailUrl,
      feature_requested_at: featureRequested ? new Date().toISOString() : null,
    })
    .select('id')
    .single()

  if (error || !content) throw new Error(error?.message ?? 'Failed to create video')

  const { error: translationError } = await (supabase as any)
    .from('content_translations')
    .insert({
      content_id: content.id,
      locale: sourceLocale,
      title,
      body,
    })

  if (translationError) throw new Error(translationError.message ?? 'Failed to save video translation')

  const chapters = chaptersRaw ? JSON.parse(chaptersRaw) : []

  const { error: metaError } = await (supabase as any)
    .from('video_meta')
    .insert({
      content_id: content.id,
      embed_url: embedUrl,
      thumbnail_url: thumbnailUrl,
      duration,
      chapters,
      layout_style: layoutStyle,
      transcript,
    })

  if (metaError) throw new Error(metaError.message ?? 'Failed to save video metadata')

  // Sync tags
  const tagIds = tagIdsRaw ? (JSON.parse(tagIdsRaw) as string[]) : []
  if (tagIds.length > 0) {
    await (supabase as any)
      .from('content_tags')
      .insert(tagIds.map((tag_id: string) => ({ content_id: content.id, tag_id })))
  }

  await logActivity({ entityType: 'video', entityId: content.id, entityLabel: title, action: authorId === user.id ? 'created' : 'created_on_behalf' })

  // "Publish" button on the create form: publish right away instead of saving a draft
  if (formData.get('publish') === 'true') {
    await publishNewContent(supabase, content.id, 'video')
    await logActivity({ entityType: 'video', entityId: content.id, entityLabel: title, action: 'published' })
  }

  revalidatePath('/dashboard')
  redirect(`/dashboard/videos/${content.id}/edit`)
}

export async function updateVideo(id: string, formData: FormData) {
  const { user, profile } = await requireCreator()
  const supabase = await createClient()

  // An autosave of a draft cannot show to visitors yet, so it does not clear what they are shown
  const { data: current } = await (supabase as any).from('content').select('status').eq('id', id).maybeSingle()
  markSaveOfUnpublished(current?.status !== 'published')

  const title = (formData.get('title') as string).trim()
  const bodyRaw = formData.get('body') as string | null
  const body = bodyRaw ? JSON.parse(bodyRaw) : null
  const embedUrl = (formData.get('embed_url') as string).trim()
  const thumbnailUrl = (formData.get('thumbnail_url') as string)?.trim() || null
  const duration = (formData.get('duration') as string)?.trim() || null
  const tagIdsRaw = formData.get('tag_ids') as string | null
  const featureRequest = readFeatureRequest(formData)
  const chaptersRaw = formData.get('chapters') as string | null
  const layoutStyle = (formData.get('layout_style') as string)?.trim() || 'standard'
  const transcriptRaw = formData.get('transcript') as string | null
  const transcript = transcriptRaw ? JSON.parse(transcriptRaw) : undefined

  const newAuthorId = await requestedAuthorId(supabase, formData, profile.role)

  const updateQuery = (supabase as any)
    .from('content')
    .update({
      ...(newAuthorId ? { author_id: newAuthorId } : {}),
      cover_image_url: thumbnailUrl,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
  if (!isEditorRole(profile.role)) updateQuery.eq('author_id', user.id)
  const { data: owned } = await updateQuery.select('id, source_locale').single()

  if (!owned) return
  const sourceLocale: string = owned.source_locale ?? 'en'
  await saveLanguageAvailability(supabase, id, sourceLocale, formData)
  await recordDeclaration(supabase, id, formData)
  await syncFeatureRequest(id, featureRequest)
  after(() => notifyFeatureRequest(id))

  await markTranslationsStale(supabase, id, sourceLocale, await saveSourceText(supabase, id, sourceLocale, { title, body }))

  const chapters = chaptersRaw ? JSON.parse(chaptersRaw) : []

  // Only include transcript in upsert if it was provided (undefined = don't overwrite)
  const metaPayload: Record<string, unknown> = {
    content_id: id,
    embed_url: embedUrl,
    thumbnail_url: thumbnailUrl,
    duration,
    chapters,
    layout_style: layoutStyle,
  }
  if (transcript !== undefined) metaPayload.transcript = transcript

  await (supabase as any)
    .from('video_meta')
    .upsert(metaPayload, { onConflict: 'content_id' })

  // Sync tags
  const tagIds = tagIdsRaw ? (JSON.parse(tagIdsRaw) as string[]) : []
  await (supabase as any).from('content_tags').delete().eq('content_id', id)
  if (tagIds.length > 0) {
    await (supabase as any)
      .from('content_tags')
      .insert(tagIds.map((tag_id: string) => ({ content_id: id, tag_id })))
  }

  revalidatePath(`/dashboard/videos/${id}/edit`)
  revalidatePath('/dashboard')
}
