import { DiscountRequestService } from "./discount-request";
import { AbilityFactory } from "../casl/ability.factory";
import type { RequestUser } from "../auth/jwt.strategy";

const abilityFactory = new AbilityFactory();

const BURSAR: RequestUser = { id: "bursar-1", roles: ["STAFF"], assignmentTypes: ["BURSAR"] };
const SUPER_ADMIN: RequestUser = { id: "super-1", roles: ["SUPER_ADMIN"], assignmentTypes: [] };

const FUTURE_DUE_DATE = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

function buildInvoice(
  overrides: Partial<{
    totalAmount: number;
    lineItems: unknown[];
    payments: unknown[];
  }> = {},
) {
  return {
    id: "invoice-1",
    totalAmount: 5000,
    dueDate: FUTURE_DUE_DATE,
    lineItems: [],
    payments: [],
    student: { user: { firstName: "Ada", lastName: "Lovelace" } },
    ...overrides,
  };
}

function buildPrismaMock() {
  const tx = {
    discountRequest: { update: jest.fn().mockResolvedValue({ id: "discount-request-1", status: "APPROVED" }) },
    invoiceLineItem: { create: jest.fn().mockResolvedValue({}) },
    invoice: { update: jest.fn().mockResolvedValue({}) },
  };
  return {
    invoice: { findUniqueOrThrow: jest.fn().mockResolvedValue(buildInvoice()), update: jest.fn().mockResolvedValue({}) },
    staffProfile: { findUnique: jest.fn().mockResolvedValue(null) },
    discountRequest: {
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({ id: "discount-request-1" }),
      update: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn((arg: unknown) => {
      if (typeof arg === "function") return (arg as (tx: typeof tx) => unknown)(tx);
      return Promise.all(arg as Promise<unknown>[]);
    }),
    __tx: tx,
  };
}

function buildService(prisma: ReturnType<typeof buildPrismaMock>) {
  const notifications = { notify: jest.fn() };
  return { service: new DiscountRequestService(prisma as never, notifications as never), notifications };
}

describe("DiscountRequestService.raise (PRD FR7.8)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: DiscountRequestService;

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = buildService(prisma).service;
  });

  it("creates a PENDING discount request without touching the invoice", async () => {
    await service.raise({ invoiceId: "invoice-1", type: "PERCENTAGE", value: 10, reason: "Sibling discount" } as never, BURSAR);

    expect(prisma.discountRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ invoiceId: "invoice-1", type: "PERCENTAGE", value: 10, reason: "Sibling discount", status: "PENDING" }),
      }),
    );
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });

  it("resolves requestedByStaffId from the caller's own StaffProfile", async () => {
    prisma.staffProfile.findUnique.mockResolvedValue({ id: "staff-1" });

    await service.raise({ invoiceId: "invoice-1", type: "FIXED_AMOUNT", value: 500, reason: "Hardship" } as never, BURSAR);

    expect(prisma.discountRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ requestedByStaffId: "staff-1" }) }),
    );
  });

  it("rejects raising against an invoice with no outstanding balance", async () => {
    prisma.invoice.findUniqueOrThrow.mockResolvedValue(
      buildInvoice({ payments: [{ status: "SUCCESSFUL", amount: 5000 }] }),
    );

    await expect(
      service.raise({ invoiceId: "invoice-1", type: "PERCENTAGE", value: 10, reason: "Sibling discount" } as never, BURSAR),
    ).rejects.toThrow(/outstanding balance/);
    expect(prisma.discountRequest.create).not.toHaveBeenCalled();
  });

  it("rejects a PERCENTAGE value greater than 100", async () => {
    await expect(
      service.raise({ invoiceId: "invoice-1", type: "PERCENTAGE", value: 150, reason: "Too generous" } as never, BURSAR),
    ).rejects.toThrow(/cannot exceed 100/);
    expect(prisma.discountRequest.create).not.toHaveBeenCalled();
  });
});

