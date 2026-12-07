'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { markSaveOfUnpublished } from '@/lib/supabase/public-cache'
import { requireCreator } from '@/lib/require-creator'
import { requireDeclaration } from '@/lib/declaration'
import { notifyFeatureRequest, readFeatureRequest, syncFeatureRequest } from '@/lib/feature-request'
import { isEditorRole } from '@/lib/require-editor'
import { slugify } from '@/lib/utils'
import { computeReadTime } from '@/lib/readTime'
import { resolveSourceLocale } from '@/lib/resolve-source-locale'
import { readLanguageAvailability } from '@/lib/language-availability'
import { readDeclaration, recordDeclaration } from '@/lib/declaration'
import { saveLanguageAvailability } from '@/lib/save-language-availability'
import { publishNewContent } from '@/lib/publish-new-content'
import { resolveAuthorId, requestedAuthorId } from '@/lib/resolve-author'
import { logActivity, getContentLogInfo } from '@/lib/actions/activity-log'
import { publishErrorMessage } from '@/lib/profile-complete'
import { translateOnPublish } from '@/lib/visit-translation'
import { externalizeInlineImages } from '@/lib/externalize-inline-images'

export async function createArticle(formData: FormData) {
  const { user, profile } = await requireCreator()
  const supabase = await createClient()
  const sourceLocale = resolveSourceLocale(formData)
  const declared = readDeclaration(formData)
  if (formData.get('publish') === 'true' && !declared) {
    throw new Error('Please confirm the responsibility statement before publishing')
  }
  const authorId = await resolveAuthorId(supabase, formData, user, profile.role)

  const title = (formData.get('title') as string).trim()
  const excerpt = (formData.get('excerpt') as string)?.trim() || null
  const featuredSummary = (formData.get('featured_summary') as string)?.trim() || null
  const coverImageUrl = (formData.get('cover_image_url') as string)?.trim() || null
  const imageCredits = (formData.get('image_credits') as string)?.trim() || null
  const body = formData.get('body') as string | null
  const tagIdsRaw = formData.get('tag_ids') as string | null
  const featureRequested = formData.get('feature_requested') === 'true'

  // Append a short timestamp suffix to ensure slug uniqueness
  const slug = `${slugify(title)}-${Date.now().toString(36)}`

  const { data: content, error } = await (supabase as any)
    .from('content')
    .insert({
      type: 'article',
      author_id: authorId,
      slug,
      source_locale: sourceLocale,
      ...(readLanguageAvailability(formData) ?? {}),
      declaration_accepted_at: declared ? new Date().toISOString() : null,
      status: 'draft',
      cover_image_url: coverImageUrl,
      image_credits: imageCredits,
      feature_requested_at: featureRequested ? new Date().toISOString() : null,
    })
    .select('id')
    .single()

  if (error || !content) throw new Error(error?.message ?? 'Failed to create article')

  const bodyJson = body ? (() => { try { return JSON.parse(body) } catch { return null } })() : null

  const { error: translationError } = await (supabase as any).from('content_translations').insert({
    content_id: content.id,
    locale: sourceLocale,
    title,
    excerpt,
    featured_summary: featuredSummary,
    body: bodyJson,
  })

  if (translationError) throw new Error(translationError.message ?? 'Failed to save article content')

  const readTimeMinutes = bodyJson ? computeReadTime(bodyJson) : null
  if (readTimeMinutes !== null) {
    await (supabase as any)
      .from('content')
      .update({ read_time_minutes: readTimeMinutes })
      .eq('id', content.id)
      .eq('author_id', authorId)
  }

  // Sync tags
  const tagIds = tagIdsRaw ? JSON.parse(tagIdsRaw) as string[] : []
  if (tagIds.length > 0) {
    await (supabase as any)
      .from('content_tags')
      .insert(tagIds.map((tag_id: string) => ({ content_id: content.id, tag_id })))
  }

  await logActivity({ entityType: 'article', entityId: content.id, entityLabel: title, action: authorId === user.id ? 'created' : 'created_on_behalf' })

  // "Publish" button on the create form: publish right away instead of saving a draft
  if (formData.get('publish') === 'true') {
    await publishNewContent(supabase, content.id, 'article')
    await logActivity({ entityType: 'article', entityId: content.id, entityLabel: title, action: 'published' })
  }

  revalidatePath('/dashboard/articles')
  redirect(`/dashboard/articles/${content.id}/edit`)
}

