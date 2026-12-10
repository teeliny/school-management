"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, ApiError } from "../../lib/api";
import { Badge } from "../atoms/badge";
import { Button } from "../atoms/button";
import { CardHeader } from "../molecules/card";

interface SchoolProfileFlags {
  autoReportCommentsEnabled: boolean;
}

/**
 * Super-Admin on/off switch for automatic report comments
 * (SchoolProfile.autoReportCommentsEnabled, PATCH /school-profile). Off by
 * default: switch it on for the reporting period and off again after, so
 * ReportCommentAutoGenerator isn't writing comments all term. Shares the
 * ["school-profile"] query with SchoolProfileManager.
 */
export function AutoReportCommentsToggle() {
  const queryClient = useQueryClient();
  const { data: profile } = useQuery({
    queryKey: ["school-profile"],
    queryFn: () => apiFetch<SchoolProfileFlags>("/school-profile", { auth: true }),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enabled = profile?.autoReportCommentsEnabled ?? false;

  async function toggle() {
    setError(null);
    setSaving(true);
    try {
      await apiFetch("/school-profile", { method: "PATCH", auth: true, body: { autoReportCommentsEnabled: !enabled } });
      await queryClient.invalidateQueries({ queryKey: ["school-profile"] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to update the setting");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <CardHeader
        title="Automatic report comments"
        sub="Class-teacher and principal/headteacher comments for the current term"
        action={profile ? <Badge variant={enabled ? "success" : "muted"}>{enabled ? "ON" : "OFF"}</Badge> : null}
      />
      <div className="space-y-2 text-[12.5px] text-muted">
        <p>
          When on, a class-teacher comment is written and saved as soon as a student&apos;s skills are all rated, and a
          principal/headteacher comment once all their subject results are in. The system also checks every hour for any it
          missed. A comment someone has edited and saved is never changed.
        </p>
        <p>
          Switch it on for the reporting period and off again afterwards. While it&apos;s off, staff can still use
          &ldquo;Suggest comments&rdquo; and save comments themselves.
        </p>
      </div>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      <Button type="button" className="mt-3" disabled={!profile || saving} variant={enabled ? "outline" : "primary"} onClick={toggle}>
        {saving ? "Saving…" : enabled ? "Turn off automatic comments" : "Turn on automatic comments"}
      </Button>
    </div>
  );
}
