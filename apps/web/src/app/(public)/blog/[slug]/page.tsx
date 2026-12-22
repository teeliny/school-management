import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Newspaper } from "lucide-react";
import { blogBodyPlainText, renderBlogBodyHtml } from "@school/types";
import { EmptyState } from "../../../../components/molecules/empty-state";
import {
  blogMediaPath,
  blogMediaUrl,
  bylineText,
  fetchPublicBlogPost,
  formatPublicDate,
} from "../../../../lib/public-blog";
import { siteContent } from "../../../../lib/site-content";
import { SITE_URL } from "../../../../lib/site-url";

type Params = { params: Promise<{ slug: string }> };

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The summary, or else the opening of the post itself, for search and sharing. */
function describe(excerpt: string | null, body: Parameters<typeof blogBodyPlainText>[0]): string {
  if (excerpt) return excerpt;
  const text = blogBodyPlainText(body).replace(/\s+/g, " ").trim();
  return text.length > 160 ? `${text.slice(0, 157).trimEnd()}…` : text;
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!SLUG.test(slug)) return {};
  const post = await fetchPublicBlogPost(slug);
  if (typeof post === "string") return { title: "Blog", robots: { index: false } };
  const description = describe(post.excerpt, post.body);
  const authors = post.bylineSnapshot?.authors.map((a) => ({ name: a.name })) ?? [];
  const image = post.coverMediaId ? blogMediaUrl(post.coverMediaId) : undefined;
  return {
    title: post.title,
    description,
    authors,
    alternates: { canonical: `/blog/${post.slug}`, types: { "application/rss+xml": "/blog/rss.xml" } },
    openGraph: {
      type: "article",
      title: post.title,
      description,
      url: `/blog/${post.slug}`,
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt,
      authors: authors.map((a) => a.name),
      ...(image ? { images: [{ url: image }] } : {}),
    },
    twitter: { card: image ? "summary_large_image" : "summary", title: post.title, description, ...(image ? { images: [image] } : {}) },
  };
}

/** PRD FR10.9–FR10.11: one live post. Byline from the frozen snapshot only. */
export default async function BlogPostPage({ params }: Params) {
  const { slug } = await params;
  if (!SLUG.test(slug)) notFound();
  const post = await fetchPublicBlogPost(slug);
  if (post === "missing") notFound();
  if (post === "unavailable") {
    return (
      <section className="mx-auto max-w-3xl px-5 py-16">
        <EmptyState icon={Newspaper} title="This post couldn't be loaded" description="Please try again in a few minutes." />
      </section>
    );
  }

  // The shared allowlist renderer (packages/types/src/blog-content.ts): it
  // escapes every value and emits only allowlisted tags, so this is safe to
  // inject. Images go through /blog-media, which serves only live posts' images.
  const html = renderBlogBodyHtml(post.body, { imageSrc: blogMediaPath });
  const byline = bylineText(post);
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: describe(post.excerpt, post.body),
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    mainEntityOfPage: `${SITE_URL}/blog/${post.slug}`,
    author: (post.bylineSnapshot?.authors ?? []).map((a) => ({ "@type": "Person", name: a.name })),
    publisher: { "@type": "EducationalOrganization", name: siteContent.schoolName, url: SITE_URL },
    ...(post.coverMediaId ? { image: [blogMediaUrl(post.coverMediaId)] } : {}),
  };

  return (
    <article className="mx-auto max-w-3xl px-5 py-12 sm:py-16">
      {/* JSON.stringify can't break out of the script tag only if "<" is escaped. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <Link href="/blog" className="inline-flex items-center gap-1 text-[12.5px] text-muted hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" />
        All posts
      </Link>
      <header className="mt-6">
        <h1 className="font-display text-3xl font-semibold leading-tight sm:text-4xl">{post.title}</h1>
        {post.excerpt && <p className="mt-3 text-[16px] leading-relaxed text-muted">{post.excerpt}</p>}
        <p className="mt-4 text-[12.5px] text-muted">
          {byline && <>By {byline} · </>}
          <time dateTime={post.publishedAt}>{formatPublicDate(post.publishedAt)}</time>
        </p>
      </header>
      {post.coverMediaId && (
        <img src={blogMediaPath(post.coverMediaId)} alt="" className="mt-8 w-full rounded-card border border-border object-cover" />
      )}
      <div className="blog-prose mt-8" dangerouslySetInnerHTML={{ __html: html }} />
      <footer className="mt-12 border-t border-border pt-6">
        <Link href="/blog" className="text-[13px] font-medium hover:underline">
          More news from {siteContent.schoolName}
        </Link>
      </footer>
    </article>
  );
}
