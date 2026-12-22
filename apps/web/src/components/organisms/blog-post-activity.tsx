"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Circle } from "lucide-react";
import { apiFetch } from "../../lib/api";
import { cn } from "../../lib/cn";
import {
  blogEventLabel,
  formatBlogDate,
  personName,
  type BlogPostEvent,
  type BlogReviewComment,
} from "../../lib/blog";
import { Button } from "../atoms/button";
import { Textarea } from "../atoms/textarea";
import { Card, CardHeader } from "../molecules/card";

/** Every stage change, oldest first, with who did it and their note (FR10.15). */
export function BlogPostTimeline({ events }: { events: BlogPostEvent[] }) {
  return (
    <Card>
      <CardHeader title="Timeline" />
      {events.length === 0 ? (
        <p className="text-[12.5px] text-muted">Nothing has happened to this post yet.</p>
      ) : (
        <ol className="space-y-3">
          {events.map((e) => (
            <li key={e.id} className="border-l-2 border-border pl-3">
              <p className="text-[12.5px] font-medium">{blogEventLabel(e)}</p>
              <p className="font-mono text-[11px] text-muted">
                {personName(e.actor)} · {formatBlogDate(e.createdAt)}
                {e.revisionNumber !== null && ` · revision ${e.revisionNumber}`}
              </p>
              {e.note && <p className="mt-1 whitespace-pre-wrap text-[12.5px]">{e.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/**
 * Review comments for everyone involved in the post. The author, an editor
 * or an Admin can mark one resolved (the API decides; a refusal shows inline).
 */
export function BlogPostComments({ postId }: { postId: string }) {
  const [comments, setComments] = useState<BlogReviewComment[] | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<BlogReviewComment[]>(`/blog/posts/${postId}/comments`)
      .then(setComments)
      .catch((e: Error) => setError(e.message));
  }, [postId]);

  async function add() {
    if (!draft.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const c = await apiFetch<BlogReviewComment>(`/blog/posts/${postId}/comments`, { method: "POST", body: { body: draft.trim() } });
      setComments((list) => [...(list ?? []), c]);
      setDraft("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleResolved(id: string) {
    setError(null);
    try {
      const c = await apiFetch<BlogReviewComment>(`/blog/posts/${postId}/comments/${id}/resolve`, { method: "POST" });
      setComments((list) => (list ?? []).map((x) => (x.id === id ? c : x)));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Card>
      <CardHeader title="Review comments" sub="Seen by everyone working on this post, never by the public" />
      {comments === null && !error && <p className="text-[12.5px] text-muted">Loading…</p>}
      {comments?.length === 0 && <p className="text-[12.5px] text-muted">No comments yet.</p>}
      <ul className="space-y-3">
        {comments?.map((c) => (
          <li key={c.id} className={cn("rounded-lg border border-border px-3 py-2", c.resolvedAt && "opacity-60")}>
            <div className="flex items-start justify-between gap-2">
              <p className="font-mono text-[11px] text-muted">
                {personName(c.authorUser)} · {formatBlogDate(c.createdAt)}
              </p>
              <button
                type="button"
                onClick={() => toggleResolved(c.id)}
                className="flex items-center gap-1 text-[11px] text-muted hover:text-foreground"
                aria-label={c.resolvedAt ? "Mark as not resolved" : "Mark as resolved"}
              >
                {c.resolvedAt ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <Circle className="h-3.5 w-3.5" />}
                {c.resolvedAt ? "Resolved" : "Resolve"}
              </button>
            </div>
            <p className="mt-1 whitespace-pre-wrap text-[13px]">{c.body}</p>
          </li>
        ))}
      </ul>
      <div className="mt-3 space-y-2">
        <Textarea rows={3} maxLength={4000} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Add a comment…" aria-label="New comment" />
        <div className="flex items-center justify-between gap-2">
          {error ? <p className="text-[12px] text-danger">{error}</p> : <span />}
          <Button type="button" size="sm" onClick={add} disabled={busy || !draft.trim()}>
            {busy ? "Posting…" : "Comment"}
          </Button>
        </div>
      </div>
    </Card>
  );
}
