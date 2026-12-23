"use client";

import { useEffect, useState } from "react";
import { Megaphone, Plus } from "lucide-react";
import {
  ANNOUNCEMENT_LABEL_MAX,
  ANNOUNCEMENT_LINK_LABEL_MAX,
  ANNOUNCEMENT_LINK_URL_MAX,
  ANNOUNCEMENT_MESSAGE_MAX,
  announcementStatus,
  formatChipDate,
  isSafeAnnouncementHref,
  schoolDateKey,
  toDateKey,
  type AnnouncementStatus,
} from "@school/types";
import { apiFetch } from "../../lib/api";
import { Badge, type BadgeVariant } from "../atoms/badge";
import { Button } from "../atoms/button";
import { Checkbox } from "../atoms/checkbox";
import { Input } from "../atoms/input";
import { Label } from "../atoms/label";
import { Textarea } from "../atoms/textarea";
import { Card, CardHeader } from "../molecules/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../molecules/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../molecules/alert-dialog";
import { EmptyState } from "../molecules/empty-state";
import { AnnouncementBanner } from "../molecules/announcement-banner";

/** A row as GET /announcements returns it (DATE columns arrive as ISO strings). */
export interface Announcement {
  id: string;
  message: string;
  label: string;
  eventDate: string | null;
  linkUrl: string | null;
  linkLabel: string | null;
  showFrom: string;
  showUntil: string;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2027-01-11" → "11 Jan 2027", with no time zone shifting. */
const formatDay = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
};

const STATUS: Record<AnnouncementStatus, { label: (a: Announcement) => string; variant: BadgeVariant }> = {
  LIVE: { label: () => "On the website now", variant: "success" },
  SCHEDULED: { label: (a) => `Starts ${formatDay(toDateKey(a.showFrom))}`, variant: "info" },
  OFF: { label: () => "Switched off", variant: "warning" },
  ENDED: { label: () => "Ended", variant: "muted" },
};
const STATUS_ORDER: AnnouncementStatus[] = ["LIVE", "SCHEDULED", "OFF", "ENDED"];

type Editing = { kind: "create" } | { kind: "edit"; a: Announcement } | { kind: "delete"; a: Announcement };

/**
 * The public website's announcement banner: what it says and on which days.
 * Admin/Super-Admin only (the page checks; so does the API). Each one shows
 * from its first day through its last, in Lagos time, then disappears by
 * itself, so a resumption notice never outlives the resumption.
 */