describe("DiscountRequestService.approve / reject (PRD FR7.8)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: DiscountRequestService;
  let notifications: { notify: jest.Mock };

  function buildPendingDiscountRequest(overrides: Record<string, unknown> = {}) {
    return {
      id: "discount-request-1",
      status: "PENDING",
      type: "PERCENTAGE",
      value: 10,
      reason: "Sibling discount",
      invoice: buildInvoice({ totalAmount: 5000 }),
      requestedByStaff: { userId: "bursar-user-1" },
      ...overrides,
    };
  }

  beforeEach(() => {
    prisma = buildPrismaMock();
    ({ service, notifications } = buildService(prisma));
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(buildPendingDiscountRequest());
  });

  it("approves a PERCENTAGE request: creates a correctly-signed negative line item and recomputes the invoice", async () => {
    const result = await service.approve("discount-request-1", "super-1");

    expect(prisma.__tx.discountRequest.update).toHaveBeenCalledWith({
      where: { id: "discount-request-1" },
      data: expect.objectContaining({ status: "APPROVED", reviewedByUserId: "super-1" }),
    });
    expect(prisma.__tx.invoiceLineItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ invoiceId: "invoice-1", type: "DISCOUNT", amount: -500, discountRequestId: "discount-request-1" }),
    });
    expect(prisma.__tx.invoice.update).toHaveBeenCalledWith({ where: { id: "invoice-1" }, data: { status: "UNPAID" } });
    expect(result.outstandingBalance).toBe(4500);
    expect(notifications.notify).toHaveBeenCalledWith("bursar-user-1", "DISCOUNT_REQUEST_APPROVED", {
      studentName: "LOVELACE ADA",
    });
  });

  it("approves a FIXED_AMOUNT request using the raw value", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(
      buildPendingDiscountRequest({ type: "FIXED_AMOUNT", value: 750 }),
    );

    const result = await service.approve("discount-request-1", "super-1");

    expect(prisma.__tx.invoiceLineItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: -750 }),
    });
    expect(result.outstandingBalance).toBe(4250);
  });

  it("rejects approving a discount request that isn't PENDING", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(buildPendingDiscountRequest({ status: "APPROVED" }));

    await expect(service.approve("discount-request-1", "super-1")).rejects.toThrow(/PENDING/);
    expect(prisma.__tx.discountRequest.update).not.toHaveBeenCalled();
  });

  it("skips notifying when the request was raised without a StaffProfile (override)", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(buildPendingDiscountRequest({ requestedByStaff: null }));

    await service.approve("discount-request-1", "super-1");

    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it("a notify() failure doesn't propagate out of approve()", async () => {
    notifications.notify.mockRejectedValue(new Error("notify down"));

    await expect(service.approve("discount-request-1", "super-1")).resolves.toBeDefined();
  });

  it("rejects a PENDING discount request with the given reason, leaving the invoice untouched", async () => {
    const result = await service.reject("discount-request-1", "super-1", "Not eligible");

    expect(prisma.discountRequest.update).toHaveBeenCalledWith({
      where: { id: "discount-request-1" },
      data: expect.objectContaining({ status: "REJECTED", reviewedByUserId: "super-1", rejectionReason: "Not eligible" }),
    });
    expect(prisma.__tx.invoice.update).not.toHaveBeenCalled();
    expect(result).toBeDefined();
    expect(notifications.notify).toHaveBeenCalledWith("bursar-user-1", "DISCOUNT_REQUEST_REJECTED", {
      studentName: "LOVELACE ADA",
      reason: "Not eligible",
    });
  });

  it("rejects re-rejecting a discount request that isn't PENDING", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(buildPendingDiscountRequest({ status: "REJECTED" }));

    await expect(service.reject("discount-request-1", "super-1", "reason")).rejects.toThrow(/PENDING/);
    expect(prisma.discountRequest.update).not.toHaveBeenCalled();
  });
});

describe("DiscountRequestService.findAllForUser (CASL scoping)", () => {
  it("returns an empty result for a user without a manage grant", async () => {
    const prisma = buildPrismaMock();
    const { service } = buildService(prisma);
    const ability = abilityFactory.createForUser({ id: "admin-1", roles: ["ADMIN"], assignmentTypes: [] });

    const result = await service.findAllForUser({ id: "admin-1", roles: ["ADMIN"], assignmentTypes: [] }, ability);

    expect(result).toEqual([]);
    expect(prisma.discountRequest.findMany).not.toHaveBeenCalled();
  });

  it("returns results for a Bursar/Super-Admin", async () => {
    const prisma = buildPrismaMock();
    const { service } = buildService(prisma);
    const ability = abilityFactory.createForUser(SUPER_ADMIN);

    await service.findAllForUser(SUPER_ADMIN, ability);

    expect(prisma.discountRequest.findMany).toHaveBeenCalled();
  });
});

