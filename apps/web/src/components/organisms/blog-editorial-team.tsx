"use client";

import { useEffect, useState } from "react";
import { UserMinus, UsersRound } from "lucide-react";
import { apiFetch } from "../../lib/api";
import { formatBlogDate, personName, type BlogEditorAssignment } from "../../lib/blog";
import { Button } from "../atoms/button";
import { Label } from "../atoms/label";
import { Card, CardHeader } from "../molecules/card";
import { EmptyState } from "../molecules/empty-state";
import { BlogPersonPicker, type PickedPerson } from "../molecules/blog-person-picker";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../molecules/alert-dialog";

const MAX_EDITORS = 3;

/**
 * The standing editorial team (FR10.1): one to three staff, carried over
 * between sessions. A Principal or Headteacher (or the Super-Admin) changes
 * it; Admins, the Vice Principal and the editors themselves can see it.
 */
export function BlogEditorialTeam({ canManage }: { canManage: boolean }) {
  const [editors, setEditors] = useState<BlogEditorAssignment[] | null>(null);
  const [picked, setPicked] = useState<PickedPerson[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<BlogEditorAssignment | null>(null);

  const load = () =>
    apiFetch<BlogEditorAssignment[]>("/blog/editorial-team")
      .then(setEditors)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  async function assign() {
    if (!picked[0]) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/blog/editorial-team", { method: "POST", body: { userId: picked[0].id } });
      setPicked([]);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(e: BlogEditorAssignment) {
    setError(null);
    try {
      await apiFetch(`/blog/editorial-team/${e.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRevoking(null);
    }
  }

  const full = (editors?.length ?? 0) >= MAX_EDITORS;

  return (
    <Card>
      <CardHeader
        title="Editorial team"
        sub="One to three staff who commission and review posts. The team carries over to the next session until changed."
      />
      {editors === null && !error && <p className="text-[12.5px] text-muted">Loading…</p>}
      {editors?.length === 0 && (
        <EmptyState icon={UsersRound} title="No editors yet" description={canManage ? "Appoint one to three staff below." : undefined} />
      )}
      {editors && editors.length > 0 && (
        <ul className="divide-y divide-border">
          {editors.map((e) => (
            <li key={e.id} className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-[13.5px] font-medium">{personName(e.user)}</p>
                <p className="text-[11.5px] text-muted">
                  Appointed {formatBlogDate(e.assignedAt)}
                  {e.assignedByUser && ` by ${personName(e.assignedByUser)}`}
                </p>
              </div>
              {canManage && (
                <Button type="button" size="sm" variant="outline" onClick={() => setRevoking(e)}>
                  <UserMinus className="h-3.5 w-3.5" />
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && (
        <div className="mt-4 border-t border-border pt-4">
          <Label htmlFor="blog-new-editor">Appoint an editor</Label>
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-[240px] flex-1">
              <BlogPersonPicker
                id="blog-new-editor"
                kind="STAFF"
                value={picked}
                onChange={setPicked}
                exclude={editors?.map((e) => e.userId) ?? []}
                placeholder={full ? "The team is full (3 editors)" : "Search staff by name…"}
                disabled={full}
              />
            </div>
            <Button type="button" onClick={assign} disabled={busy || !picked[0] || full}>
              {busy ? "Appointing…" : "Appoint"}
            </Button>
          </div>
        </div>
      )}
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}

      <AlertDialog open={revoking !== null} onOpenChange={(o) => !o && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogTitle className="font-display text-base font-semibold">Remove {personName(revoking?.user)}?</AlertDialogTitle>
          <AlertDialogDescription className="mt-1 text-[12.5px] text-muted">
            They stop being an editor at once. An editor leading an open commission can&apos;t be removed until it&apos;s handed to another
            editor or closed.
          </AlertDialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button type="button" variant="outline">Cancel</Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button type="button" onClick={() => revoking && void revoke(revoking)}>Remove</Button>
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