export function AnnouncementManager() {
  const [items, setItems] = useState<Announcement[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const today = schoolDateKey();

  const load = () =>
    apiFetch<Announcement[]>("/announcements")
      .then((rows) => {
        setItems(rows);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  const done = () => {
    setEditing(null);
    void load();
  };

  async function toggle(a: Announcement) {
    setBusyId(a.id);
    try {
      await apiFetch(`/announcements/${a.id}`, { method: "PATCH", body: { isEnabled: !a.isEnabled } });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  const sorted = [...(items ?? [])].sort(
    (a, b) =>
      STATUS_ORDER.indexOf(announcementStatus(a, today)) - STATUS_ORDER.indexOf(announcementStatus(b, today)) ||
      toDateKey(a.showUntil).localeCompare(toDateKey(b.showUntil)),
  );

  return (
    <Card>
      <CardHeader
        title="Website banner"
        sub="Messages that scroll across the top of the public website, on the days you choose"
        action={
          <Button type="button" size="sm" onClick={() => setEditing({ kind: "create" })}>
            <Plus className="h-3.5 w-3.5" />
            New announcement
          </Button>
        }
      />
      {items === null && !error && <p className="text-[12.5px] text-muted">Loading…</p>}
      {items?.length === 0 && (
        <EmptyState
          icon={Megaphone}
          title="No announcements yet"
          description="Add one, such as the resumption date, and it shows on the website from the first day you pick until the last."
        />
      )}
      <ul className="divide-y divide-border">
        {sorted.map((a) => {
          const status = announcementStatus(a, today);
          const ended = status === "ENDED";
          return (
            <li key={a.id} className="flex flex-wrap items-start gap-3 py-3">
              <div className="flex w-[74px] flex-none flex-col items-start rounded-md bg-[#001B3A] px-2.5 py-1.5 text-white dark:bg-[#F7A033] dark:text-[#001B3A]">
                <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-[#F7A033] dark:font-semibold dark:text-[#001B3A]">{a.label}</span>
                {a.eventDate && <span className="font-mono text-[13px] font-semibold">{formatChipDate(toDateKey(a.eventDate))}</span>}
              </div>
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-[13.5px]">{a.message}</p>
                <p className="mt-0.5 text-[11.5px] text-muted">
                  Shows {formatDay(toDateKey(a.showFrom))} – {formatDay(toDateKey(a.showUntil))}
                  {a.linkUrl && (
                    <>
                      {" "}
                      · links to <span className="font-mono">{a.linkUrl}</span>
                    </>
                  )}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ kind: "edit", a })}>
                    Edit
                  </Button>
                  {!ended && (
                    <Button type="button" size="sm" variant="outline" onClick={() => toggle(a)} disabled={busyId === a.id}>
                      {a.isEnabled ? "Switch off" : "Switch on"}
                    </Button>
                  )}
                  <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ kind: "delete", a })}>
                    Delete
                  </Button>
                </div>
              </div>
              <Badge variant={STATUS[status].variant}>{STATUS[status].label(a)}</Badge>
            </li>
          );
        })}
      </ul>
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}

      {(editing?.kind === "create" || editing?.kind === "edit") && (
        <AnnouncementForm
          existing={editing.kind === "edit" ? editing.a : undefined}
          onClose={() => setEditing(null)}
          onDone={done}
        />
      )}
      {editing?.kind === "delete" && <DeleteDialog a={editing.a} onClose={() => setEditing(null)} onDone={done} />}
    </Card>
  );
}

