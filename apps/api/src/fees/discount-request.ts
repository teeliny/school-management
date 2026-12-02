import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Logger, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { DiscountRequestStatus, DiscountRequestType, type InvoiceLineItem, NotificationType, Prisma } from "@prisma/client";
import { computeInvoiceStatus, computeOutstandingBalance, formatPersonName } from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { AbilityFactory, type AppAbility } from "../casl/ability.factory";
import { Audited } from "../audit/audited.decorator";
import { NotificationService } from "../notifications/notification";
import { RaiseDiscountRequestDto } from "./dto/raise-discount-request.dto";
import { RejectDiscountRequestDto } from "./dto/reject-discount-request.dto";
import { UpdateDiscountRequestDto } from "./dto/update-discount-request.dto";
import { ReverseDiscountRequestDto } from "./dto/reverse-discount-request.dto";
import { BulkWaiveFeeDto } from "./dto/bulk-waive-fee.dto";
import { assertIsFeeRequestRaiser } from "./fee-request-ownership";

const DISCOUNT_REQUEST_DETAIL_INCLUDE = {
  invoice: { include: { student: { include: { user: true } } } },
  feeStructure: true,
} satisfies Prisma.DiscountRequestInclude;

/**
 * The DISCOUNT line item's description approve() writes. A fee waiver names
 * the actual fee rather than the generic phrasing (bulkRaiseFeeWaiver always
 * uses FIXED_AMOUNT). Also used by reverse() to find the line of a request
 * approved before InvoiceLineItem.discountRequestId existed.
 */
function discountLineDescription(request: {
  type: DiscountRequestType;
  value: Prisma.Decimal | number;
  reason: string;
  feeStructure: { name: string } | null;
}): string {
  if (request.feeStructure) return `${request.feeStructure.name} fee waived — ${request.reason}`;
  const label = request.type === DiscountRequestType.PERCENTAGE ? `${Number(request.value)}% discount` : "Fixed discount";
  return `${label} — ${request.reason}`;
}