describe("DiscountRequestService.update (Bursar edits a request before Super-Admin review)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: DiscountRequestService;
  let updateMany: jest.Mock;

  const pending = (overrides: Record<string, unknown> = {}) => ({
    id: "discount-request-1",
    type: "PERCENTAGE",
    value: 10,
    reason: "Sibling discount",
    status: "PENDING",
    feeStructureId: null,
    requestedByStaffId: "staff-1",
    ...overrides,
  });

  beforeEach(() => {
    prisma = buildPrismaMock();
    prisma.staffProfile.findUnique.mockResolvedValue({ id: "staff-1" });
    updateMany = jest.fn().mockResolvedValue({ count: 1 });
    (prisma.discountRequest as Record<string, jest.Mock>).updateMany = updateMany;
    service = buildService(prisma).service;
  });

  it("updates type/value/reason, conditional on the request still being PENDING", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(pending());

    await service.update("discount-request-1", { type: "FIXED_AMOUNT", value: 1500, reason: "Staff child" } as never, BURSAR);

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "discount-request-1", status: "PENDING" },
      data: { type: "FIXED_AMOUNT", value: 1500, reason: "Staff child" },
    });
  });

  it("re-checks the 100% cap against the merged type/value", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(pending({ type: "FIXED_AMOUNT", value: 1500 }));

    await expect(service.update("discount-request-1", { type: "PERCENTAGE" } as never, BURSAR)).rejects.toThrow(/cannot exceed 100/);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each(["APPROVED", "REJECTED"])("refuses a %s request", async (status) => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(pending({ status }));

    await expect(service.update("discount-request-1", { reason: "x" } as never, BURSAR)).rejects.toThrow(/Only a PENDING/);
  });

  it("lets a fee waiver's reason change but not its amount", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(pending({ type: "FIXED_AMOUNT", value: 2000, feeStructureId: "fs-1" }));

    await expect(service.update("discount-request-1", { value: 500 } as never, BURSAR)).rejects.toThrow(/fee waiver/);

    await service.update("discount-request-1", { reason: "Opted out of party" } as never, BURSAR);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "discount-request-1", status: "PENDING" },
      data: { reason: "Opted out of party" },
    });
  });

  it("refuses a Bursar who didn't raise it", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(pending({ requestedByStaffId: "staff-2" }));

    await expect(service.update("discount-request-1", { reason: "x" } as never, BURSAR)).rejects.toThrow(/Only the person who raised/);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("lets the Super-Admin edit a request they raised with no StaffProfile (null requester)", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(pending({ requestedByStaffId: null }));

    await service.update("discount-request-1", { reason: "x" } as never, SUPER_ADMIN);

    expect(updateMany).toHaveBeenCalled();
  });

  it("refuses when the Super-Admin reviewed it between the read and the write", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(pending());
    updateMany.mockResolvedValue({ count: 0 });

    await expect(service.update("discount-request-1", { reason: "x" } as never, BURSAR)).rejects.toThrow(/already been reviewed/);
  });
});

