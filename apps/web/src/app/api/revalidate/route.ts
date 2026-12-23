import { timingSafeEqual } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { NextResponse } from "next/server";
import {
  ANNOUNCEMENTS_CACHE_TAG,
  BLOG_CACHE_TAG,
  BLOG_MEDIA_CACHE_TAG,
  isAnnouncementsRevalidateRequest,
  parseBlogRevalidateRequest,
} from "@school/types";

function secretMatches(header: string | null, secret: string): boolean {
  const presented = Buffer.from(header ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/**
 * PRD FR10.9: the API and worker call this (via requestBlogRevalidation in
 * @school/types) when a post is published, edited while live, or archived,
 * so the public blog updates within seconds without a redeploy. Guarded by
 * BLOG_REVALIDATE_SECRET, shared with apps/api and apps/worker. The API
 * also calls it with `{ announcements: true }` whenever an announcement
 * changes, so the public site's banner refetches at once.
 */
export async function POST(req: Request) {
  const secret = process.env.BLOG_REVALIDATE_SECRET;
  if (!secret) return NextResponse.json({ error: "Revalidation isn't configured" }, { status: 503 });
  if (!secretMatches(req.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const raw: unknown = await req.json().catch(() => null);
  if (isAnnouncementsRevalidateRequest(raw)) {
    // The banner is fetched in the (dynamic) public layout, so dropping the
    // tagged data is enough: the next request renders the new list.
    revalidateTag(ANNOUNCEMENTS_CACHE_TAG);
    return NextResponse.json({ revalidated: true, announcements: true });
  }

  const body = parseBlogRevalidateRequest(raw);
  if (!body) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  // Tags cover every tagged data fetch (list, posts, sitemap, RSS) and the
  // cached images; paths cover the rendered pages themselves.
  revalidateTag(BLOG_CACHE_TAG);
  revalidateTag(BLOG_MEDIA_CACHE_TAG);
  revalidatePath("/blog");
  revalidatePath("/blog/rss.xml");
  revalidatePath("/sitemap.xml");
  for (const slug of body.slugs) revalidatePath(`/blog/${slug}`);

  return NextResponse.json({ revalidated: true, slugs: body.slugs });
}