@Injectable()
export class DiscountRequestService {
  private readonly logger = new Logger(DiscountRequestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * A notify() failure must never turn an already-successful approve/reject
   * into a misleading 500 — these always run after the domain write already
   * committed.
   */
  private async notifySafely(recipientUserId: string, type: NotificationType, vars: Record<string, string | number>) {
    try {
      await this.notifications.notify(recipientUserId, type, vars);
    } catch (error) {
      this.logger.warn(`Failed to notify ${recipientUserId} of ${type}: ${String(error)}`);
    }
  }

  /**
   * PRD FR7.8: Bursar raises against a specific Invoice (Super-Admin can
   * also raise, via the same "manage DiscountRequest" grant — same override
   * shape as CASH/manual-transfer). Same outstanding-balance guard as
   * submitManualBankTransfer (no point discounting an already-settled
   * invoice); requestedByStaffId resolves the same way recordedByStaffId
   * does elsewhere in this domain.
   */
  async raise(dto: RaiseDiscountRequestDto, user: RequestUser) {
    const invoice = await this.prisma.invoice.findUniqueOrThrow({
      where: { id: dto.invoiceId },
      include: { lineItems: true, payments: true },
    });
    if (invoice.voidedAt) {
      throw new BadRequestException("This invoice is void — there's nothing to discount");
    }

    const discountAmounts = invoice.lineItems.filter((li) => li.type === "DISCOUNT").map((li) => Number(li.amount));
    const successfulPaymentAmounts = invoice.payments.filter((p) => p.status === "SUCCESSFUL").map((p) => Number(p.amount));
    const outstandingBalance = computeOutstandingBalance(Number(invoice.totalAmount), discountAmounts, successfulPaymentAmounts);
    if (outstandingBalance <= 0) {
      throw new BadRequestException("This invoice has no outstanding balance");
    }

    if (dto.type === DiscountRequestType.PERCENTAGE && dto.value > 100) {
      throw new BadRequestException("A percentage discount value cannot exceed 100");
    }

    const staffProfile = await this.prisma.staffProfile.findUnique({ where: { userId: user.id } });

    return this.prisma.discountRequest.create({
      data: {
        invoiceId: invoice.id,
        requestedByStaffId: staffProfile?.id ?? null,
        type: dto.type,
        value: dto.value,
        reason: dto.reason,
        status: DiscountRequestStatus.PENDING,
      },
      include: DISCOUNT_REQUEST_DETAIL_INCLUDE,
    });
  }

  /**
   * A mandatory fee (e.g. "Party") is billed to every in-scope student at
   * `InvoiceService.generate()` time with no per-student exception — this is
   * the after-the-fact removal path for students who opted out later.
   * Unlike `raise()`, the amount is never typed in: it's copied straight off
   * the FEE line item this FeeStructure actually produced on that student's
   * invoice, so it can't be wrong or over-discount. Each student is
   * resolved independently (own try/skip, not a shared transaction) — one
   * student having no matching invoice must never block the rest of a
   * multi-student submission.
   */
  async bulkRaiseFeeWaiver(dto: BulkWaiveFeeDto, user: RequestUser) {
    const feeStructure = await this.prisma.feeStructure.findUniqueOrThrow({ where: { id: dto.feeStructureId } });
    const staffProfile = await this.prisma.staffProfile.findUnique({ where: { userId: user.id } });

    let requested = 0;
    const skipped: { studentId: string; reason: string }[] = [];

    for (const studentId of dto.studentIds) {
      const invoice = await this.prisma.invoice.findFirst({
        where: {
          studentId,
          termId: feeStructure.termId,
          voidedAt: null,
          lineItems: { some: { type: "FEE", feeStructureId: feeStructure.id } },
        },
        include: { lineItems: true },
      });
      if (!invoice) {
        skipped.push({ studentId, reason: "Not billed for this fee" });
        continue;
      }

      const feeLine = invoice.lineItems.find((li) => li.type === "FEE" && li.feeStructureId === feeStructure.id);
      if (!feeLine) {
        skipped.push({ studentId, reason: "Not billed for this fee" });
        continue;
      }

      const existing = await this.prisma.discountRequest.findFirst({
        where: { invoiceId: invoice.id, feeStructureId: feeStructure.id, status: { in: ["PENDING", "APPROVED"] } },
      });
      if (existing) {
        skipped.push({ studentId, reason: existing.status === "APPROVED" ? "Already waived" : "Already pending approval" });
        continue;
      }

      await this.prisma.discountRequest.create({
        data: {
          invoiceId: invoice.id,
          feeStructureId: feeStructure.id,
          requestedByStaffId: staffProfile?.id ?? null,
          type: DiscountRequestType.FIXED_AMOUNT,
          value: feeLine.amount,
          reason: dto.reason,
          status: DiscountRequestStatus.PENDING,
        },
      });
      requested++;
    }

    return { requested, skipped };
  }

  /**
   * The raiser correcting their own request before it's reviewed — e.g. a
   * mis-keyed value or reason (see assertIsFeeRequestRaiser). Only a PENDING request is editable: once
   * approved the discount is already a line item on the invoice, and a
   * rejected one is closed (raise a fresh request instead). A fee-waiver
   * request's value is copied off the billed FEE line by
   * bulkRaiseFeeWaiver, never typed in, so only its reason may change here.
   * The write is conditional on status still being PENDING, so an edit
   * racing a Super-Admin's approve/reject can't land on an already-reviewed
   * row (approve computes its line item from the row it read).
   */
  async update(id: string, dto: UpdateDiscountRequestDto, user: RequestUser) {
    const existing = await this.prisma.discountRequest.findUniqueOrThrow({ where: { id } });
    await assertIsFeeRequestRaiser(this.prisma, existing.requestedByStaffId, user, "discount request");
    if (existing.status !== DiscountRequestStatus.PENDING) {
      throw new BadRequestException("Only a PENDING discount request can be edited");
    }
    if (existing.feeStructureId && (dto.type !== undefined || dto.value !== undefined)) {
      const typeChanged = dto.type !== undefined && dto.type !== existing.type;
      const valueChanged = dto.value !== undefined && dto.value !== Number(existing.value);
      if (typeChanged || valueChanged) {
        throw new BadRequestException("A fee waiver's amount comes from the billed fee and can't be edited — only its reason can");
      }
    }

    const type = dto.type ?? existing.type;
    const value = dto.value ?? Number(existing.value);
    if (type === DiscountRequestType.PERCENTAGE && value > 100) {
      throw new BadRequestException("A percentage discount value cannot exceed 100");
    }

    const { count } = await this.prisma.discountRequest.updateMany({
      where: { id, status: DiscountRequestStatus.PENDING },
      data: existing.feeStructureId ? { reason: dto.reason } : { type: dto.type, value: dto.value, reason: dto.reason },
    });
    if (count === 0) {
      throw new BadRequestException("This discount request has already been reviewed and can no longer be edited");
    }

    return this.prisma.discountRequest.findUniqueOrThrow({ where: { id }, include: DISCOUNT_REQUEST_DETAIL_INCLUDE });
  }

  /**
   * PRD FR7.8: Super-Admin only (enforced in the controller). Applies the
   * discount as a negative DISCOUNT InvoiceLineItem, computed against the
   * invoice's live totalAmount, then recomputes the invoice's balance/status
   * in the same transaction — same shape as
   * PaymentController.approvePayment, minus the Receipt/queue
   * steps (a discount produces no Payment).
   */
  async approve(id: string, reviewerUserId: string) {
    const discountRequest = await this.prisma.discountRequest.findUniqueOrThrow({
      where: { id },
      include: {
        invoice: { include: { lineItems: true, payments: true, student: { include: { user: true } } } },
        requestedByStaff: true,
        feeStructure: true,
      },
    });
    if (discountRequest.status !== DiscountRequestStatus.PENDING) {
      throw new BadRequestException("Only a PENDING discount request can be approved");
    }

    const invoice = discountRequest.invoice;
    const reviewedAt = new Date();

    const rawAmount =
      discountRequest.type === DiscountRequestType.PERCENTAGE
        ? (Number(discountRequest.value) / 100) * Number(invoice.totalAmount)
        : Number(discountRequest.value);
    const discountLineAmount = -Math.round(rawAmount * 100) / 100;
    const description = discountLineDescription(discountRequest);

    const result = await this.prisma.$transaction(async (tx) => {
      const updatedDiscountRequest = await tx.discountRequest.update({
        where: { id },
        data: { status: DiscountRequestStatus.APPROVED, reviewedByUserId: reviewerUserId, reviewedAt },
      });

      // feeStructureId set here too (deviating from the usual "null for
      // DISCOUNT" convention) only for a fee-waiver line — it's what
      // bulkRaiseFeeWaiver's duplicate check queries against, and lets the
      // invoice UI attribute the waiver to the right fee.
      await tx.invoiceLineItem.create({
        data: {
          invoiceId: invoice.id,
          type: "DISCOUNT",
          amount: discountLineAmount,
          description,
          feeStructureId: discountRequest.feeStructureId,
          discountRequestId: discountRequest.id,
        },
      });

      const discountAmounts = [...invoice.lineItems.filter((li) => li.type === "DISCOUNT").map((li) => Number(li.amount)), discountLineAmount];
      const successfulPaymentAmounts = invoice.payments.filter((p) => p.status === "SUCCESSFUL").map((p) => Number(p.amount));
      const outstandingBalance = computeOutstandingBalance(Number(invoice.totalAmount), discountAmounts, successfulPaymentAmounts);
      const paidTotal = successfulPaymentAmounts.reduce((sum, amount) => sum + amount, 0);
      const status = computeInvoiceStatus(outstandingBalance, paidTotal, invoice.dueDate, reviewedAt);

      await tx.invoice.update({ where: { id: invoice.id }, data: { status } });

      return { discountRequest: updatedDiscountRequest, invoiceStatus: status, outstandingBalance };
    });

    if (discountRequest.requestedByStaff) {
      const studentName = formatPersonName(invoice.student.user);
      await this.notifySafely(discountRequest.requestedByStaff.userId, "DISCOUNT_REQUEST_APPROVED", { studentName });
    }

    return result;
  }

  /** PRD FR7.8: Super-Admin only (enforced in the controller). No invoice/line-item change — a rejected request never counted toward the balance. */
  async reject(id: string, reviewerUserId: string, rejectionReason: string) {
    const discountRequest = await this.prisma.discountRequest.findUniqueOrThrow({
      where: { id },
      include: { invoice: { include: { student: { include: { user: true } } } }, requestedByStaff: true },
    });
    if (discountRequest.status !== DiscountRequestStatus.PENDING) {
      throw new BadRequestException("Only a PENDING discount request can be rejected");
    }

    const updated = await this.prisma.discountRequest.update({
      where: { id },
      data: { status: DiscountRequestStatus.REJECTED, reviewedByUserId: reviewerUserId, reviewedAt: new Date(), rejectionReason },
    });

    if (discountRequest.requestedByStaff) {
      const studentName = formatPersonName(discountRequest.invoice.student.user);
      await this.notifySafely(discountRequest.requestedByStaff.userId, "DISCOUNT_REQUEST_REJECTED", {
        studentName,
        reason: rejectionReason,
      });
    }

    return updated;
  }

  /**
   * Super-Admin only (enforced in the controller). Undoes an APPROVED
   * discount: removes the DISCOUNT line item approve() created and
   * recomputes the invoice's status, in one transaction — so the invoice
   * owes exactly what it would have without the discount (a PAID invoice
   * can fall back to PARTIAL/UNPAID/OVERDUE). The request row stays, marked
   * REVERSED with who/when/why, as the record of what was granted and
   * withdrawn (same "keep the row, mark it" shape as
   * PaymentService.reversePayment). Being REVERSED, it no longer blocks
   * bulkRaiseFeeWaiver's duplicate check, so the fee can be waived again.
   */
  async reverse(id: string, reviewerUserId: string, reason: string) {
    const discountRequest = await this.prisma.discountRequest.findUniqueOrThrow({
      where: { id },
      include: {
        invoice: { include: { lineItems: true, payments: true, student: { include: { user: true } } } },
        requestedByStaff: true,
        feeStructure: true,
        invoiceLineItem: true,
      },
    });
    if (discountRequest.status !== DiscountRequestStatus.APPROVED) {
      throw new BadRequestException("Only an APPROVED discount request can be reversed");
    }

    const invoice = discountRequest.invoice;
    const line = discountRequest.invoiceLineItem ?? this.findLegacyDiscountLine(discountRequest, invoice);
    if (!line) {
      throw new BadRequestException(
        "Couldn't identify this discount's line on the invoice with certainty, so it can't be reversed automatically",
      );
    }

    const reversedAt = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      // Conditional on still being APPROVED so two concurrent reversals
      // can't both remove a line.
      const { count } = await tx.discountRequest.updateMany({
        where: { id, status: DiscountRequestStatus.APPROVED },
        data: { status: DiscountRequestStatus.REVERSED, reversedByUserId: reviewerUserId, reversedAt, reversalReason: reason },
      });
      if (count === 0) {
        throw new BadRequestException("This discount request has already been reversed");
      }

      await tx.invoiceLineItem.delete({ where: { id: line.id } });

      const discountAmounts = invoice.lineItems.filter((li) => li.type === "DISCOUNT" && li.id !== line.id).map((li) => Number(li.amount));
      const successfulPaymentAmounts = invoice.payments.filter((p) => p.status === "SUCCESSFUL").map((p) => Number(p.amount));
      const outstandingBalance = computeOutstandingBalance(Number(invoice.totalAmount), discountAmounts, successfulPaymentAmounts);
      const paidTotal = successfulPaymentAmounts.reduce((sum, amount) => sum + amount, 0);
      const status = computeInvoiceStatus(outstandingBalance, paidTotal, invoice.dueDate, reversedAt);

      await tx.invoice.update({ where: { id: invoice.id }, data: { status } });

      const updatedDiscountRequest = await tx.discountRequest.findUniqueOrThrow({ where: { id } });
      return { discountRequest: updatedDiscountRequest, invoiceStatus: status, outstandingBalance };
    });

