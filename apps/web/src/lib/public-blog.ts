import "server-only";
import { BLOG_CACHE_TAG, type BlogBody } from "@school/types";
import { SITE_URL } from "./site-url";

// The public blog's reads (PRD FR10.9). Every fetch carries BLOG_CACHE_TAG,
// so the API's revalidation call (POST /api/revalidate, step 6) refreshes
// them the moment a post is published, edited or archived. The hour is only
// a backstop in case that call is ever missed.

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const BACKSTOP_SECONDS = 60 * 60;

export interface PublicBlogAuthor {
  name: string;
  kind: "STAFF" | "STUDENT";
}

export interface PublicBlogPostSummary {
  slug: string;
  title: string;
  excerpt: string | null;
  coverMediaId: string | null;
  bylineSnapshot: { authors: PublicBlogAuthor[] } | null;
  publishedAt: string;
  updatedAt: string;
}

export interface PublicBlogPost extends PublicBlogPostSummary {
  body: BlogBody;
}

export interface PublicBlogPage {
  posts: PublicBlogPostSummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

async function get<T>(path: string): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  const res = await fetch(`${API_BASE_URL}/api/v1/public/blog${path}`, {
    next: { revalidate: BACKSTOP_SECONDS, tags: [BLOG_CACHE_TAG] },
  }).catch(() => null);
  if (!res) return { ok: false, status: 503 };
  if (!res.ok) return { ok: false, status: res.status };
  return { ok: true, data: (await res.json()) as T };
}

/** null when the API can't be reached: the page says so rather than erroring. */
export async function fetchPublicBlogPage(page: number): Promise<PublicBlogPage | null> {
  const r = await get<PublicBlogPage>(`/posts?page=${page}`);
  return r.ok ? r.data : null;
}

/** "missing" means no live post has that slug (404); "unavailable" means the API is down. */
export async function fetchPublicBlogPost(slug: string): Promise<PublicBlogPost | "missing" | "unavailable"> {
  const r = await get<PublicBlogPost>(`/posts/${encodeURIComponent(slug)}`);
  if (r.ok) return r.data;
  return r.status === 404 || r.status === 400 ? "missing" : "unavailable";
}

export async function fetchPublicBlogSlugs(): Promise<{ slug: string; updatedAt: string; publishedAt: string }[]> {
  const r = await get<{ slug: string; updatedAt: string; publishedAt: string }[]>("/slugs");
  return r.ok ? r.data : [];
}

/** Images go through the web app's own route, never a storage URL (FR10.14). */
export const blogMediaPath = (mediaId: string) => `/blog-media/${mediaId}`;
export const blogMediaUrl = (mediaId: string) => `${SITE_URL}${blogMediaPath(mediaId)}`;

export function bylineText(post: Pick<PublicBlogPostSummary, "bylineSnapshot">): string | null {
  const names = post.bylineSnapshot?.authors.map((a) => a.name) ?? [];
  if (names.length === 0) return null;
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function formatPublicDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lagos" });
}
