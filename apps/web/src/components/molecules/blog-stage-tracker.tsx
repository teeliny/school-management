import { Check } from "lucide-react";
import { cn } from "../../lib/cn";
import { BLOG_STAGE_LABEL, formatBlogDate, type BlogStage } from "../../lib/blog";

const STEPS = [
  { key: "writing", label: "Writing" },
  { key: "editorial", label: "Editorial review" },
  { key: "principal", label: "Principal approval" },
  { key: "admin", label: "Admin approval" },
  { key: "live", label: "Published" },
] as const;

/** Which step each stage sits on; changes-requested goes back to writing. */
const STEP_INDEX: Record<BlogStage, number> = {
  DRAFT: 0,
  CHANGES_REQUESTED: 0,
  IN_EDITORIAL_REVIEW: 1,
  AWAITING_PRINCIPAL: 2,
  AWAITING_ADMIN: 3,
  SCHEDULED: 4,
  PUBLISHED: 4,
  ARCHIVED: 4,
  REJECTED: -1,
};

/**
 * Where a post is in the approval chain (FR10.15), shown to everyone
 * involved. A rejected post has no current step, so the whole row greys out
 * under a notice; a scheduled post shows its go-live time on the last step.
 */
export function BlogStageTracker({
  stage,
  publishAt,
  direct = false,
}: {
  stage: BlogStage;
  publishAt?: string | null;
  /** A Super-Admin post outside any commission skips the review steps. */
  direct?: boolean;
}) {
  const current = STEP_INDEX[stage];
  const steps = direct ? [STEPS[0], STEPS[4]] : STEPS;
  const currentIdx = direct ? (current >= 4 ? 1 : current < 0 ? -1 : 0) : current;
  const done = stage === "PUBLISHED" || stage === "ARCHIVED";

  return (
    <div>
      {stage === "REJECTED" && (
        <p className="mb-2 text-[12.5px] font-medium text-danger">This post was rejected and won&apos;t be published.</p>
      )}
      <ol className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 sm:gap-x-0", stage === "REJECTED" && "opacity-50")}>
        {steps.map((step, i) => {
          const complete = i < currentIdx || (done && i === currentIdx);
          const active = i === currentIdx && !done;
          const sub =
            active && stage === "CHANGES_REQUESTED"
              ? BLOG_STAGE_LABEL.CHANGES_REQUESTED
              : step.key === "live" && stage === "SCHEDULED" && publishAt
                ? `Scheduled · ${formatBlogDate(publishAt)}`
                : step.key === "live" && stage === "ARCHIVED"
                  ? "Archived"
                  : null;
          return (
            <li key={step.key} className="flex items-center">
              <div className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
                <span
                  className={cn(
                    "flex h-6 w-6 flex-none items-center justify-center rounded-full border font-mono text-[11px]",
                    complete && "border-success bg-success-bg text-success",
                    active && (stage === "CHANGES_REQUESTED" ? "border-warning bg-warning-bg text-warning" : "border-info bg-info-bg text-info"),
                    !complete && !active && "border-border text-muted",
                  )}
                >
                  {complete ? <Check className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <span className="leading-tight">
                  <span className={cn("block text-[12.5px]", active ? "font-semibold" : "text-muted")}>{step.label}</span>
                  {sub && <span className="block text-[11px] text-muted">{sub}</span>}
                </span>
              </div>
              {i < steps.length - 1 && <span className="mx-3 hidden h-px w-10 flex-none bg-border sm:block" aria-hidden />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