    if (discountRequest.requestedByStaff) {
      const studentName = formatPersonName(invoice.student.user);
      await this.notifySafely(discountRequest.requestedByStaff.userId, "DISCOUNT_REQUEST_REVERSED", { studentName, reason });
    }

    return result;
  }

  /**
   * For a request approved before InvoiceLineItem.discountRequestId existed:
   * find its DISCOUNT line by the exact description approve() wrote AND the
   * amount it applied. The description alone isn't enough — a FIXED_AMOUNT
   * description ("Fixed discount — <reason>") doesn't include the amount, so
   * two fixed discounts with the same reason are indistinguishable by it
   * (a description-only match once reversed the wrong one). Candidates must
   * also be unlinked (a linked line belongs to some other request). Only
   * lines identical in both description and amount are interchangeable;
   * anything else returns null and the caller refuses rather than guessing.
   * A PERCENTAGE amount is re-derived from the invoice's current total, so
   * if that total changed since approval (a SUPPLEMENTARY invoice grows with
   * each opt-in) nothing matches and it's refused too.
   */
  private findLegacyDiscountLine(
    discountRequest: {
      type: DiscountRequestType;
      value: Prisma.Decimal;
      reason: string;
      feeStructureId: string | null;
      feeStructure: { name: string } | null;
    },
    invoice: { totalAmount: Prisma.Decimal; lineItems: InvoiceLineItem[] },
  ): InvoiceLineItem | null {
    const rawAmount =
      discountRequest.type === DiscountRequestType.PERCENTAGE
        ? (Number(discountRequest.value) / 100) * Number(invoice.totalAmount)
        : Number(discountRequest.value);
    const expectedAmount = -Math.round(rawAmount * 100) / 100;
    const description = discountLineDescription(discountRequest);

    const candidates = invoice.lineItems.filter(
      (li) =>
        li.type === "DISCOUNT" &&
        li.discountRequestId === null &&
        li.feeStructureId === discountRequest.feeStructureId &&
        li.description === description &&
        Math.abs(Number(li.amount) - expectedAmount) < 0.005,
    );
    return candidates[0] ?? null;
  }

  async findAllForUser(
    user: RequestUser,
    ability: AppAbility,
    filters: { invoiceId?: string; studentId?: string; status?: DiscountRequestStatus; skip?: number; take?: number } = {},
  ) {
    if (!ability.can("manage", "DiscountRequest")) {
      return filters.take !== undefined ? { data: [], total: 0 } : [];
    }

    const where: Prisma.DiscountRequestWhereInput = {
      AND: [
        filters.invoiceId ? { invoiceId: filters.invoiceId } : {},
        filters.studentId ? { invoice: { studentId: filters.studentId } } : {},
        filters.status ? { status: filters.status } : {},
      ],
    };

    if (filters.take === undefined) {
      return this.prisma.discountRequest.findMany({ where, include: DISCOUNT_REQUEST_DETAIL_INCLUDE, orderBy: { createdAt: "desc" } });
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.discountRequest.findMany({
        where,
        include: DISCOUNT_REQUEST_DETAIL_INCLUDE,
        orderBy: { createdAt: "desc" },
        skip: filters.skip,
        take: filters.take,
      }),
      this.prisma.discountRequest.count({ where }),
    ]);
    return { data, total };
  }

  async findOneForUser(id: string, ability: AppAbility) {
    if (!ability.can("manage", "DiscountRequest")) {
      throw new ForbiddenException("Insufficient permissions to view this discount request");
    }
    return this.prisma.discountRequest.findUniqueOrThrow({ where: { id }, include: DISCOUNT_REQUEST_DETAIL_INCLUDE });
  }
}

