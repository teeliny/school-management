/**
 * "Prepare new term" (GET /terms/:id/preparation and its POST actions):
 * a readiness checklist for one term, measured against the term before it,
 * plus one-click copies of the things that are normally the same term to
 * term. Shared by apps/api (which builds the checklist) and apps/web (which
 * renders it).
 */

export type TermPreparationItemStatus = "done" | "todo" | "warning" | "info";

/** The POST action a checklist item can run, under /terms/:id/preparation/. */
export type TermPreparationAction = "assessment-structure" | "timetable" | "electives";

export interface TermPreparationItem {
  key: string;
  label: string;
  status: TermPreparationItemStatus;
  /** One sentence on where this item stands. */
  detail: string;
  /** Specific problems to fix, e.g. a component whose dates fall outside the term. */
  issues: string[];
  /** Set when the item can be completed (or advanced) by its action button. */
  action: TermPreparationAction | null;
  actionLabel: string | null;
  /** In-app page where the item is managed by hand. */
  href: string | null;
}

export interface TermPreparationTermSummary {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  academicSessionId: string;
}

export interface TermPreparationChecklist {
  term: TermPreparationTermSummary;
  /** The chronologically preceding term (any session), or null for the first term ever. */
  previousTerm: (TermPreparationTermSummary & { sameSession: boolean }) | null;
  items: TermPreparationItem[];
}

export interface TermPreparationSkippedRow {
  /** Who or what the row is about, e.g. "JSS 1A · Mathematics · Mon 08:00" or "Ada Obi (2025/01/0001) · Physics". */
  label: string;
  reason: string;
}

export interface TermPreparationResult {
  action: TermPreparationAction;
  /** Rows written. */
  created: number;
  /** Rows the term already had, left as they were. */
  alreadyPresent: number;
  skipped: TermPreparationSkippedRow[];
  summary: string;
}
