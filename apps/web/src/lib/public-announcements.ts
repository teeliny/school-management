import "server-only";
import { ANNOUNCEMENTS_CACHE_TAG, type PublicAnnouncement } from "@school/types";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
// The API revalidates the tag on every change; this is only the backstop.
const BACKSTOP_SECONDS = 5 * 60;
// The banner is never worth holding up a page for: a cold API (Render
// sleeps) just means no banner on that one render.
const TIMEOUT_MS = 2_500;

/**
 * Every enabled announcement that hasn't ended yet, including future ones.
 * The caller filters to today's with `currentAnnouncements` on each render,
 * so a cached copy still starts and stops each one on the right day.
 */
export async function fetchPublicAnnouncements(): Promise<PublicAnnouncement[]> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/public/announcements`, {
      next: { revalidate: BACKSTOP_SECONDS, tags: [ANNOUNCEMENTS_CACHE_TAG] },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data: unknown = await res.json();
    return Array.isArray(data) ? (data as PublicAnnouncement[]) : [];
  } catch {
    return [];
  }
}