function AnnouncementForm({ existing, onClose, onDone }: { existing?: Announcement; onClose: () => void; onDone: () => void }) {
  const today = schoolDateKey();
  const [message, setMessage] = useState(existing?.message ?? "");
  const [label, setLabel] = useState(existing?.label ?? "Notice");
  const [eventDate, setEventDate] = useState(existing?.eventDate ? toDateKey(existing.eventDate) : "");
  const [showFrom, setShowFrom] = useState(existing ? toDateKey(existing.showFrom) : today);
  const [showUntil, setShowUntil] = useState(existing ? toDateKey(existing.showUntil) : "");
  const [linkUrl, setLinkUrl] = useState(existing?.linkUrl ?? "");
  const [linkLabel, setLinkLabel] = useState(existing?.linkLabel ?? "");
  const [isEnabled, setIsEnabled] = useState(existing?.isEnabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Until someone picks a last day, it follows the chip date: a resumption
  // notice for 11 Jan should stop after 11 Jan.
  const [untilTouched, setUntilTouched] = useState(Boolean(existing));
  const changeEventDate = (value: string) => {
    setEventDate(value);
    if (!untilTouched) setShowUntil(value);
  };

  function validate(): string | null {
    if (!message.trim()) return "Write the message.";
    if (!label.trim()) return "Give the chip a label, e.g. Resumes or Notice.";
    if (!showFrom || !showUntil) return "Pick the first and last days to show it.";
    if (showUntil < showFrom) return "The last day can't be before the first.";
    if (Boolean(linkUrl.trim()) !== Boolean(linkLabel.trim())) return "A link needs both its address and the words to show.";
    if (linkUrl.trim() && !isSafeAnnouncementHref(linkUrl)) return "The link must be a page on this site (starting with /) or an https:// address.";
    return null;
  }

  async function save() {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = {
        message: message.trim(),
        label: label.trim(),
        eventDate: eventDate || null,
        showFrom,
        showUntil,
        linkUrl: linkUrl.trim() || null,
        linkLabel: linkLabel.trim() || null,
        isEnabled,
      };
      await apiFetch(existing ? `/announcements/${existing.id}` : "/announcements", {
        method: existing ? "PATCH" : "POST",
        body,
      });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const previewItem = {
    id: "preview",
    message: message.trim() || "Your message scrolls here.",
    label: label.trim() || "Notice",
    eventDate: eventDate || null,
    linkUrl: linkUrl.trim() && isSafeAnnouncementHref(linkUrl) ? linkUrl.trim() : null,
    linkLabel: linkLabel.trim() || null,
    showFrom,
    showUntil,
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogTitle className="font-display text-base font-semibold">{existing ? "Edit announcement" : "New announcement"}</DialogTitle>
        <DialogDescription className="mt-1 text-[12.5px] text-muted">
          It shows on the website from the first day through the last (Lagos time), then disappears by itself.
        </DialogDescription>

        <div className="mt-4 overflow-hidden rounded-md border border-border">
          <AnnouncementBanner announcements={[previewItem]} placement="preview" />
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <Label htmlFor="an-message">Message</Label>
            <Textarea
              id="an-message"
              rows={2}
              maxLength={ANNOUNCEMENT_MESSAGE_MAX}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Second term resumes on Monday, 11 January 2027. We look forward to welcoming our pupils back."
            />
            <p className="mt-1 text-right font-mono text-[10.5px] text-muted">
              {message.length}/{ANNOUNCEMENT_MESSAGE_MAX}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="an-label">Chip label</Label>
              <Input
                id="an-label"
                maxLength={ANNOUNCEMENT_LABEL_MAX}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Resumes"
              />
            </div>
            <div>
              <Label htmlFor="an-event">Chip date (optional)</Label>
              <Input id="an-event" type="date" value={eventDate} onChange={(e) => changeEventDate(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="an-from">First day to show it</Label>
              <Input id="an-from" type="date" value={showFrom} onChange={(e) => setShowFrom(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="an-until">Last day to show it</Label>
              <Input
                id="an-until"
                type="date"
                min={showFrom || undefined}
                value={showUntil}
                onChange={(e) => {
                  setUntilTouched(true);
                  setShowUntil(e.target.value);
                }}
              />
            </div>
            <div>
              <Label htmlFor="an-link-label">Link text (optional)</Label>
              <Input
                id="an-link-label"
                maxLength={ANNOUNCEMENT_LINK_LABEL_MAX}
                value={linkLabel}
                onChange={(e) => setLinkLabel(e.target.value)}
                placeholder="Admissions"
              />
            </div>
            <div>
              <Label htmlFor="an-link-url">Link address</Label>
              <Input
                id="an-link-url"
                maxLength={ANNOUNCEMENT_LINK_URL_MAX}
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder="/admissions"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={isEnabled} onCheckedChange={(v) => setIsEnabled(v === true)} />
            Show it on the website
          </label>
        </div>

        {error && <p className="mt-3 text-[12.5px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Close
          </Button>
          <Button type="button" onClick={save} disabled={busy}>
            {busy ? "Saving…" : existing ? "Save changes" : "Add announcement"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ a, onClose, onDone }: { a: Announcement; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    setBusy(true);
    try {
      await apiFetch(`/announcements/${a.id}`, { method: "DELETE" });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogTitle className="font-display text-base font-semibold">Delete this announcement?</AlertDialogTitle>
        <AlertDialogDescription className="mt-1 text-[12.5px] text-muted">
          &ldquo;{a.message}&rdquo; is removed from the website and from this list. To hide it for now instead, switch it off.
        </AlertDialogDescription>
        {error && <p className="mt-3 text-[12.5px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button type="button" variant="outline" disabled={busy}>
              Cancel
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                void remove();
              }}
              disabled={busy}
            >
              {busy ? "Deleting…" : "Delete"}
            </Button>
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
