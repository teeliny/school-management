"use client";

import { useEffect, useState } from "react";
import { Percent } from "lucide-react";
import { apiFetch, ApiError } from "../../lib/api";
import { formatCurrency } from "../../lib/currency";
import { canEditFeeRequest, type FeeRequestViewer } from "../../lib/fee-request-ownership";
import { Badge, type BadgeVariant } from "../atoms/badge";
import { Button } from "../atoms/button";
import { Input } from "../atoms/input";
import { SkeletonList } from "../molecules/skeleton-list";
import { EmptyState } from "../molecules/empty-state";
import { EditDiscountRequestForm } from "./edit-discount-request-form";

type DiscountType = "PERCENTAGE" | "FIXED_AMOUNT";
type DiscountRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "REVERSED";
interface DiscountRequestItem {
  id: string;
  type: DiscountType;
  value: number;
  reason: string;
  status: DiscountRequestStatus;
  rejectionReason: string | null;
  reversalReason: string | null;
  createdAt: string;
  requestedByStaffId: string | null;
  feeStructureId: string | null;
  feeStructure: { name: string } | null;
}

const STATUS_VARIANT: Record<DiscountRequestStatus, BadgeVariant> = {
  PENDING: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  REVERSED: "muted",
};

function formatValue(request: DiscountRequestItem) {
  return request.type === "PERCENTAGE" ? `${request.value}%` : formatCurrency(request.value);
}

/**
 * Only rendered for Bursar/Super-Admin (InvoiceDetail's canManageFees).
 * "Edit" (EditDiscountRequestForm) is offered on a still-PENDING request only
 * to the `viewer` who raised it (canEditFeeRequest); the server refuses it
 * once the Super-Admin has approved/rejected.
 *
 * `isSuperAdmin` gates "Reverse" on an APPROVED request (PATCH
 * /discount-requests/:id/reverse — Super-Admin-only carve-out, same as
 * approve/reject): removes the discount from the invoice and marks the
 * request REVERSED. `onReversed` lets InvoiceDetail reload its balance.
 */
export function InvoiceDiscountRequestsList({
  invoiceId,
  refreshKey,
  viewer,
  isSuperAdmin,
  onReversed,
}: {
  invoiceId: string;
  refreshKey?: unknown;
  viewer?: FeeRequestViewer | null;
  isSuperAdmin?: boolean;
  onReversed?: () => void;
}) {
  const [requests, setRequests] = useState<DiscountRequestItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [reverseError, setReverseError] = useState<string | null>(null);
  const [reverseSubmitting, setReverseSubmitting] = useState(false);

  useEffect(() => {
    apiFetch<DiscountRequestItem[]>(`/discount-requests?invoiceId=${invoiceId}`, { auth: true })
      .then(setRequests)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Failed to load discount requests"));
  }, [invoiceId, refreshKey, localRefresh]);

  async function handleReverse(requestId: string) {
    setReverseError(null);
    setReverseSubmitting(true);
    try {
      await apiFetch(`/discount-requests/${requestId}/reverse`, { method: "PATCH", auth: true, body: { reason: reversalReason } });
      setReversingId(null);
      setReversalReason("");
      setLocalRefresh((k) => k + 1);
      onReversed?.();
    } catch (err) {
      setReverseError(err instanceof ApiError ? err.message : "Failed to reverse discount");
      setLocalRefresh((k) => k + 1);
    } finally {
      setReverseSubmitting(false);
    }
  }

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!requests) return <SkeletonList rows={2} />;
  if (requests.length === 0) return <EmptyState icon={Percent} title="No discount requests against this invoice yet" />;

  return (
    <div className="space-y-1.5">
      {reverseError && <p className="text-sm text-danger">{reverseError}</p>}
      {requests.map((request) => (
        <div key={request.id} className="rounded-lg border border-border p-2.5 text-[12.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <span className="font-mono">{formatValue(request)}</span>{" "}
              {request.feeStructure ? `${request.feeStructure.name} fee waiver` : "discount"} — {request.reason}
            </span>
            <span className="flex items-center gap-2">
              {request.status === "PENDING" && canEditFeeRequest(request.requestedByStaffId, viewer) && (
                <button
                  type="button"
                  className="text-primary underline"
                  onClick={() => setEditingId(editingId === request.id ? null : request.id)}
                >
                  Edit
                </button>
              )}
              {isSuperAdmin && request.status === "APPROVED" && (
                <button
                  type="button"
                  className="text-danger underline"
                  onClick={() => {
                    setReversingId(reversingId === request.id ? null : request.id);
                    setReversalReason("");
                  }}
                >
                  Reverse
                </button>
              )}
              <Badge variant={STATUS_VARIANT[request.status]}>{request.status}</Badge>
            </span>
          </div>
          {request.status === "REJECTED" && request.rejectionReason && (
            <p className="mt-1 text-[11.5px] text-danger">Rejected: {request.rejectionReason}</p>
          )}
          {request.status === "REVERSED" && request.reversalReason && (
            <p className="mt-1 text-[11.5px] text-muted">Reversed: {request.reversalReason}</p>
          )}
          {reversingId === request.id && (
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2">
              <Input
                placeholder="Reason for reversal"
                value={reversalReason}
                onChange={(e) => setReversalReason(e.target.value)}
                className="max-w-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!reversalReason.trim() || reverseSubmitting}
                onClick={() => handleReverse(request.id)}
              >
                {reverseSubmitting ? "Reversing…" : "Confirm reverse"}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setReversingId(null)}>
                Cancel
              </Button>
              <p className="w-full text-[11.5px] text-muted">
                The discount will be removed from the invoice and its balance recalculated.
              </p>
            </div>
          )}
          {editingId === request.id && (
            <div className="mt-2 border-t border-border pt-2">
              <EditDiscountRequestForm
                request={request}
                onCancel={() => setEditingId(null)}
                onSaved={() => {
                  setEditingId(null);
                  setLocalRefresh((k) => k + 1);
                }}
                onFailed={() => setLocalRefresh((k) => k + 1)}
              />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
