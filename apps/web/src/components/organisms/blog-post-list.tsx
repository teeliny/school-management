import Link from "next/link";
import { FileText } from "lucide-react";
import { Badge } from "../atoms/badge";
import { EmptyState } from "../molecules/empty-state";
import {
  BLOG_STAGE_LABEL,
  BLOG_STAGE_VARIANT,
  formatBlogDate,
  personName,
  type BlogPostListItem,
} from "../../lib/blog";

/** Posts as the API lists them for this viewer, newest stage change first. */
export function BlogPostList({
  posts,
  emptyTitle,
  emptyDescription,
}: {
  posts: BlogPostListItem[];
  emptyTitle: string;
  emptyDescription?: string;
}) {
  if (posts.length === 0) return <EmptyState icon={FileText} title={emptyTitle} description={emptyDescription} />;
  return (
    <ul className="divide-y divide-border">
      {posts.map((p) => (
        <li key={p.id}>
          <Link href={`/editorial/posts/${p.id}`} className="flex flex-wrap items-center justify-between gap-3 py-3 hover:opacity-80">
            <div className="min-w-0">
              <p className="truncate text-[13.5px] font-medium">{p.title}</p>
              <p className="mt-0.5 truncate text-[11.5px] text-muted">
                {p.commission
                  ? `${p.commission.topic} · ${p.commission.writers.map((w) => personName(w.user)).join(", ")}`
                  : "Written by the Super-Admin"}
              </p>
            </div>
            <div className="flex flex-none items-center gap-2">
              {p.viewer.waitingOnYou && <Badge variant="warning">Waiting for you</Badge>}
              <Badge variant={BLOG_STAGE_VARIANT[p.stage]}>{BLOG_STAGE_LABEL[p.stage]}</Badge>
              <span className="hidden font-mono text-[11px] text-muted sm:inline">
                {p.stage === "SCHEDULED" && p.publishAt ? `Goes live ${formatBlogDate(p.publishAt)}` : formatBlogDate(p.stageChangedAt)}
              </span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
