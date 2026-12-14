"use client";

import { useState } from "react";
import { apiFetch, ApiError } from "../../lib/api";
import { formatCurrency } from "../../lib/currency";
import { Button } from "../atoms/button";
import { Checkbox } from "../atoms/checkbox";
import { Label } from "../atoms/label";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../molecules/dialog";
import { MultiSelect } from "../molecules/multi-select";

interface CopyableFee {
  id: string;
  name: string;
  amount: number;
  isMandatory: boolean;
  classLevelNames: string;
}

interface CopyResult {
  terms: { termId: string; termName: string; created: { id: string }[]; skippedCount: number }[];
}

/**
 * PRD FR7.1a: copy hand-picked fees from the term being viewed into other
 * terms. Nothing starts ticked, because some fees are billed once a year and
 * copying one by accident would charge those students again.
 */
export function CopyFeeStructuresDialog({
  sourceTermId,
  sourceTermName,
  fees,
  sessions,
}: {
  sourceTermId: string;
  sourceTermName: string;
  fees: CopyableFee[];
  sessions: { id: string; name: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [terms, setTerms] = useState<{ id: string; name: string; academicSessionId: string }[]>([]);
  const [feeIds, setFeeIds] = useState<string[]>([]);
  const [targetTermIds, setTargetTermIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CopyResult | null>(null);

  async function openDialog() {
    setOpen(true);
    setFeeIds([]);
    setTargetTermIds([]);
    setError(null);
    setResult(null);
    try {
      setTerms(await apiFetch("/terms", { auth: true }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load terms");
    }
  }

  async function copy() {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await apiFetch<CopyResult>("/fee-structures/copy", {
          method: "POST",
          auth: true,
          body: { sourceTermId, targetTermIds, feeStructureIds: feeIds },
        }),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to copy fees");
    } finally {
      setBusy(false);
    }
  }

  const allSelected = fees.length > 0 && fees.every((fee) => feeIds.includes(fee.id));

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={openDialog}>
        Copy to another term…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogTitle className="font-display text-[15.5px] font-semibold">Copy fees from {sourceTermName}</DialogTitle>
          <DialogDescription className="mt-1 text-[12px] text-muted">
            Leave out fees that are billed once a year. Student opt-ins and waivers are not copied, and no invoices are created.
          </DialogDescription>

          {result ? (
            <ul className="mt-3 space-y-1 text-[12.5px]">
              {result.terms.map((term) => (
                <li key={term.termId}>
                  <span className="font-semibold">{term.termName}:</span> {term.created.length} copied
                  {term.skippedCount > 0 && `, ${term.skippedCount} skipped (already there)`}
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-3 space-y-3 text-[12.5px]">
              <div>
                <Label htmlFor="copy-fees-terms">Copy to</Label>
                <MultiSelect
                  id="copy-fees-terms"
                  className="mt-1"
                  value={targetTermIds}
                  onValueChange={setTargetTermIds}
                  placeholder="Select one or more terms"
                  options={terms
                    .filter((term) => term.id !== sourceTermId)
                    .map((term) => ({
                      value: term.id,
                      label: [sessions.find((s) => s.id === term.academicSessionId)?.name, term.name].filter(Boolean).join(" "),
                    }))}
                />
              </div>
              <div>
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <label className="flex cursor-pointer items-center gap-2 font-semibold">
                    <Checkbox checked={allSelected} onCheckedChange={() => setFeeIds(allSelected ? [] : fees.map((fee) => fee.id))} />
                    Select all
                  </label>
                  <span className="text-muted">
                    {feeIds.length} of {fees.length} selected
                  </span>
                </div>
                <div className="max-h-[40vh] overflow-y-auto">
                  {fees.map((fee) => (
                    <label key={fee.id} className="flex cursor-pointer items-start gap-2 border-b border-border/60 py-2 last:border-none">
                      <Checkbox
                        className="mt-0.5"
                        checked={feeIds.includes(fee.id)}
                        onCheckedChange={(checked) =>
                          setFeeIds((ids) => (checked === true ? [...ids, fee.id] : ids.filter((id) => id !== fee.id)))
                        }
                      />
                      <span className="min-w-0 flex-1">
                        {fee.name}
                        {fee.isMandatory && <span className="text-muted"> · mandatory</span>}
                        <span className="block text-[11.5px] text-muted">{fee.classLevelNames}</span>
                      </span>
                      <span className="pr-1 font-mono">{formatCurrency(fee.amount)}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}

          {error && <p className="mt-3 text-[12.5px] text-danger">{error}</p>}

          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
              {result ? "Close" : "Cancel"}
            </Button>
            {!result && (
              <Button type="button" size="sm" disabled={busy || feeIds.length === 0 || targetTermIds.length === 0} onClick={copy}>
                {busy ? "Copying…" : `Copy ${feeIds.length} fee${feeIds.length === 1 ? "" : "s"}`}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
