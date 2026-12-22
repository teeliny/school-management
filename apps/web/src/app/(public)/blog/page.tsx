import type { Metadata } from "next";
import Link from "next/link";
import { Newspaper, Rss } from "lucide-react";
import { PageHero } from "../../../components/molecules/page-hero";
import { EmptyState } from "../../../components/molecules/empty-state";
import { PublicBlogPostCard } from "../../../components/molecules/public-blog-post-card";
import { Button } from "../../../components/atoms/button";
import { fetchPublicBlogPage } from "../../../lib/public-blog";
import { siteContent } from "../../../lib/site-content";

const DESCRIPTION = `News and stories from ${siteContent.schoolName}, written by our staff and students.`;

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ page?: string }> }): Promise<Metadata> {
  const page = pageNumber((await searchParams).page);
  return {
    title: page > 1 ? `Blog: page ${page}` : "Blog",
    description: DESCRIPTION,
    alternates: {
      canonical: page > 1 ? `/blog?page=${page}` : "/blog",
      types: { "application/rss+xml": "/blog/rss.xml" },
    },
    openGraph: { title: `Blog | ${siteContent.schoolName}`, description: DESCRIPTION, type: "website", url: "/blog" },
  };
}

function pageNumber(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? "1", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000) : 1;
}

/** PRD FR10.9: the public list of live posts, newest first. */
export default async function BlogPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const page = pageNumber((await searchParams).page);
  const data = await fetchPublicBlogPage(page);

  return (
    <>
      <PageHero eyebrow="Blog" title="News from our school" subtitle={DESCRIPTION}>
        <Link href="/blog/rss.xml" className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] text-muted hover:text-foreground">
          <Rss className="h-3.5 w-3.5" />
          Subscribe by RSS
        </Link>
      </PageHero>

      <section className="mx-auto max-w-6xl px-5 py-12">
        {data === null ? (
          <EmptyState icon={Newspaper} title="The blog couldn't be loaded" description="Please try again in a few minutes." />
        ) : data.posts.length === 0 ? (
          <EmptyState
            icon={Newspaper}
            title={page > 1 ? "There are no more posts" : "No posts yet"}
            description={page > 1 ? undefined : "Check back soon for news from the school."}
            action={
              page > 1 ? (
                <Button asChild size="sm" variant="outline">
                  <Link href="/blog">Back to the latest posts</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {data.posts.map((post, i) => (
                <div key={post.slug} className={page === 1 && i === 0 ? "sm:col-span-2 lg:col-span-3" : undefined}>
                  <PublicBlogPostCard post={post} featured={page === 1 && i === 0} />
                </div>
              ))}
            </div>
            {data.totalPages > 1 && (
              <nav className="mt-10 flex items-center justify-between gap-3" aria-label="Blog pages">
                {page > 1 ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={page === 2 ? "/blog" : `/blog?page=${page - 1}`} rel="prev">
                      Newer posts
                    </Link>
                  </Button>
                ) : (
                  <span />
                )}
                <span className="font-mono text-[11.5px] text-muted">
                  Page {page} of {data.totalPages}
                </span>
                {page < data.totalPages ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/blog?page=${page + 1}`} rel="next">
                      Older posts
                    </Link>
                  </Button>
                ) : (
                  <span />
                )}
              </nav>
            )}
          </>
        )}
      </section>
    </>
  );
}
