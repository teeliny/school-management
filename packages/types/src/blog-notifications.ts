/**
 * Shared by apps/api (stage notifications) and apps/worker (reminders) so the
 * same deadline reads the same everywhere. PRD FR10.16.
 */

/** Deadlines in the school's own time zone (every deployment is a Nigerian school). */
export function formatBlogDeadline(date: Date): string {
  return date.toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Lagos",
  });
}

/** How BLOG_STAGE_REMINDER names the stage a post is waiting at. */
export const BLOG_STAGE_REMINDER_LABELS = {
  IN_EDITORIAL_REVIEW: "editorial review",
  AWAITING_PRINCIPAL: "Principal, Headteacher or Vice Principal approval",
  AWAITING_ADMIN: "final approval",
} as const;

export const DEFAULT_BLOG_STAGE_REMINDER_DAYS = 3;
