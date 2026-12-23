/**
 * PRD FR10.9: on-demand revalidation of the public blog, so a publish, a live
 * edit or an archive shows on the site within seconds, with no redeploy (the
 * web deploys need a manual promote). apps/api and apps/worker call
 * `requestBlogRevalidation`; apps/web's POST /api/revalidate route receives
 * it. Network-only (global fetch), so it's safe in the web bundle too.
 */

/** Tag on every public blog data fetch in apps/web (list, post, sitemap, RSS). */
export const BLOG_CACHE_TAG = "blog";
/** Tag on every cached /blog-media/[id] image response. */
export const BLOG_MEDIA_CACHE_TAG = "blog-media";
export const blogMediaCacheTag = (mediaId: string) => `blog-media:${mediaId}`;

export const BLOG_REVALIDATE_PATH = "/api/revalidate";
export const BLOG_REVALIDATE_MAX_SLUGS = 50;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface BlogRevalidateRequest {
  /** Posts whose public page changed (published, edited live, or archived). */
  slugs: string[];
}

/** Validates the body the web route receives. */
export function parseBlogRevalidateRequest(input: unknown): BlogRevalidateRequest | null {
  if (!input || typeof input !== "object") return null;
  const slugs = (input as { slugs?: unknown }).slugs;
  if (!Array.isArray(slugs) || slugs.length > BLOG_REVALIDATE_MAX_SLUGS) return null;
  if (!slugs.every((s) => typeof s === "string" && s.length <= 80 && SLUG.test(s))) return null;
  return { slugs: [...new Set(slugs as string[])] };
}

export type BlogRevalidationResult =
  | { ok: true }
  | { ok: false; skipped: "not-configured" }
  | { ok: false; status?: number; error: string };

/** The announcement banner's revalidation request (same route, same secret). */
export interface AnnouncementsRevalidateRequest {
  announcements: true;
}

export function isAnnouncementsRevalidateRequest(input: unknown): input is AnnouncementsRevalidateRequest {
  return !!input && typeof input === "object" && (input as { announcements?: unknown }).announcements === true;
}

interface RevalidationTarget {
  webBaseUrl: string | undefined;
  secret: string | undefined;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

async function postRevalidation(
  opts: RevalidationTarget,
  body: BlogRevalidateRequest | AnnouncementsRevalidateRequest,
): Promise<BlogRevalidationResult> {
  if (!opts.webBaseUrl || !opts.secret) return { ok: false, skipped: "not-configured" };
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${opts.webBaseUrl.replace(/\/+$/, "")}${BLOG_REVALIDATE_PATH}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${opts.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
    });
    return res.ok ? { ok: true } : { ok: false, status: res.status, error: `HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Asks the web app to drop its cached blog pages. Never throws: callers run
 * this after their transaction committed, and a failed revalidation must not
 * undo a publish. The pages then just refresh on their normal ISR interval.
 */
export function requestBlogRevalidation(opts: RevalidationTarget & { slugs: string[] }): Promise<BlogRevalidationResult> {
  const slugs = [...new Set(opts.slugs)].slice(0, BLOG_REVALIDATE_MAX_SLUGS);
  return postRevalidation(opts, { slugs });
}

/**
 * Asks the web app to refetch the announcement banner. Never throws, like
 * the blog's: the banner then catches up on its cache interval.
 */
export function requestAnnouncementsRevalidation(opts: RevalidationTarget): Promise<BlogRevalidationResult> {
  return postRevalidation(opts, { announcements: true });
}
