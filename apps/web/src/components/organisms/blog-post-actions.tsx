"use client";

import { useState } from "react";
import { apiFetch } from "../../lib/api";
import { fromDatetimeLocalInputValue } from "../../lib/datetime";
import { invalidateBlogViewer, type BlogAction, type BlogPostDetail } from "../../lib/blog";
import { Button } from "../atoms/button";
import { Checkbox } from "../atoms/checkbox";
import { Input } from "../atoms/input";
import { Label } from "../atoms/label";
import { Textarea } from "../atoms/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../molecules/dialog";

const ACTION_PATH: Record<BlogAction, string> = {
  submit: "submit",
  signOff: "sign-off",
  approvePrincipal: "approve",
  publish: "publish",
  publishDirectly: "publish-directly",
  requestChanges: "request-changes",
  reject: "reject",
  archive: "archive",
};

const ACTION_LABEL: Record<BlogAction, string> = {
  submit: "Submit for review",
  signOff: "Sign off",
  approvePrincipal: "Approve",
  publish: "Approve and publish",
  publishDirectly: "Publish directly",
  requestChanges: "Request changes",
  reject: "Reject",
  archive: "Archive",
};

const ACTION_HELP: Partial<Record<BlogAction, string>> = {
  submit: "Sends the post to the editors. You can't edit it again unless they send it back.",
  signOff: "Passes the post to the Principal, Headteacher or Vice Principal. Its content locks from here.",
  approvePrincipal: "Passes the post to the Admins for final approval.",
  publish: "Final approval. Publish now or pick a time.",
  publishDirectly: "Skips every remaining approval stage. Recorded as a Super-Admin bypass.",
  requestChanges: "Sends the post back to its writers with your note.",
  reject: "Stops the post for good. Its writers see your note.",
  archive: "Takes the post off the public site.",
};

/** The order buttons appear in: forward actions first, then the send-backs. */
const ORDER: BlogAction[] = ["submit", "signOff", "approvePrincipal", "publish", "requestChanges", "reject", "publishDirectly", "archive"];

/**
 * The stage buttons this viewer may press right now (the API's
 * `viewer.allowedActions`, FR10.15). Each confirms in a dialog that collects
 * whatever the step needs: a note, photo consent, or a publish time.
 */
export function BlogPostActions({
  post,
  beforeAction,
  onDone,
}: {
  post: BlogPostDetail;
  /** Saves unsaved edits first; resolves false to stop. */
  beforeAction: () => Promise<boolean>;
  onDone: (post: BlogPostDetail) => void;
}) {
  const [open, setOpen] = useState<BlogAction | null>(null);
  const actions = ORDER.filter((a) => post.viewer.allowedActions.includes(a));
  if (actions.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((a) => (
        <Button
          key={a}
          type="button"
          variant={a === "requestChanges" || a === "reject" || a === "archive" || a === "publishDirectly" ? "outline" : "primary"}
          onClick={() => setOpen(a)}
        >
          {ACTION_LABEL[a]}
        </Button>
      ))}
      {open && (
        <ActionDialog
          action={open}
          post={post}
          onClose={() => setOpen(null)}
          beforeAction={beforeAction}
          onDone={(p) => {
            setOpen(null);
            invalidateBlogViewer();
            onDone(p);
          }}
        />
      )}
    </div>
  );
}

function ActionDialog({
  action,
  post,
  onClose,
  beforeAction,
  onDone,
}: {
  action: BlogAction;
  post: BlogPostDetail;
  onClose: () => void;
  beforeAction: () => Promise<boolean>;
  onDone: (post: BlogPostDetail) => void;
}) {
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [publishAt, setPublishAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsNote = action === "requestChanges" || action === "reject";
  const needsConsent = action === "signOff" && post.hasImages;
  const canSchedule = action === "publish" || action === "publishDirectly";

  async function confirm() {
    setError(null);
    if (needsNote && !note.trim()) return setError("Add a note so the writers know why.");
    if (needsConsent && !consent) return setError("Confirm photo consent before signing off.");
    let at: string | null = null;
    if (canSchedule && when === "later") {
      at = fromDatetimeLocalInputValue(publishAt);
      if (!at || new Date(at) <= new Date()) return setError("Pick a time in the future.");
    }
    setBusy(true);
    try {
      if (!(await beforeAction())) return;
      const body: Record<string, unknown> = {};
      if (needsNote) body.note = note.trim();
      if (action === "signOff") body.photoConsentConfirmed = consent;
      if (at) body.publishAt = at;
      const updated = await apiFetch<BlogPostDetail>(`/blog/posts/${post.id}/${ACTION_PATH[action]}`, { method: "POST", body });
      onDone(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogTitle className="font-display text-base font-semibold">{ACTION_LABEL[action]}</DialogTitle>
        <DialogDescription className="mt-1 text-[12.5px] text-muted">{ACTION_HELP[action]}</DialogDescription>

        <div className="mt-4 space-y-3">
          {needsNote && (
            <div>
              <Label htmlFor="blog-action-note">Note for the writers</Label>
              <Textarea id="blog-action-note" rows={4} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          )}
          {needsConsent && (
            <label className="flex items-start gap-2 text-[12.5px]">
              <Checkbox checked={consent} onCheckedChange={(v) => setConsent(v === true)} className="mt-0.5" />
              <span>
                I confirm consent has been obtained for every identifiable person in these images.
              </span>
            </label>
          )}
          {canSchedule && (
            <div className="space-y-2 text-[12.5px]">
              <label className="flex items-center gap-2">
                <input type="radio" name="blog-when" checked={when === "now"} onChange={() => setWhen("now")} />
                Publish now
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="blog-when" checked={when === "later"} onChange={() => setWhen("later")} />
                Schedule for later
              </label>
              {when === "later" && (
                <Input type="datetime-local" value={publishAt} onChange={(e) => setPublishAt(e.target.value)} aria-label="Publish at" />
              )}
            </div>
          )}
          {error && <p className="text-[12.5px] text-danger">{error}</p>}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={confirm} disabled={busy}>
            {busy ? "Working…" : ACTION_LABEL[action]}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
