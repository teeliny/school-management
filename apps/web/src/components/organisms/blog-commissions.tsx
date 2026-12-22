"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ClipboardList, Plus } from "lucide-react";
import { apiFetch } from "../../lib/api";
import { fromDatetimeLocalInputValue, toDatetimeLocalInputValue } from "../../lib/datetime";
import {
  BLOG_STAGE_LABEL,
  BLOG_STAGE_VARIANT,
  formatBlogDate,
  invalidateBlogViewer,
  personName,
  type BlogCommission,
  type BlogEditorAssignment,
} from "../../lib/blog";
import { Badge } from "../atoms/badge";
import { Button } from "../atoms/button";
import { Input } from "../atoms/input";
import { Label } from "../atoms/label";
import { Textarea } from "../atoms/textarea";
import { Card, CardHeader } from "../molecules/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../molecules/dialog";
import { EmptyState } from "../molecules/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../molecules/select";
import { BlogPersonPicker, type PickedPerson } from "../molecules/blog-person-picker";

const MAX_WRITERS = 10;

type Editing =
  | { kind: "create" }
  | { kind: "writers"; c: BlogCommission }
  | { kind: "extend"; c: BlogCommission }
  | { kind: "lead"; c: BlogCommission }
  | { kind: "cancel"; c: BlogCommission };

const STATUS_VARIANT = { OPEN: "info", CLOSED: "muted", CANCELLED: "danger" } as const;

const writerLabel = (w: BlogCommission["writers"][number]) =>
  `${personName(w.user)} — ${w.user.studentProfile ? "student" : "staff"}`;

/**
 * Commissions (FR10.2): an editor sets a topic, a lead editor, the writers
 * and a writing deadline, which creates the post as a draft. Editors (and
 * the Super-Admin) run them; a Principal or Headteacher may also hand one
 * to another lead editor. Everyone else involved sees the list read-only.
 */