describe("DiscountRequestService.reverse (Super-Admin undoes an approved discount)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: DiscountRequestService;
  let notifications: { notify: jest.Mock };
  let tx: Record<string, Record<string, jest.Mock>>;

  const DISCOUNT_LINE = { id: "line-discount", type: "DISCOUNT", amount: -500, description: "10% discount — Sibling discount", feeStructureId: null, discountRequestId: "discount-request-1" };
  const FEE_LINE = { id: "line-fee", type: "FEE", amount: 5000, description: "Tuition", feeStructureId: "fs-1", discountRequestId: null };

  const approved = (overrides: Record<string, unknown> = {}) => ({
    id: "discount-request-1",
    type: "PERCENTAGE",
    value: 10,
    reason: "Sibling discount",
    status: "APPROVED",
    feeStructureId: null,
    feeStructure: null,
    requestedByStaff: { userId: "bursar-user-1" },
    invoiceLineItem: DISCOUNT_LINE,
    invoice: buildInvoice({ lineItems: [FEE_LINE, DISCOUNT_LINE], payments: [{ status: "SUCCESSFUL", amount: 4500 }] }),
    ...overrides,
  });

  beforeEach(() => {
    prisma = buildPrismaMock();
    ({ service, notifications } = buildService(prisma) as { service: DiscountRequestService; notifications: { notify: jest.Mock } });
    tx = prisma.__tx as unknown as Record<string, Record<string, jest.Mock>>;
    tx.discountRequest!.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    tx.discountRequest!.findUniqueOrThrow = jest.fn().mockResolvedValue({ id: "discount-request-1", status: "REVERSED" });
    tx.invoiceLineItem!.delete = jest.fn().mockResolvedValue({});
  });

  it("marks it REVERSED, removes its discount line and recomputes the invoice (a PAID invoice drops to PARTIAL)", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(approved());

    const result = await service.reverse("discount-request-1", "super-1", "Granted in error");

    expect(tx.discountRequest!.updateMany).toHaveBeenCalledWith({
      where: { id: "discount-request-1", status: "APPROVED" },
      data: expect.objectContaining({ status: "REVERSED", reversedByUserId: "super-1", reversalReason: "Granted in error" }),
    });
    expect(tx.invoiceLineItem!.delete).toHaveBeenCalledWith({ where: { id: "line-discount" } });
    expect(tx.invoice!.update).toHaveBeenCalledWith({ where: { id: "invoice-1" }, data: { status: "PARTIAL" } });
    expect(result.outstandingBalance).toBe(500);
    expect(notifications.notify).toHaveBeenCalledWith("bursar-user-1", "DISCOUNT_REQUEST_REVERSED", {
      studentName: expect.any(String),
      reason: "Granted in error",
    });
  });

  it("finds the line of a request approved before the line link existed, by its description", async () => {
    const legacyLine = { ...DISCOUNT_LINE, id: "line-legacy", discountRequestId: null };
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(
      approved({ invoiceLineItem: null, invoice: buildInvoice({ lineItems: [FEE_LINE, legacyLine], payments: [] }) }),
    );

    await service.reverse("discount-request-1", "super-1", "Granted in error");

    expect(tx.invoiceLineItem!.delete).toHaveBeenCalledWith({ where: { id: "line-legacy" } });
  });

  it("never removes a same-description legacy line with a different amount (fixed discounts with the same reason)", async () => {
    const fixed = { type: "FIXED_AMOUNT", value: 67500, reason: "Sibling discount" };
    const otherLine = { id: "line-25k", type: "DISCOUNT", amount: -25000, description: "Fixed discount — Sibling discount", feeStructureId: null, discountRequestId: null };
    const ownLine = { id: "line-67k", type: "DISCOUNT", amount: -67500, description: "Fixed discount — Sibling discount", feeStructureId: null, discountRequestId: null };
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(
      approved({ ...fixed, invoiceLineItem: null, invoice: buildInvoice({ totalAmount: 200000, lineItems: [FEE_LINE, otherLine, ownLine], payments: [] }) }),
    );

    await service.reverse("discount-request-1", "super-1", "Granted in error");

    expect(tx.invoiceLineItem!.delete).toHaveBeenCalledWith({ where: { id: "line-67k" } });
  });

  it("refuses a legacy request whose description matches but whose amount doesn't", async () => {
    const line = { id: "line-25k", type: "DISCOUNT", amount: -25000, description: "Fixed discount — Sibling discount", feeStructureId: null, discountRequestId: null };
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(
      approved({ type: "FIXED_AMOUNT", value: 67500, invoiceLineItem: null, invoice: buildInvoice({ lineItems: [FEE_LINE, line], payments: [] }) }),
    );

    await expect(service.reverse("discount-request-1", "super-1", "x")).rejects.toThrow(/Couldn't identify/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses when no matching line can be found", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(approved({ invoiceLineItem: null, invoice: buildInvoice({ lineItems: [FEE_LINE] }) }));

    await expect(service.reverse("discount-request-1", "super-1", "x")).rejects.toThrow(/Couldn't identify/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(["PENDING", "REJECTED", "REVERSED"])("refuses a %s request", async (status) => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(approved({ status }));

    await expect(service.reverse("discount-request-1", "super-1", "x")).rejects.toThrow(/Only an APPROVED/);
  });

  it("refuses a concurrent second reversal without removing the line", async () => {
    prisma.discountRequest.findUniqueOrThrow.mockResolvedValue(approved());
    tx.discountRequest!.updateMany!.mockResolvedValue({ count: 0 });

    await expect(service.reverse("discount-request-1", "super-1", "x")).rejects.toThrow(/already been reversed/);
    expect(tx.invoiceLineItem!.delete).not.toHaveBeenCalled();
  });
});
