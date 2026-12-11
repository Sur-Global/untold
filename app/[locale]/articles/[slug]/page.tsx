import { notFound } from 'next/navigation'
import { after } from 'next/server'
import type { Metadata } from 'next'
import { getTranslations } from 'next-intl/server'
import { createClient } from '@/lib/supabase/server'
import { getTranslation } from '@/lib/content'
import { LanguageNotice } from '@/components/content/LanguageNotice'
import { translateOnVisit } from '@/lib/visit-translation'
import { computeReadTime } from '@/lib/readTime'
import { renderCreditHtml } from '@/lib/photo-credit'
import { TEXT_LINK_CLASSES } from '@/lib/link-style'
import { sanitizeBioHtml } from '@/lib/sanitize-bio-html'
import { formatDate } from '@/lib/format-date'
import { Navigation } from '@/components/layout/Navigation'
import { Footer } from '@/components/layout/Footer'
import { loadContentMetadata } from '@/lib/data/content-metadata'
import { RelatedContent } from '@/components/content/RelatedContent'
import { TopicKicker } from '@/components/content/TopicKicker'
import { OtherTags } from '@/components/content/OtherTags'
import { loadContentTopics } from '@/lib/data/topics'
import { ArticleBody } from '@/components/content/ArticleBody'
import { BodyTranslationLoader } from '@/components/content/BodyTranslationLoader'
import { AuthorBioLoader } from '@/components/content/AuthorBioLoader'
import { PageTranslationPlaceholder } from '@/components/content/PageTranslationPlaceholder'
import { LikeButton } from '@/components/social/LikeButton'
import { BookmarkButton } from '@/components/social/BookmarkButton'
import { ShareButton } from '@/components/social/ShareButton'
import Link from 'next/link'
import { Link as IntlLink } from '@/i18n/navigation'
import { SocialLinks } from '@/components/author/SocialLinks'
import { ArticleRow } from '@/components/home/LatestSection'
import { loadIssueArticles, toIssueItems } from '@/lib/data/issue-articles'
import { triggerListingTranslations } from '@/lib/trigger-listing-translations'
import { issueMonthLabel } from '@/lib/issues'
import { locationName } from '@/lib/countries'
import { EditContentButton } from '@/components/content/EditContentButton'

interface PageProps {
  params: Promise<{ locale: string; slug: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale, slug } = await params
  return loadContentMetadata({ type: 'article', slug, locale })
}