export function BlogCommissions({ canRun, canChangeLead }: { canRun: boolean; canChangeLead: boolean }) {
  const [commissions, setCommissions] = useState<BlogCommission[] | null>(null);
  const [editors, setEditors] = useState<BlogEditorAssignment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);

  const load = () =>
    apiFetch<BlogCommission[]>("/blog/commissions")
      .then(setCommissions)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    if (canRun || canChangeLead) apiFetch<BlogEditorAssignment[]>("/blog/editorial-team").then(setEditors).catch(() => {});
  }, [canRun, canChangeLead]);

  const done = () => {
    setEditing(null);
    invalidateBlogViewer();
    void load();
  };

  return (
    <Card>
      <CardHeader
        title="Commissions"
        sub="Each commission is one post: its topic, lead editor, writers and writing window"
        action={
          canRun && (
            <Button type="button" size="sm" onClick={() => setEditing({ kind: "create" })} disabled={editors.length === 0}>
              <Plus className="h-3.5 w-3.5" />
              New commission
            </Button>
          )
        }
      />
      {commissions === null && !error && <p className="text-[12.5px] text-muted">Loading…</p>}
      {commissions?.length === 0 && (
        <EmptyState
          icon={ClipboardList}
          title="No commissions yet"
          description={canRun ? "Commission a post to invite staff and students to write it." : undefined}
        />
      )}
      <ul className="divide-y divide-border">
        {commissions?.map((c) => {
          const open = c.status === "OPEN";
          const locked = c.post && !["DRAFT", "CHANGES_REQUESTED", "IN_EDITORIAL_REVIEW"].includes(c.post.stage);
          return (
            <li key={c.id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-medium">{c.topic}</p>
                  <p className="mt-0.5 text-[11.5px] text-muted">
                    Lead editor {personName(c.leadEditorUser)} · writing closes {formatBlogDate(c.writingClosesAt)} · {c.academicSession.name}
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-muted">Writers: {c.writers.map(writerLabel).join(", ")}</p>
                </div>
                <div className="flex flex-none items-center gap-2">
                  <Badge variant={STATUS_VARIANT[c.status]}>{c.status.toLowerCase()}</Badge>
                  {c.post && <Badge variant={BLOG_STAGE_VARIANT[c.post.stage]}>{BLOG_STAGE_LABEL[c.post.stage]}</Badge>}
                </div>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {c.post && (
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/editorial/posts/${c.post.id}`}>Open post</Link>
                  </Button>
                )}
                {open && canRun && !locked && (
                  <>
                    <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ kind: "writers", c })}>
                      Writers
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ kind: "extend", c })}>
                      Extend window
                    </Button>
                  </>
                )}
                {open && (canRun || canChangeLead) && (
                  <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ kind: "lead", c })}>
                    Lead editor
                  </Button>
                )}
                {open && canRun && !locked && (
                  <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ kind: "cancel", c })}>
                    Cancel commission
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}
      {canRun && editors.length === 0 && (
        <p className="mt-2 text-[11.5px] text-muted">A Principal or Headteacher must appoint the editorial team before posts can be commissioned.</p>
      )}

      {editing?.kind === "create" && <CommissionForm editors={editors} onClose={() => setEditing(null)} onDone={done} />}
      {editing?.kind === "writers" && <WritersForm c={editing.c} onClose={() => setEditing(null)} onDone={done} />}
      {editing?.kind === "extend" && <ExtendForm c={editing.c} onClose={() => setEditing(null)} onDone={done} />}
      {editing?.kind === "lead" && <LeadForm c={editing.c} editors={editors} onClose={() => setEditing(null)} onDone={done} />}
      {editing?.kind === "cancel" && <CancelForm c={editing.c} onClose={() => setEditing(null)} onDone={done} />}
    </Card>
  );
}

/** A dialog with Cancel/Confirm that runs `submit` and shows its error. */
function FormDialog({
  title,
  description,
  confirm,
  onClose,
  submit,
  children,
}: {
  title: string;
  description?: string;
  confirm: string;
  onClose: () => void;
  submit: () => Promise<void>;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    try {
      await submit();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogTitle className="font-display text-base font-semibold">{title}</DialogTitle>
        {description && <DialogDescription className="mt-1 text-[12.5px] text-muted">{description}</DialogDescription>}
        <div className="mt-4 space-y-3">{children}</div>
        {error && <p className="mt-3 text-[12.5px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Close
          </Button>
          <Button type="button" onClick={run} disabled={busy}>
            {busy ? "Saving…" : confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function deadlineOrThrow(value: string): string {
  const at = fromDatetimeLocalInputValue(value);
  if (!at || new Date(at) <= new Date()) throw new Error("Pick a deadline in the future.");
  return at;
}

function CommissionForm({ editors, onClose, onDone }: { editors: BlogEditorAssignment[]; onClose: () => void; onDone: () => void }) {
  const [topic, setTopic] = useState("");
  const [brief, setBrief] = useState("");
  const [lead, setLead] = useState(editors[0]?.userId ?? "");
  const [writers, setWriters] = useState<PickedPerson[]>([]);
  const [deadline, setDeadline] = useState(toDatetimeLocalInputValue(new Date(Date.now() + 7 * 864e5).toISOString()));

  return (
    <FormDialog
      title="New commission"
      description="Creates the post as a draft and notifies the writers. They can write until the deadline."
      confirm="Commission"
      onClose={onClose}
      submit={async () => {
        if (!topic.trim()) throw new Error("Give the commission a topic.");
        if (writers.length === 0) throw new Error("Pick at least one writer.");
        await apiFetch("/blog/commissions", {
          method: "POST",
          body: {
            topic: topic.trim(),
            brief: brief.trim() || undefined,
            leadEditorUserId: lead,
            writerUserIds: writers.map((w) => w.id),
            writingClosesAt: deadlineOrThrow(deadline),
          },
        });
        onDone();
      }}
    >
      <div>
        <Label htmlFor="bc-topic">Topic</Label>
        <Input id="bc-topic" maxLength={200} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Inter-house sports day" />
      </div>
      <div>
        <Label htmlFor="bc-brief">Brief (optional)</Label>
        <Textarea id="bc-brief" rows={3} maxLength={4000} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="What to cover, who to talk to, any photos needed" />
      </div>
      <div>
        <Label htmlFor="bc-lead">Lead editor (signs the post off)</Label>
        <Select value={lead} onValueChange={(v) => { setLead(v); setWriters((w) => w.filter((x) => x.id !== v)); }}>
          <SelectTrigger id="bc-lead">
            <SelectValue placeholder="Pick an editor" />
          </SelectTrigger>
          <SelectContent>
            {editors.map((e) => (
              <SelectItem key={e.userId} value={e.userId}>
                {personName(e.user)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label htmlFor="bc-writers">Writers (staff or students, up to {MAX_WRITERS})</Label>
        <BlogPersonPicker id="bc-writers" kind="ANY" multiple value={writers} onChange={setWriters} exclude={lead ? [lead] : []} max={MAX_WRITERS} />
      </div>
      <div>
        <Label htmlFor="bc-deadline">Writing closes</Label>
        <Input id="bc-deadline" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
      </div>
    </FormDialog>
  );
}

function WritersForm({ c, onClose, onDone }: { c: BlogCommission; onClose: () => void; onDone: () => void }) {
  const [writers, setWriters] = useState<PickedPerson[]>(c.writers.map((w) => ({ id: w.userId, label: writerLabel(w) })));
  return (
    <FormDialog
      title="Writers"
      description={`Who may write "${c.topic}". Removed writers lose access to the draft at once.`}
      confirm="Save writers"
      onClose={onClose}
      submit={async () => {
        if (writers.length === 0) throw new Error("Keep at least one writer.");
        await apiFetch(`/blog/commissions/${c.id}/writers`, { method: "PUT", body: { writerUserIds: writers.map((w) => w.id) } });
        onDone();
      }}
    >
      <BlogPersonPicker kind="ANY" multiple value={writers} onChange={setWriters} exclude={[c.leadEditorUser.id]} max={MAX_WRITERS} />
    </FormDialog>
  );
}

function ExtendForm({ c, onClose, onDone }: { c: BlogCommission; onClose: () => void; onDone: () => void }) {
  const [deadline, setDeadline] = useState(toDatetimeLocalInputValue(c.writingClosesAt));
  return (
    <FormDialog
      title="Extend the writing window"
      description="Writers get another reminder a day before the new deadline."
      confirm="Extend"
      onClose={onClose}
      submit={async () => {
        await apiFetch(`/blog/commissions/${c.id}/extend`, { method: "POST", body: { writingClosesAt: deadlineOrThrow(deadline) } });
        onDone();
      }}
    >
      <Label htmlFor="bc-extend">Writing closes</Label>
      <Input id="bc-extend" type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
    </FormDialog>
  );
}

function LeadForm({
  c,
  editors,
  onClose,
  onDone,
}: {
  c: BlogCommission;
  editors: BlogEditorAssignment[];
  onClose: () => void;
  onDone: () => void;
}) {
  const writerIds = c.writers.map((w) => w.userId);
  const choices = editors.filter((e) => !writerIds.includes(e.userId));
  const [lead, setLead] = useState(c.leadEditorUser.id);
  return (
    <FormDialog
      title="Lead editor"
      description="The lead editor signs the post off. Writers on this commission can't lead it."
      confirm="Change lead editor"
      onClose={onClose}
      submit={async () => {
        await apiFetch(`/blog/commissions/${c.id}/lead-editor`, { method: "PUT", body: { userId: lead } });
        onDone();
      }}
    >
      <Select value={lead} onValueChange={setLead}>
        <SelectTrigger aria-label="Lead editor">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((e) => (
            <SelectItem key={e.userId} value={e.userId}>
              {personName(e.user)}
            </SelectItem>
          ))}
          {!choices.some((e) => e.userId === c.leadEditorUser.id) && (
            <SelectItem value={c.leadEditorUser.id}>{personName(c.leadEditorUser)} (no longer an editor)</SelectItem>
          )}
        </SelectContent>
      </Select>
    </FormDialog>
  );
}

function CancelForm({ c, onClose, onDone }: { c: BlogCommission; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  return (
    <FormDialog
      title="Cancel this commission?"
      description="The draft is rejected and its writers are told, with your note. This can't be undone."
      confirm="Cancel commission"
      onClose={onClose}
      submit={async () => {
        await apiFetch(`/blog/commissions/${c.id}/cancel`, { method: "POST", body: { note: note.trim() || undefined } });
        onDone();
      }}
    >
      <Label htmlFor="bc-cancel-note">Note (optional)</Label>
      <Textarea id="bc-cancel-note" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Event postponed" />
    </FormDialog>
  );
}