@Controller("discount-requests")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class DiscountRequestController {
  constructor(
    private readonly service: DiscountRequestService,
    private readonly abilityFactory: AbilityFactory,
  ) {}

  @Post()
  @CheckPolicies((ability) => ability.can("manage", "DiscountRequest"))
  @Audited("DiscountRequest", "discountRequest")
  raise(@Body() dto: RaiseDiscountRequestDto, @CurrentUser() user: RequestUser) {
    return this.service.raise(dto, user);
  }

  // No model given — bulk write across many students, response is a
  // {requested, skipped} summary rather than a single entity to snapshot,
  // same shape as InvoiceController.generate().
  @Post("bulk-waive-fee")
  @CheckPolicies((ability) => ability.can("manage", "DiscountRequest"))
  @Audited("DiscountRequest")
  bulkWaiveFee(@Body() dto: BulkWaiveFeeDto, @CurrentUser() user: RequestUser) {
    return this.service.bulkRaiseFeeWaiver(dto, user);
  }

  /** The raiser's own edit of a still-PENDING request — see DiscountRequestService.update. */
  @Patch(":id")
  @CheckPolicies((ability) => ability.can("manage", "DiscountRequest"))
  @Audited("DiscountRequest", "discountRequest")
  update(@Param("id") id: string, @Body() dto: UpdateDiscountRequestDto, @CurrentUser() user: RequestUser) {
    return this.service.update(id, dto, user);
  }

  /** Super-Admin-only carve-out — same manual role-check pattern as PaymentController.approvePayment (Bursar's own "manage DiscountRequest" grant would otherwise satisfy any CASL check on this same subject). */
  @Patch(":id/approve")
  @Audited("DiscountRequest", "discountRequest")
  approve(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    if (!user.roles.includes("SUPER_ADMIN")) {
      throw new ForbiddenException("Only the Super-Admin can approve a discount request");
    }
    return this.service.approve(id, user.id);
  }

  /** Super-Admin-only carve-out — see approve()'s comment. */
  @Patch(":id/reject")
  @Audited("DiscountRequest", "discountRequest")
  reject(@Param("id") id: string, @Body() dto: RejectDiscountRequestDto, @CurrentUser() user: RequestUser) {
    if (!user.roles.includes("SUPER_ADMIN")) {
      throw new ForbiddenException("Only the Super-Admin can reject a discount request");
    }
    return this.service.reject(id, user.id, dto.rejectionReason);
  }

  /** Super-Admin-only carve-out — see approve()'s comment. */
  @Patch(":id/reverse")
  @Audited("DiscountRequest", "discountRequest")
  reverse(@Param("id") id: string, @Body() dto: ReverseDiscountRequestDto, @CurrentUser() user: RequestUser) {
    if (!user.roles.includes("SUPER_ADMIN")) {
      throw new ForbiddenException("Only the Super-Admin can reverse a discount");
    }
    return this.service.reverse(id, user.id, dto.reason);
  }

  @Get()
  @CheckPolicies((ability) => ability.can("read", "DiscountRequest"))
  findAll(
    @CurrentUser() user: RequestUser,
    @Query("invoiceId") invoiceId?: string,
    @Query("studentId") studentId?: string,
    @Query("status") status?: DiscountRequestStatus,
    @Query("skip") skip?: string,
    @Query("take") take?: string,
  ) {
    const ability = this.abilityFactory.createForUser(user);
    return this.service.findAllForUser(user, ability, {
      invoiceId,
      studentId,
      status,
      skip: skip === undefined ? undefined : Number(skip),
      take: take === undefined ? undefined : Number(take),
    });
  }

  @Get(":id")
  @CheckPolicies((ability) => ability.can("read", "DiscountRequest"))
  findOne(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    const ability = this.abilityFactory.createForUser(user);
    return this.service.findOneForUser(id, ability);
  }
}