export async function updateArticle(id: string, formData: FormData) {
  const { user, profile } = await requireCreator()
  const supabase = await createClient()

  const canManageAll = isEditorRole(profile.role)
  const editLocale = (formData.get('edit_locale') as string) || 'en'

  // Security: verify access and get source_locale from DB
  const { data: contentMeta } = await (supabase as any)
    .from('content')
    .select('source_locale, author_id, status')
    .eq('id', id)
    .single()

  if (!contentMeta) throw new Error('Article not found')
  if (!canManageAll && contentMeta.author_id !== user.id) throw new Error('Unauthorized')
  // An autosave of a draft cannot show to visitors yet, so it does not clear what they are shown
  markSaveOfUnpublished(contentMeta.status !== 'published')

  const sourceLocale: string = contentMeta.source_locale ?? 'en'
  await saveLanguageAvailability(supabase, id, sourceLocale, formData)
  await recordDeclaration(supabase, id, formData)

  const title = (formData.get('title') as string)?.trim() || ''
  const excerpt = (formData.get('excerpt') as string)?.trim() || null
  const featuredSummary = (formData.get('featured_summary') as string)?.trim() || null
  const coverImageUrl = (formData.get('cover_image_url') as string)?.trim() || null
  const imageCredits = (formData.get('image_credits') as string)?.trim() || null
  const body = formData.get('body') as string | null
  const tagIdsRaw = formData.get('tag_ids') as string | null
  const featureRequest = readFeatureRequest(formData)

  const newAuthorId = await requestedAuthorId(supabase, formData, profile.role)

  // Update global fields (cover image etc.) — always, not locale-specific
  await (supabase as any)
    .from('content')
    .update({
      ...(newAuthorId ? { author_id: newAuthorId } : {}),
      cover_image_url: coverImageUrl,
      image_credits: imageCredits,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)

  await syncFeatureRequest(id, featureRequest)
  after(() => notifyFeatureRequest(id))

  const bodyJson = body ? (() => { try { return JSON.parse(body) } catch { return null } })() : null
  // pictures pasted as a data: address go to storage like any other upload (keeps the article light)
  if (bodyJson) await externalizeInlineImages(bodyJson, user.id)

  // Detect changes before upserting so we can invalidate stale translations
  const { data: currentTr } = await (supabase as any)
    .from('content_translations')
    .select('title, excerpt, body')
    .eq('content_id', id)
    .eq('locale', editLocale)
    .maybeSingle()

  const titleChanged = currentTr?.title !== title
  const excerptChanged = currentTr?.excerpt !== excerpt
  const bodyChanged = JSON.stringify(currentTr?.body ?? null) !== JSON.stringify(bodyJson)

  await (supabase as any)
    .from('content_translations')
    .upsert({
      content_id: id,
      locale: editLocale,
      title,
      excerpt,
      featured_summary: featuredSummary,
      body: bodyJson,
      // Non-source locale edits are manual — prevent auto-retranslation from overwriting
      ...(editLocale !== sourceLocale ? { is_auto_translated: false } : {}),
    }, { onConflict: 'content_id,locale' })

  // Null out stale translations in other locales only when editing the source
  if (editLocale === sourceLocale && (titleChanged || excerptChanged || bodyChanged)) {
    const staleFields: Record<string, null> = {}
    if (titleChanged) staleFields.title = null
    if (excerptChanged) staleFields.excerpt = null
    if (bodyChanged) staleFields.body = null
    await (supabase as any)
      .from('content_translations')
      .update(staleFields)
      .eq('content_id', id)
      .neq('locale', editLocale)
      // Versions someone edited by hand are theirs — only automatic translations are refreshed
      .or('is_auto_translated.is.null,is_auto_translated.eq.true')
  }

  if (bodyJson && editLocale === sourceLocale) {
    const readTimeMinutes = computeReadTime(bodyJson)
    if (readTimeMinutes !== null) {
      await (supabase as any)
        .from('content')
        .update({ read_time_minutes: readTimeMinutes })
        .eq('id', id)
    }
  }

  // Sync tags (global, not per-locale)
  const tagIds = tagIdsRaw ? JSON.parse(tagIdsRaw) as string[] : []
  await (supabase as any).from('content_tags').delete().eq('content_id', id)
  if (tagIds.length > 0) {
    await (supabase as any)
      .from('content_tags')
      .insert(tagIds.map((tag_id: string) => ({ content_id: id, tag_id })))
  }

  revalidatePath(`/dashboard/articles/${id}/edit`)
}

export async function publishArticle(id: string, formData: FormData) {
  const { user, profile } = await requireCreator()
  const supabase = await createClient()
  // Publishing needs the creator's "I take responsibility" confirmation (recorded the first time)
  await requireDeclaration(supabase, id, formData)

  const query = (supabase as any)
    .from('content')
    .update({ status: 'published', published_at: new Date().toISOString() })
    .eq('id', id)
  if (!isEditorRole(profile.role)) query.eq('author_id', user.id)
  const { error: publishError } = await query
  if (publishError) throw new Error(publishErrorMessage(publishError))

  const { label } = await getContentLogInfo(supabase, id)
  await logActivity({ entityType: 'article', entityId: id, entityLabel: label, action: 'published' })

  revalidatePath('/dashboard/articles')
  revalidatePath(`/dashboard/articles/${id}/edit`)

  after(async () => {
    await notifyFeatureRequest(id)
    // DeepL on publish is off unless TRANSLATE_ON_PUBLISH=on (lib/visit-translation.ts): new content is translated by hand
    if (translateOnPublish()) try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_SITE_URL}/api/translate`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-translate-secret': process.env.TRANSLATE_API_SECRET!,
        },
        body: JSON.stringify({ contentId: id }),
      })
      if (!res.ok) {
        console.error(`Translation trigger failed for ${id}: ${res.status}`)
      }
    } catch (err) {
      console.error(`Translation trigger error for ${id}:`, err)
    }
  })
}

export async function unpublishArticle(id: string, _formData: FormData) {
  const { user, profile } = await requireCreator()
  const supabase = await createClient()

  const query = (supabase as any)
    .from('content')
    .update({ status: 'draft', published_at: null })
    .eq('id', id)
  if (!isEditorRole(profile.role)) query.eq('author_id', user.id)
  await query

  const { label } = await getContentLogInfo(supabase, id)
  await logActivity({ entityType: 'article', entityId: id, entityLabel: label, action: 'unpublished' })

  revalidatePath('/dashboard/articles')
  revalidatePath(`/dashboard/articles/${id}/edit`)
}

export async function deleteArticle(id: string) {
  const { user, profile } = await requireCreator()
  const supabase = await createClient()

  const { label } = await getContentLogInfo(supabase, id)

  const query = (supabase as any).from('content').delete().eq('id', id)
  if (!isEditorRole(profile.role)) query.eq('author_id', user.id)
  await query

  await logActivity({ entityType: 'article', entityId: id, entityLabel: label, action: 'deleted' })

  revalidatePath('/dashboard/articles')
  redirect('/dashboard/articles')
}
