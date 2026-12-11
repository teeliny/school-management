"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { apiFetch, ApiError } from "../../lib/api";
import { Button } from "../atoms/button";
import { Label } from "../atoms/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../molecules/select";

interface ClassLevelOption {
  id: string;
  name: string;
}
interface BulkDownloadResult {
  url: string;
  count: number;
  needsRegeneration: number;
  failed: number;
}

/**
 * Super-Admin/Admin: downloads every generated report PDF of one type for one
 * class level (all arms) and the term picked in the page filters, as a ZIP of
 * the original files (QR codes intact), each named "SURNAME FIRSTNAME - JSS 1
 * DIAMOND - 1st Term 2026-2027 (adm. no).pdf" (POST
 * /term-report-cards/bulk-download).
 */
export function BulkReportDownload({ termId, termLabel }: { termId: string; termLabel: string }) {
  const [classLevels, setClassLevels] = useState<ClassLevelOption[]>([]);
  const [classLevelId, setClassLevelId] = useState("");
  const [reportType, setReportType] = useState<"FULL_TERM" | "MID_TERM">("FULL_TERM");
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkDownloadResult | null>(null);

  useEffect(() => {
    apiFetch<ClassLevelOption[]>("/class-levels", { auth: true }).then(setClassLevels).catch(() => setClassLevels([]));
  }, []);

  useEffect(() => {
    setResult(null);
    setError(null);
  }, [termId, classLevelId, reportType]);

  async function download() {
    setDownloading(true);
    setError(null);
    setResult(null);
    try {
      const res = await apiFetch<BulkDownloadResult>("/term-report-cards/bulk-download", {
        method: "POST",
        auth: true,
        body: { termId, classLevelId, reportType },
      });
      setResult(res);
      // The signed link is served as an attachment, so this downloads the
      // ZIP without leaving the page.
      window.location.assign(res.url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to prepare the download");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="mb-4 rounded-md border border-border bg-card-inset p-3">
      <p className="mb-2 text-[12.5px] font-medium">Download a class level&apos;s reports</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[180px]">
          <Label htmlFor="bulk-class-level">Class level</Label>
          <Select value={classLevelId} onValueChange={setClassLevelId}>
            <SelectTrigger id="bulk-class-level" className="mt-1">
              <SelectValue placeholder="Select class level" />
            </SelectTrigger>
            <SelectContent>
              {classLevels.map((level) => (
                <SelectItem key={level.id} value={level.id}>
                  {level.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-[150px]">
          <Label htmlFor="bulk-report-type">Report type</Label>
          <Select value={reportType} onValueChange={(v) => setReportType(v as "FULL_TERM" | "MID_TERM")}>
            <SelectTrigger id="bulk-report-type" className="mt-1">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="FULL_TERM">Full-term</SelectItem>
              <SelectItem value="MID_TERM">Mid-term</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={!termId || !classLevelId || downloading} onClick={download}>
          <Download className="mr-1.5 h-3.5 w-3.5" />
          {downloading ? "Preparing…" : "Download all (ZIP)"}
        </Button>
      </div>
      <p className="mt-2 text-[12px] text-muted">
        {termId
          ? `Every generated report for ${termLabel}, one PDF per student, named with the student's name, class, term and session.`
          : "Pick a term in the filters below first."}
      </p>
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}
      {result && (
        <p className="mt-2 text-[12.5px] text-success">
          Downloading {result.count} report(s).
          {result.needsRegeneration > 0 && ` ${result.needsRegeneration} of them need regeneration and may be out of date.`}
          {result.failed > 0 && ` ${result.failed} couldn't be read from storage and were left out; regenerate them.`}
        </p>
      )}
    </div>
  );
}
