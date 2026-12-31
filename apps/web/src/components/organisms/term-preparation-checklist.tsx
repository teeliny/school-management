"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck } from "lucide-react";
import type {
  TermPreparationAction,
  TermPreparationChecklist as Checklist,
  TermPreparationItem,
  TermPreparationItemStatus,
  TermPreparationResult,
} from "@school/types";
import { apiFetch, ApiError } from "../../lib/api";
import { Badge, type BadgeVariant } from "../atoms/badge";
import { Button } from "../atoms/button";
import { Card, CardHeader } from "../molecules/card";
import { EmptyState } from "../molecules/empty-state";
import { SkeletonList } from "../molecules/skeleton-list";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../molecules/alert-dialog";

const STATUS_BADGE: Record<TermPreparationItemStatus, { variant: BadgeVariant; label: string }> = {
  done: { variant: "success", label: "Done" },
  todo: { variant: "warning", label: "To do" },
  warning: { variant: "danger", label: "Check" },
  info: { variant: "muted", label: "Info" },
};

const ISSUES_SHOWN = 5;

function formatDay(key: string) {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function actionDescription(action: TermPreparationAction, previousName: string) {
  switch (action) {
    case "assessment-structure":
      return `Copies ${previousName}'s assessment components for every class group that has none yet. They start as DRAFT with no dates, so nothing opens until you set each one's dates on the Assessments page.`;
    case "timetable":
      return `Copies every approved slot from ${previousName} that is still valid: same class, subject, teacher, day, time and venue. Slots whose teacher left or was reassigned, or whose subject is now switched off, are left out and listed afterwards.`;
    case "electives":
      return `Enrolls each student in the electives and departmental subjects they took in ${previousName}, through the normal enrollment rules. Nothing already in this term is changed (a subject dropped this term stays dropped), and anything the rules refuse is listed afterwards. This can take a minute.`;
  }
}

/**
 * "Prepare new term": the readiness checklist for one term against the term
 * before it (GET /terms/:id/preparation), with one-click copies for the
 * items the API marks with an action. Every action only fills what the term
 * lacks, so running one twice is harmless.
 */
export function TermPreparationChecklist({ termId }: { termId: string }) {
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useQuery({
    queryKey: ["term-preparation", termId],
    queryFn: () => apiFetch<Checklist>(`/terms/${termId}/preparation`, { auth: true }),
  });
  const [confirming, setConfirming] = useState<TermPreparationItem | null>(null);
  const [running, setRunning] = useState<TermPreparationAction | null>(null);
  const [results, setResults] = useState<Partial<Record<TermPreparationAction, TermPreparationResult>>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  async function run(action: TermPreparationAction) {
    setConfirming(null);
    setActionError(null);
    setRunning(action);
    try {
      const result = await apiFetch<TermPreparationResult>(`/terms/${termId}/preparation/${action}`, { method: "POST", auth: true });
      setResults((prev) => ({ ...prev, [action]: result }));
      await queryClient.invalidateQueries({ queryKey: ["term-preparation", termId] });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setRunning(null);
    }
  }

  if (isLoading) return <SkeletonList rows={6} />;
  if (error || !data) {
    return <p className="text-sm text-danger">{error instanceof ApiError ? error.message : "Couldn't load the checklist."}</p>;
  }

  const { term, previousTerm, items } = data;
  const done = items.filter((i) => i.status === "done").length;
  const actionable = items.filter((i) => i.status !== "info").length;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title={term.name}
          sub={
            <>
              {formatDay(term.startDate)} – {formatDay(term.endDate)}
              {previousTerm ? ` · compared with ${previousTerm.name}` : " · first term on record"}
            </>
          }
          action={term.isCurrent ? <Badge variant="success">Current term</Badge> : <Badge>Not current yet</Badge>}
        />
        <p className="text-sm text-muted">
          <span className="font-mono text-foreground">
            {done}/{actionable}
          </span>{" "}
          items done. The copy buttons only fill in what this term is missing, so it is safe to run one again.
        </p>
        {actionError && <p className="mt-2 text-sm text-danger">{actionError}</p>}
      </Card>

      {items.length === 0 && <EmptyState icon={ClipboardCheck} title="Nothing to check for this term" />}

      {items.map((it) => (
        <ChecklistRow
          key={it.key}
          item={it}
          running={running}
          result={it.action ? results[it.action] : undefined}
          onAction={() => setConfirming(it)}
        />
      ))}

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogTitle className="text-lg font-semibold">{confirming?.actionLabel}?</AlertDialogTitle>
          <AlertDialogDescription className="mt-2 text-sm text-muted">
            {confirming?.action && actionDescription(confirming.action, previousTerm?.name ?? "the previous term")}
          </AlertDialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button variant="outline">Cancel</Button>
            </AlertDialogCancel>
            <Button onClick={() => confirming?.action && run(confirming.action)}>{confirming?.actionLabel}</Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ChecklistRow({
  item,
  running,
  result,
  onAction,
}: {
  item: TermPreparationItem;
  running: TermPreparationAction | null;
  result: TermPreparationResult | undefined;
  onAction: () => void;
}) {
  const [showAllIssues, setShowAllIssues] = useState(false);
  const [showAllSkipped, setShowAllSkipped] = useState(false);
  const badge = STATUS_BADGE[item.status];
  const issues = showAllIssues ? item.issues : item.issues.slice(0, ISSUES_SHOWN);
  const skipped = result ? (showAllSkipped ? result.skipped : result.skipped.slice(0, ISSUES_SHOWN)) : [];

  return (
    <Card className="py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={badge.variant}>{badge.label}</Badge>
            <h3 className="font-display text-[15px] font-semibold">{item.label}</h3>
          </div>
          <p className="mt-1.5 text-[13px]">{item.detail}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {item.action && item.actionLabel && (
            <Button size="sm" disabled={running !== null} onClick={onAction}>
              {running === item.action ? "Working…" : item.actionLabel}
            </Button>
          )}
          {item.href && (
            <Button asChild size="sm" variant="outline">
              <Link href={item.href}>Open</Link>
            </Button>
          )}
        </div>
      </div>

      {item.issues.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-border pt-3 text-[12.5px] text-muted">
          {issues.map((issue) => (
            <li key={issue}>• {issue}</li>
          ))}
          {item.issues.length > ISSUES_SHOWN && (
            <li>
              <button type="button" className="text-foreground underline" onClick={() => setShowAllIssues((v) => !v)}>
                {showAllIssues ? "Show fewer" : `Show all ${item.issues.length}`}
              </button>
            </li>
          )}
        </ul>
      )}

      {result && (
        <div className="mt-3 rounded-lg bg-card-inset px-3 py-2.5 text-[12.5px]">
          <p className="font-medium">{result.summary}</p>
          {skipped.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-muted">
              {skipped.map((row, i) => (
                <li key={`${row.label}-${i}`}>
                  • {row.label}: {row.reason}
                </li>
              ))}
              {result.skipped.length > ISSUES_SHOWN && (
                <li>
                  <button type="button" className="text-foreground underline" onClick={() => setShowAllSkipped((v) => !v)}>
                    {showAllSkipped ? "Show fewer" : `Show all ${result.skipped.length}`}
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
