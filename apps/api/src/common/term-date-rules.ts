import { BadRequestException } from "@nestjs/common";
import { SCHOOL_TIME_ZONE, schoolDateKey, toDateKey } from "@school/types";

/**
 * Plausibility rules for dates that belong to a term: assessment component
 * windows, report windows and term-scoped school events. Each function
 * returns human-readable problems (empty = fine), so the same rules back
 * both the write-time guards (assertNoDateProblems) and the "Prepare new
 * term" checklist's warnings for rows that predate the guards.
 *
 * Why they exist: on 2026-09-04 a 1st-term assessment structure was copied
 * into 2nd term with its 1st-term dates, and the sweep, seeing those dates
 * already past, opened, closed and published the 2nd-term components months
 * before 2nd term began. Deliberately lenient beyond catching that: a
 * component may close or publish after the term ends (marking in the
 * vacation), but nothing may start before the term does, and nothing may
 * open after it ends.
 *
 * Timestamps are compared as school (Lagos) calendar days — midnight on a
 * term's first day in Lagos is 23:00 UTC the day before — and Term's own
 * @db.Date columns as their UTC date.
 */

export interface TermBounds {
  name: string;
  startDate: Date;
  endDate: Date;
}

function formatDay(key: string) {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatMoment(date: Date) {
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: SCHOOL_TIME_ZONE,
  });
}

function boundsProblems(term: TermBounds, label: string, at: Date, opts: { notAfterEnd: boolean }): string[] {
  const key = schoolDateKey(at);
  const start = toDateKey(term.startDate);
  const end = toDateKey(term.endDate);
  if (key < start) {
    return [`${label} ${formatMoment(at)}, before ${term.name} starts (${formatDay(start)})`];
  }
  if (opts.notAfterEnd && key > end) {
    return [`${label} ${formatMoment(at)}, after ${term.name} ends (${formatDay(end)})`];
  }
  return [];
}

export interface WindowDates {
  inputOpensAt?: Date | null;
  inputClosesAt?: Date | null;
  publishAt?: Date | null;
}

/** AssessmentComponent: opens inside the term; closes after it opens; publishes after it closes. */
export function componentDateProblems(term: TermBounds, dates: WindowDates): string[] {
  const { inputOpensAt: opens, inputClosesAt: closes, publishAt: publish } = dates;
  const problems: string[] = [];
  if (opens) problems.push(...boundsProblems(term, "opens", opens, { notAfterEnd: true }));
  if (closes) problems.push(...boundsProblems(term, "closes", closes, { notAfterEnd: false }));
  if (publish) problems.push(...boundsProblems(term, "publishes", publish, { notAfterEnd: false }));
  if (opens && closes && closes.getTime() <= opens.getTime()) problems.push("closes before it opens");
  if (closes && publish && publish.getTime() < closes.getTime()) problems.push("publishes before it closes");
  return problems;
}

/** ReportWindow: opens inside the term and closes after it opens. */
export function reportWindowDateProblems(term: TermBounds, dates: WindowDates): string[] {
  const { inputOpensAt: opens, inputClosesAt: closes } = dates;
  const problems: string[] = [];
  if (opens) problems.push(...boundsProblems(term, "opens", opens, { notAfterEnd: true }));
  if (closes) problems.push(...boundsProblems(term, "closes", closes, { notAfterEnd: false }));
  if (opens && closes && closes.getTime() <= opens.getTime()) problems.push("closes before it opens");
  return problems;
}

/** SchoolEvent (@db.Date columns): ends on/after it starts; inside its term when it has one. */
export function eventDateProblems(term: TermBounds | null, dates: { date: Date; endDate?: Date | null }): string[] {
  const problems: string[] = [];
  const start = toDateKey(dates.date);
  const end = dates.endDate ? toDateKey(dates.endDate) : null;
  if (end && end < start) problems.push(`ends (${formatDay(end)}) before it starts (${formatDay(start)})`);
  if (term) {
    const termStart = toDateKey(term.startDate);
    const termEnd = toDateKey(term.endDate);
    if (start < termStart || start > termEnd) {
      problems.push(`is on ${formatDay(start)}, outside ${term.name} (${formatDay(termStart)} – ${formatDay(termEnd)})`);
    }
  }
  return problems;
}

/** Turns a rule's problems into the 400 a write path returns. */
export function assertNoDateProblems(subject: string, problems: string[]) {
  if (problems.length > 0) {
    throw new BadRequestException(`${subject} ${problems.join("; ")}`);
  }
}

/**
 * Whether an update actually moves any of these fields away from the
 * stored row. Update paths only re-check dates when this is true, so a
 * rename or a marks change on a row saved before the rules existed isn't
 * refused over dates nobody touched. Edit forms resend every field, so
 * this compares values rather than checking which keys are present.
 */
export function changesAny<K extends string>(
  existing: Record<K, Date | string | null>,
  dto: Partial<Record<K, Date | string | null | undefined>>,
  keys: readonly K[],
): boolean {
  const value = (v: Date | string | null | undefined) => (v instanceof Date ? v.getTime() : v ?? null);
  return keys.some((k) => dto[k] !== undefined && value(dto[k]) !== value(existing[k]));
}
