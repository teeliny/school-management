/**
 * The scrolling announcement banner above the public website's header.
 * Shared by apps/api (validation, the public endpoint), apps/web (the banner
 * and the in-app Announcements page) and the revalidation route. Ships in
 * the web bundle, so no regex lookbehind (CLAUDE.md).
 */

/** Tag on the public site's announcements fetch; the API revalidates it on every change. */
export const ANNOUNCEMENTS_CACHE_TAG = "announcements";

export const ANNOUNCEMENT_MESSAGE_MAX = 240;
export const ANNOUNCEMENT_LABEL_MAX = 16;
export const ANNOUNCEMENT_LINK_LABEL_MAX = 30;
export const ANNOUNCEMENT_LINK_URL_MAX = 500;

/** The school's days are Lagos days: an announcement "until 11 Jan" is gone at midnight WAT. */
export const SCHOOL_TIME_ZONE = "Africa/Lagos";

/** What GET /public/announcements returns. Dates are "YYYY-MM-DD" school days. */
export interface PublicAnnouncement {
  id: string;
  message: string;
  label: string;
  eventDate: string | null;
  linkUrl: string | null;
  linkLabel: string | null;
  showFrom: string;
  showUntil: string;
}

export type AnnouncementStatus = "LIVE" | "SCHEDULED" | "ENDED" | "OFF";

/** Today's date ("YYYY-MM-DD") in the school's time zone. */
export function schoolDateKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SCHOOL_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * "YYYY-MM-DD" from a Postgres DATE as JSON ("2027-01-11T00:00:00.000Z"), a
 * Date Prisma returned for one (midnight UTC), or a key already.
 */
export function toDateKey(value: string | Date): string {
  return (typeof value === "string" ? value : value.toISOString()).slice(0, 10);
}

export function announcementStatus(
  a: { isEnabled: boolean; showFrom: string | Date; showUntil: string | Date },
  today: string = schoolDateKey(),
): AnnouncementStatus {
  if (!a.isEnabled) return "OFF";
  if (toDateKey(a.showUntil) < today) return "ENDED";
  if (toDateKey(a.showFrom) > today) return "SCHEDULED";
  return "LIVE";
}

/**
 * The announcements the banner shows today, soonest-ending first. The public
 * endpoint also returns ones that haven't started yet, and the web app
 * re-filters on every render, so a cached list still starts and stops each
 * one on the right day.
 */
export function currentAnnouncements<T extends PublicAnnouncement>(list: T[], today: string = schoolDateKey()): T[] {
  return list
    .filter((a) => a.showFrom <= today && today <= a.showUntil)
    .sort((a, b) => a.showUntil.localeCompare(b.showUntil) || a.showFrom.localeCompare(b.showFrom));
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "2027-01-11" → "11 JAN", the chip's big text. */
export function formatChipDate(key: string): string {
  const [, month, day] = key.split("-").map(Number);
  return `${day} ${MONTHS[(month ?? 0) - 1] ?? ""}`.trim();
}

/** A path on this site ("/admissions") or an https URL. Nothing else, and never protocol-relative. */
export function isSafeAnnouncementHref(href: string): boolean {
  const value = href.trim();
  // Backslashes and control characters: see isSafeBlogHref.
  if (!value || /[\\\u0000-\u001F\u007F]/.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
