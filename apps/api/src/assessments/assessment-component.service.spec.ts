import { AssessmentComponentStatus } from "@prisma/client";
import { AssessmentComponentService } from "./assessment-component";

function buildPrismaMock() {
  return {
    assessmentComponent: {
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      delete: jest.fn(),
    },
    term: { findUniqueOrThrow: jest.fn() },
    termReportCard: { updateMany: jest.fn() },
  };
}

describe("AssessmentComponentService.assertStructureComplete (PRD §3.6)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: AssessmentComponentService;

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new AssessmentComponentService(prisma as never);
  });

  it("passes when the term/class level's components sum to exactly 100", async () => {
    prisma.assessmentComponent.findMany.mockResolvedValue([
      { maxScore: 20 },
      { maxScore: 20 },
      { maxScore: 60 },
    ]);

    await expect(service.assertStructureComplete("term-1", "level-1")).resolves.toBeUndefined();
  });

  it("rejects when the components sum to less than 100 (incomplete structure)", async () => {
    prisma.assessmentComponent.findMany.mockResolvedValue([{ maxScore: 20 }, { maxScore: 60 }]);

    await expect(service.assertStructureComplete("term-1", "level-1")).rejects.toThrow(/sum to 80/);
  });

  it("rejects when the components sum to more than 100", async () => {
    prisma.assessmentComponent.findMany.mockResolvedValue([{ maxScore: 60 }, { maxScore: 60 }]);

    await expect(service.assertStructureComplete("term-1", "level-1")).rejects.toThrow(/not 100/);
  });
});

describe("AssessmentComponentService.forceOpen (Admin override)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: AssessmentComponentService;

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new AssessmentComponentService(prisma as never);
  });

  it("opens the component when the structure is complete", async () => {
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      termId: "term-1",
      classLevelId: "level-1",
    });
    prisma.assessmentComponent.findMany.mockResolvedValue([
      { maxScore: 20 },
      { maxScore: 20 },
      { maxScore: 60 },
    ]);
    prisma.assessmentComponent.update.mockResolvedValue({ id: "comp-1", status: AssessmentComponentStatus.OPEN });

    const result = await service.forceOpen("comp-1");

    expect(result.status).toBe(AssessmentComponentStatus.OPEN);
    expect(prisma.assessmentComponent.update).toHaveBeenCalledWith({
      where: { id: "comp-1" },
      data: { status: AssessmentComponentStatus.OPEN },
    });
  });

  it("refuses to open the component when the structure is incomplete", async () => {
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      termId: "term-1",
      classLevelId: "level-1",
    });
    prisma.assessmentComponent.findMany.mockResolvedValue([{ maxScore: 20 }]);

    await expect(service.forceOpen("comp-1")).rejects.toThrow(/sum to 20/);
    expect(prisma.assessmentComponent.update).not.toHaveBeenCalled();
  });
});

describe("AssessmentComponentService.forcePublish (Admin override)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: AssessmentComponentService;

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new AssessmentComponentService(prisma as never);
  });

  it("publishes the class group's READY mid-term report cards when the MID_TERM component is force-published", async () => {
    const endDate = new Date("2025-12-18");
    prisma.assessmentComponent.update.mockResolvedValue({
      id: "comp-1",
      type: "MID_TERM",
      termId: "term-1",
      classLevelCategory: "SSS",
      status: AssessmentComponentStatus.PUBLISHED,
    });
    prisma.term.findUniqueOrThrow.mockResolvedValue({ id: "term-1", endDate });

    await service.forcePublish("comp-1");

    expect(prisma.termReportCard.updateMany).toHaveBeenCalledWith({
      where: {
        termId: "term-1",
        reportType: "MID_TERM",
        status: "READY",
        needsRegeneration: false,
        student: {
          currentClass: { classLevel: { category: "SSS" } },
          OR: [{ status: "ACTIVE" }, { inactiveSince: { gte: endDate } }],
        },
      },
      data: { status: "PUBLISHED", publishedAt: expect.any(Date) },
    });
  });

  it("leaves report cards alone when a non-MID_TERM component is force-published", async () => {
    prisma.assessmentComponent.update.mockResolvedValue({ id: "comp-2", type: "EXAM", termId: "term-1" });

    await service.forcePublish("comp-2");

    expect(prisma.termReportCard.updateMany).not.toHaveBeenCalled();
  });
});

describe("AssessmentComponentService date guard (dates must belong to the component's term)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: AssessmentComponentService;
  const term = { name: "2ND TERM", startDate: new Date("2027-01-11"), endDate: new Date("2027-04-16") };
  const base = { termId: "t2", classLevelCategory: "JSS" as never, type: "CA" as never, name: "1ST TEST", sequence: 1, maxScore: 10 };

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new AssessmentComponentService(prisma as never);
    prisma.term.findUniqueOrThrow.mockResolvedValue(term);
  });

  it("rejects creating a component with the previous term's dates", async () => {
    await expect(
      service.create(
        { ...base, inputOpensAt: new Date("2026-09-14T05:00:00Z"), inputClosesAt: new Date("2026-10-22T11:00:00Z"), publishAt: new Date("2026-12-17T07:00:00Z") },
        "user-1",
      ),
    ).rejects.toThrow(/before 2ND TERM starts/);
    expect(prisma.assessmentComponent.create).not.toHaveBeenCalled();
  });

  it("allows creating one with no dates (copied structure, dates set later)", async () => {
    await service.create(base, "user-1");
    expect(prisma.assessmentComponent.create).toHaveBeenCalled();
  });

  it("checks an update against the dates it leaves unchanged", async () => {
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      termId: "t2",
      inputOpensAt: new Date("2027-01-10T23:00:00Z"),
      inputClosesAt: new Date("2027-02-18T11:00:00Z"),
      publishAt: new Date("2027-04-15T11:00:00Z"),
    });
    await expect(service.update("c1", { inputClosesAt: new Date("2027-01-05T11:00:00Z") })).rejects.toThrow(/closes before it opens/);
    await service.update("c1", { inputClosesAt: new Date("2027-02-20T11:00:00Z") });
    expect(prisma.assessmentComponent.update).toHaveBeenCalledTimes(1);
  });

  it("lets an edit that changes no date through, even when the stored dates break the rules", async () => {
    const stale = {
      termId: "t2",
      inputOpensAt: new Date("2026-09-14T05:00:00Z"),
      inputClosesAt: new Date("2026-10-22T11:00:00Z"),
      publishAt: new Date("2026-12-17T07:00:00Z"),
    };
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue(stale);
    // The edit form resends every field, unchanged dates included.
    await service.update("c1", { name: "FIRST TEST", maxScore: 15, ...stale, inputOpensAt: new Date(stale.inputOpensAt) });
    expect(prisma.assessmentComponent.update).toHaveBeenCalledTimes(1);
    expect(prisma.term.findUniqueOrThrow).not.toHaveBeenCalled();
    await expect(service.update("c1", { publishAt: new Date("2026-12-18T07:00:00Z") })).rejects.toThrow(/before 2ND TERM starts/);
  });
});
