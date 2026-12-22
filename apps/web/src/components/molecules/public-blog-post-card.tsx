import Link from "next/link";
import { blogMediaPath, bylineText, formatPublicDate, type PublicBlogPostSummary } from "../../lib/public-blog";
import { Card } from "./card";
import { cn } from "../../lib/cn";

/** One post in the public blog list: cover, title, summary, byline and date. */
export function PublicBlogPostCard({ post, featured = false }: { post: PublicBlogPostSummary; featured?: boolean }) {
  const byline = bylineText(post);
  return (
    <Link href={`/blog/${post.slug}`} className="group block h-full">
      <Card className={cn("flex h-full flex-col overflow-hidden p-0 transition-shadow group-hover:shadow-md", featured && "lg:flex-row")}>
        {/* No cover, no image block: an empty box would only push the words down. */}
        {post.coverMediaId ? (
          // A plain <img>: /blog-media already serves and caches the bytes
          // (step 4), so next/image's optimiser would only add a second copy.
          <img
            src={blogMediaPath(post.coverMediaId)}
            alt=""
            loading={featured ? "eager" : "lazy"}
            className={cn("aspect-[3/2] w-full object-cover", featured && "aspect-[16/9] lg:w-3/5 lg:flex-none")}
          />
        ) : null}
        <div className={cn("flex flex-1 flex-col px-5 py-4", featured && "lg:justify-center lg:px-8")}>
          <time dateTime={post.publishedAt} className="font-mono text-[11px] text-muted">
            {formatPublicDate(post.publishedAt)}
          </time>
          <h2 className={featured ? "font-display mt-1.5 text-2xl font-semibold leading-snug" : "font-display mt-1.5 text-[17px] font-semibold leading-snug"}>
            {post.title}
          </h2>
          {post.excerpt && <p className="mt-2 line-clamp-3 text-[13.5px] leading-relaxed text-muted">{post.excerpt}</p>}
          {byline && <p className={cn("mt-auto pt-3 text-[12px] text-muted", featured && "lg:mt-0")}>By {byline}</p>}
        </div>
      </Card>
    </Link>
  );
}
