import { NextResponse } from "next/server";
import { BLOG_MEDIA_CACHE_TAG, blogMediaCacheTag } from "../../../lib/blog-cache";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const HOUR_SECONDS = 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Images on the public blog (PRD FR10.14). The API only returns bytes for an
 * image that's part of a live post right now, so drafts' images are never
 * reachable here, and the public site never sees a storage URL. Cached for an
 * hour; step 6's revalidation clears the tags when a post is archived or edited.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ mediaId: string }> }) {
  const { mediaId } = await params;
  if (!UUID.test(mediaId)) return new NextResponse(null, { status: 404 });

  const res = await fetch(`${API_BASE_URL}/api/v1/public/blog/media/${mediaId}`, {
    next: { revalidate: HOUR_SECONDS, tags: [BLOG_MEDIA_CACHE_TAG, blogMediaCacheTag(mediaId)] },
  }).catch(() => null);
  if (!res?.ok) {
    return new NextResponse(null, { status: res?.status === 404 ? 404 : 503, headers: { "Cache-Control": "no-store" } });
  }
  return new NextResponse(await res.arrayBuffer(), {
    headers: {
      "Content-Type": res.headers.get("Content-Type") ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": `public, max-age=${HOUR_SECONDS}, s-maxage=${HOUR_SECONDS}`,
    },
  });
}