export default async function ArticlePage({ params }: PageProps) {
  const { locale, slug } = await params
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  let navUserRole: string | null = null
  if (user) {
    const { data: navProfile } = await (supabase as any)
      .from('profiles').select('role').eq('id', user.id).single()
    navUserRole = navProfile?.role ?? null
  }
  const navProps = { isLoggedIn: !!user, userRole: navUserRole as any }

  const { data: article } = await (supabase as any)
    .from('content')
    .select(`
      id, slug, likes_count, published_at, cover_image_url, image_credits, source_locale, single_language, subtitle_locales,
      profiles!author_id ( id, display_name, slug, avatar_url, bio, profile_translations, location_country, followers_count, role, social_bluesky, social_linkedin, social_instagram, social_medium, social_custom_url ),
      content_tags ( tags ( slug, names, is_topic ) )
    `)
    .eq('slug', slug)
    .eq('type', 'article')
    .eq('status', 'published')
    .single()

  if (!article) notFound()

  // "Only available in this language" content is never translated: readers in any
  // language get the original, with a label (see LanguageNotice)
  const singleLanguage: boolean = !!article.single_language
  const sourceLocale: string = article.source_locale ?? 'en'
  const contentLocale: string = singleLanguage ? sourceLocale : locale

  // Fetch only the locales this page can actually render (reader's, source, and en fallback),
  // rather than downloading every language's full body JSON on every uncached load.
  const neededLocales = Array.from(new Set([contentLocale, sourceLocale, 'en']))
  let { data: translations } = await (supabase as any)
    .from('content_translations')
    .select('title, excerpt, featured_summary, body, locale')
    .eq('content_id', article.id)
    .in('locale', neededLocales)

  if (!translations?.length) {
    const fallbackRes = await (supabase as any)
      .from('content_translations')
      .select('title, excerpt, featured_summary, body, locale')
      .eq('content_id', article.id)
      .limit(1)
    translations = fallbackRes.data ?? []
  }

  const tFound = getTranslation(translations ?? [], contentLocale)
  if (!tFound) notFound()

  // Is this the editorial of a numbered issue? Then the page looks different: straight to the text,
  // then the issue's articles, and the author's card last.
  const { data: editorialIssues } = await (supabase as any)
    .from('issues')
    .select('id, issue_date, status')
    .eq('editorial_id', article.id)
    .order('issue_date', { ascending: false })
    .limit(1)
  const editorialIssue: { id: string; issue_date: string } | null = editorialIssues?.[0] ?? null
  const issueRows = editorialIssue ? await loadIssueArticles(supabase, editorialIssue.id, article.id) : []

  const author = article.profiles
  const authorLocation = locationName(author?.location_country, locale)
  const tags = (article.content_tags ?? []).map((ct: any) => ct.tags).filter(Boolean)
  const topics = await loadContentTopics(tags, locale)

  const sourceTranslation = (translations ?? []).find((tr: any) => tr.locale === sourceLocale)
  const sourceBody = sourceTranslation?.body as Record<string, unknown> | null

  // getTranslation falls back to source locale when no locale row exists — detect that case
  const foundFallback = tFound.locale !== contentLocale
  const foundBody = foundFallback ? null : (tFound.body as Record<string, unknown> | null)
  const untranslated = contentLocale !== sourceLocale && !!sourceBody && (foundFallback || !foundBody)
  // Translating on visit is off (lib/visit-translation.ts): an article without a finished translation is
  // shown whole in its original language, with the "Only in …" label, instead of waiting for DeepL
  const showOriginal = untranslated && !translateOnVisit() && !!sourceTranslation
  const t = showOriginal ? sourceTranslation : tFound
  const usingFallback = showOriginal ? false : foundFallback
  const body = showOriginal ? sourceBody : foundBody
  const needsBody = untranslated && !showOriginal

  // Author bio translation
  const profileTrans = author?.profile_translations as Record<string, any> | null
  const translatedBio = profileTrans?.[locale]?.bio ?? null
  const needsAuthorBio = translateOnVisit() && locale !== sourceLocale && !!author?.bio && !translatedBio

  // Source-language bio fields extracted from Ghost (stored by import script)
  const sourceBioHtml = profileTrans?._source_bio_html ?? null
  // The imported heading ("Sobre Galo", "Sobre la autora") is in the source language: only use it there,
  // other languages get the translated "About Galo" / "À propos de Galo"
  const sourceBioHeading = locale === sourceLocale ? (profileTrans?._source_bio_heading ?? null) : null

  if (needsBody || needsAuthorBio) {
    after(async () => {
      try {
        await fetch(`${process.env.NEXT_PUBLIC_SITE_URL}/api/translate`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-translate-secret': process.env.TRANSLATE_API_SECRET!,
          },
          body: JSON.stringify({ contentId: article.id, locale }),
        })
      } catch (err) {
        console.error('[translation-trigger] failed:', err)
      }
    })
  }

  let isLiked = false
  let isBookmarked = false
  if (user) {
    const [{ data: like }, { data: bookmark }] = await Promise.all([
      (supabase as any)
        .from('likes')
        .select('user_id')
        .eq('user_id', user.id)
        .eq('content_id', article.id)
        .maybeSingle(),
      (supabase as any)
        .from('bookmarks')
        .select('user_id')
        .eq('user_id', user.id)
        .eq('content_id', article.id)
        .maybeSingle(),
    ])
    isLiked = !!like
    isBookmarked = !!bookmark
  }

  // the same count the listings use (words of the visible text only; the old count read the stored JSON, so ids, links and
  // image data inflated it and the article page disagreed with the cards)
  const minutes = computeReadTime(body)
  const [tContent, tAuthor, tIssues, tHome] = await Promise.all([
    getTranslations({ locale, namespace: 'content' }),
    getTranslations({ locale, namespace: 'author' }),
    getTranslations({ locale, namespace: 'issues' }),
    getTranslations({ locale, namespace: 'home' }),
  ])
  const issueItems = toIssueItems(issueRows, locale, (m) => tContent('readTime', { minutes: m }))
  const untranslatedIssueIds = issueRows
    .filter((r: any) => !r.single_language && !(r.content_translations ?? []).some((tr: any) => tr.locale === locale))
    .map((r: any) => r.id)
  if (untranslatedIssueIds.length > 0 && translateOnVisit()) after(() => triggerListingTranslations(untranslatedIssueIds, locale))

  // Reusable action button style using design tokens
  const actionButtonClass = [
    'flex items-center gap-2 px-4 h-[38px] rounded-[10px]',
    'bg-card border border-primary/20',
    "text-sm font-['JetBrains_Mono',monospace] text-muted-foreground",
    'transition-colors hover:bg-primary/5',
    'disabled:opacity-50 disabled:cursor-not-allowed',
  ].join(' ')

  const actionBar = (
  <div className="flex items-center gap-4 mb-10">
    <LikeButton
      contentId={article.id}
      initialIsLiked={isLiked}
      initialCount={article.likes_count ?? 0}
      isLoggedIn={!!user}
      className={actionButtonClass}
    />
    <BookmarkButton
      contentId={article.id}
      initialIsBookmarked={isBookmarked}
      isLoggedIn={!!user}
      className={actionButtonClass}
    />
    <ShareButton title={t.title} className={actionButtonClass} />
    <EditContentButton type="article" contentId={article.id} authorId={author?.id} userId={user?.id} role={navUserRole} className={actionButtonClass} />
  </div>
  )

  return (
    <>
      <Navigation {...navProps} />
      <main className="bg-background min-h-screen">
        <div className="max-w-[900px] mx-auto px-6 py-8">

          {/* Back */}
          <IntlLink
            href={editorialIssue ? '/issues' : '/articles'}
            className="inline-flex items-center gap-2 text-sm text-muted-foreground font-['JetBrains_Mono',monospace] tracking-[0.28px] mb-8 hover:text-primary transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
              <path d="M10 3L5 8L10 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            {tContent('back')}
          </IntlLink>

          <article>
            {usingFallback ? (
              /* First visit in this language — hide all content, show translating placeholder */
              <PageTranslationPlaceholder
                contentId={article.id}
                locale={locale}
                coverImageUrl={article.cover_image_url}
              />
            ) : (
              <>
                {/* Main topic, and one more to explore */}
                {!editorialIssue && <TopicKicker primary={topics.primary} related={topics.related} exploreAlso={tContent('exploreAlso')} className="mb-8" />}

                {/* Title */}
                {editorialIssue && (
                  <p
                    className="mb-6 inline-flex min-h-9 items-center rounded-full px-5 py-1.5 text-[13px] uppercase tracking-[0.08em]"
                    style={{ background: '#000', color: '#D2FE73', fontFamily: 'var(--font-aeonik), Aeonik, sans-serif', fontWeight: 400 }}
                  >
                    {tIssues('editorialOf', { month: issueMonthLabel(editorialIssue.issue_date, locale) })}
                  </p>
                )}
                {(singleLanguage || showOriginal) && <LanguageNotice sourceLocale={sourceLocale} subtitleLocales={article.subtitle_locales} />}
                <h1
                  className="font-heading text-foreground mb-6"
                  style={{ fontSize: 50, lineHeight: '61.6px', letterSpacing: '-0.56px', maxWidth: 752 }}
                >
                  {t.title}
                </h1>

                {/* Excerpt */}
                {!editorialIssue && t.excerpt && (
                  <p className="text-2xl text-muted-foreground leading-tight mb-8">{t.excerpt}</p>
                )}

                {/* Cover image */}
                {!editorialIssue && article.cover_image_url && (
                  <figure className="mb-8">
                    <div className="rounded-2xl overflow-hidden shadow-[0px_4px_16px_0px_rgba(44,36,32,0.1),0px_8px_32px_0px_rgba(44,36,32,0.06)]">
                      <img
                        src={article.cover_image_url}
                        alt={t.title}
                        className="w-full h-auto block"
                      />
                    </div>
                    {article.image_credits && (
                      <figcaption
                        className="mt-3 px-4 py-4 rounded-[10px] text-sm leading-[1.43]"
                        style={{ background: 'rgba(120,113,108,0.1)' }}
                      >
                        <strong style={{ color: '#78716c', fontFamily: 'var(--font-aeonik), Aeonik, sans-serif', fontWeight: 700 }}>{tContent('credits')}</strong>
                        <span
                          className={TEXT_LINK_CLASSES}
                          style={{ color: '#78716c', fontFamily: 'var(--font-aeonik), Aeonik, sans-serif' }}
                          dangerouslySetInnerHTML={{ __html: renderCreditHtml(article.image_credits) }}
                        />
                      </figcaption>
                    )}
                  </figure>
                )}

                {/* Author + meta bar */}
                {!editorialIssue && (
                <div className="flex items-center justify-between py-5 mb-6 border-b border-border">
                  {/* Author */}
                  <div className="flex items-center gap-3">
                    <Link
                      href={`/author/${author?.slug}`}
                      aria-label={author?.display_name}
                      className="block w-12 h-12 rounded-full flex-shrink-0 overflow-hidden border-2 border-primary/20"
                    >
                      {author?.avatar_url ? (
                        <img src={author.avatar_url} alt={author.display_name} className="w-full h-full object-cover object-top" />
                      ) : (
                        <div className="w-full h-full bg-primary/10 flex items-center justify-center text-primary font-semibold">
                          {author?.display_name?.[0]?.toUpperCase() ?? '?'}
                        </div>
                      )}
                    </Link>
                    <Link href={`/author/${author?.slug}`} className="text-sm font-semibold text-foreground hover:text-primary transition-colors">
                      {author?.display_name}
                    </Link>
                  </div>

                  {/* Date + read time — compact on mobile, icons on desktop */}
                  <div className="text-sm text-muted-foreground">
                    {/* Mobile: single line, no icons */}
                    <div className="flex sm:hidden items-center gap-1.5 whitespace-nowrap">
                      {article.published_at && (
                        <span>{formatDate(article.published_at, locale, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                      )}
                      {article.published_at && <span style={{ opacity: 0.4 }}>·</span>}
                      <span>{tContent('readTime', { minutes })}</span>
                    </div>
                    {/* Desktop: icons */}
                    <div className="hidden sm:flex items-center gap-6">
                      {article.published_at && (
                        <div className="flex items-center gap-1.5">
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                            <rect x="2" y="3" width="12" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.2"/>
                            <path d="M5 2v2M11 2v2M2 7h12" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
                          </svg>
                          <span>{formatDate(article.published_at, locale, { month: 'long', day: 'numeric', year: 'numeric' })}</span>
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.2"/>
                          <path d="M8 5v3.5l2.5 1.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
                        </svg>
                        <span>{tContent('readTime', { minutes })}</span>
                      </div>
                    </div>
                  </div>
                </div>

                )}

                {!editorialIssue && actionBar}

                {/* Body */}
                <BodyTranslationLoader
                  contentId={article.id}
                  locale={locale}
                  isTranslating={needsBody}
                  field="body"
                  fallback={sourceBody}
                  initialContent={body}
                />

                {editorialIssue && (
                  <>
                    <div className="mt-10">{actionBar}</div>
                    {issueItems.length > 0 && (
                      <section className="mt-12" aria-label={tIssues('inThisIssue')}>
                        <div className="pb-3" style={{ borderBottom: '2px solid #000' }}>
                          <h2 style={{ color: '#000' }}>{tIssues('inThisIssue')}</h2>
                        </div>
                        <div className="mt-6">
                          {issueItems.map((item, i) => (
                            <ArticleRow
                              key={item.slug}
                              item={item}
                              first={i === 0}
                              labels={{ title: '', viewAll: '', editorial: '', readMore: '', newBadge: tHome('latestNew') }}
                            />
                          ))}
                        </div>
                      </section>
                    )}
                  </>
                )}

                {/* About the Author */}
                {author && (
                  <div
                    className="mt-16 rounded-2xl"
                    style={{
                      background: '#fff',
                      border: '1px solid rgba(0,0,0,0.08)',
                      padding: '32px',
                      boxShadow: '0 2px 16px rgba(0,0,0,0.06)',
                    }}
                  >
                    {/* Author name — full-width card header */}
                    <Link href={`/author/${author.slug}`} className="hover:text-primary transition-colors inline-block mb-6">
                      <h3
                        style={{
                          fontFamily: 'var(--font-aeonik), Aeonik, sans-serif',
                          fontWeight: 700,
                          fontSize: 22,
                          color: '#111',
                          letterSpacing: '-0.01em',
                          lineHeight: 1.1,
                        }}
                      >
                        {author.display_name}
                      </h3>
                      {authorLocation && (
                        <p style={{ fontSize: 13, color: '#6b7280', fontFamily: 'var(--font-aeonik), Aeonik, sans-serif', marginTop: 4 }}>
                          {authorLocation}
                        </p>
                      )}
                    </Link>

                    {/* Avatar (left) + bio (right) */}
                    <div className="flex items-start gap-6">
                      {/* Large circular avatar */}
                      <Link
                        href={`/author/${author.slug}`}
                        aria-label={author.display_name}
                        className="block flex-shrink-0 overflow-hidden rounded-full"
                        style={{ width: 160, height: 160, border: '2px solid #A9A8E9' }}
                      >
                        {author.avatar_url ? (
                          <img src={author.avatar_url} alt={author.display_name} className="w-full h-full object-cover object-top" />
                        ) : (
                          <div
                            className="w-full h-full flex items-center justify-center"
                            style={{ background: 'rgba(169,168,233,0.1)', fontSize: 52, fontWeight: 500, color: '#A9A8E9', fontFamily: 'var(--font-aeonik), Aeonik, sans-serif' }}
                          >
                            {author.display_name?.[0]?.toUpperCase() ?? '?'}
                          </div>
                        )}
                      </Link>

                      {/* Bio text area */}
                      <div className="flex-1 min-w-0">
                        {/* "About [Name]" subheading */}
                        <p
                          style={{
                            fontFamily: 'var(--font-aeonik), Aeonik, sans-serif',
                            fontSize: 15,
                            fontWeight: 500,
                            color: '#111',
                            marginBottom: 10,
                          }}
                        >
                          {sourceBioHeading || tContent('aboutName', { name: author.display_name?.split(' ')[0] ?? author.display_name })}
                        </p>

                        {/* Bio — HTML with links for source locale, translated text otherwise */}
                        {(author.bio || sourceBioHtml) && (
                          <div className="mb-5">
                            {sourceBioHtml && !translatedBio ? (
                              <div
                                className={`text-sm leading-relaxed ${TEXT_LINK_CLASSES}`}
                                style={{ color: '#4b5563' }}
                                dangerouslySetInnerHTML={{ __html: sanitizeBioHtml(sourceBioHtml) }}
                              />
                            ) : (
                              <AuthorBioLoader
                                initialBio={translatedBio ?? (needsAuthorBio ? null : author.bio)}
                                needsTranslation={needsAuthorBio}
                                contentId={article.id}
                                authorId={author.id}
                                locale={locale}
                              />
                            )}
                          </div>
                        )}

                        {/* Social links — open in a new tab */}
                        {(author.social_bluesky || author.social_linkedin || author.social_instagram || author.social_medium || author.social_custom_url) && (
                          <SocialLinks
                            tone="light"
                            bluesky={author.social_bluesky}
                            linkedin={author.social_linkedin}
                            instagram={author.social_instagram}
                            medium={author.social_medium}
                            customUrl={author.social_custom_url}
                            className="mb-4"
                          />
                        )}

                        {/* View profile link */}
                        <div>
                          <Link
                            href={`/author/${author.slug}`}
                            className="inline-flex items-center gap-1 hover:text-primary transition-colors"
                            style={{
                              fontFamily: 'var(--font-aeonik), Aeonik, sans-serif',
                              fontSize: 13,
                              fontWeight: 500,
                              color: '#111',
                              letterSpacing: '0.02em',
                              textDecoration: 'none',
                            }}
                          >
                            {tAuthor('viewProfile')}
                          </Link>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
            {!editorialIssue && <OtherTags tags={topics.others} label={tContent('otherTags')} />}
          </article>
        </div>
      </main>
      {/* An issue's editorial already lists the issue's articles */}
      {!editorialIssue && <RelatedContent contentId={article.id} type="article" locale={locale} userId={user?.id} />}
      <Footer />
    </>
  )
}
