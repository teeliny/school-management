import { AssessmentComponentStatus, AssessmentComponentType, StaffStatus, TimetableApprovalStatus } from "@prisma/client";
import { copyAssessmentStructure, TermPreparationService } from "./term-preparation";

const term1 = { id: "t1", name: "1ST TERM", academicSessionId: "s1", startDate: new Date("2026-09-14"), endDate: new Date("2026-12-18"), isCurrent: false };
const term2 = { id: "t2", name: "2ND TERM", academicSessionId: "s1", startDate: new Date("2027-01-11"), endDate: new Date("2027-04-16"), isCurrent: true };

function buildPrismaMock() {
  return {
    term: { findUniqueOrThrow: jest.fn(), findFirst: jest.fn() },
    assessmentComponent: { findMany: jest.fn(), createMany: jest.fn() },
    timetableSlot: { count: jest.fn(), findMany: jest.fn(), createMany: jest.fn() },
    staffAssignment: { findMany: jest.fn() },
    classSubject: { findMany: jest.fn() },
    classSubjectTermStatus: { findMany: jest.fn() },
    classSubjectLevelStatus: { findMany: jest.fn() },
    studentSubjectEnrollment: { findMany: jest.fn() },
    schoolHoliday: { findMany: jest.fn() },
    schoolEvent: { findMany: jest.fn() },
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
  };
}

describe("copyAssessmentStructure", () => {
  it("copies only class groups the target has none for, as DRAFT with no dates", async () => {
    const tx = buildPrismaMock();
    const source = (category: string, sequence: number) => ({
      classLevelCategory: category,
      type: AssessmentComponentType.CA,
      name: `CA ${sequence}`,
      sequence,
      maxScore: 50,
      status: AssessmentComponentStatus.PUBLISHED,
      inputOpensAt: new Date("2026-09-14"),
      inputClosesAt: new Date("2026-10-22"),
      publishAt: new Date("2026-12-17"),
      createdByUserId: "author",
    });
    tx.assessmentComponent.findMany
      .mockResolvedValueOnce([source("NURSERY", 1), source("NURSERY", 2), source("JSS", 1)])
      .mockResolvedValueOnce([{ classLevelCategory: "JSS" }]);

    const result = await copyAssessmentStructure(tx as never, { fromTermId: "t1", toTermId: "t2", createdByUserId: "admin" });

    expect(result).toEqual({ created: 2, categories: ["NURSERY"], alreadyPresent: ["JSS"] });
    const rows = tx.assessmentComponent.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      termId: "t2",
      classLevelCategory: "NURSERY",
      type: AssessmentComponentType.CA,
      name: "CA 1",
      sequence: 1,
      maxScore: 50,
      status: AssessmentComponentStatus.DRAFT,
      createdByUserId: "admin",
    });
  });
});

describe("TermPreparationService.copyTimetable", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: TermPreparationService;

  const slot = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    classArmId: "arm-1",
    subjectId: "math",
    staffId: "staff-1",
    dayOfWeek: "MONDAY",
    startTime: "08:00",
    endTime: "08:40",
    venue: null,
    excludeFromStaffAvailability: false,
    generatedBy: "AI",
    approvalStatus: TimetableApprovalStatus.APPROVED,
    classArm: { name: "A", classLevelId: "jss1", classLevel: { name: "JSS 1", category: "JSS" } },
    subject: { name: "Mathematics", parentSubjectId: null, isGroup: false, isActive: true },
    staff: { status: StaffStatus.ACTIVE, user: { firstName: "Ada", lastName: "Obi" } },
    ...overrides,
  });

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new TermPreparationService(prisma as never, {} as never);
    prisma.term.findUniqueOrThrow.mockResolvedValue(term2);
    prisma.term.findFirst.mockResolvedValue(term1);
    prisma.timetableSlot.count.mockResolvedValue(0);
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma));
    prisma.staffAssignment.findMany.mockResolvedValue([
      { staffId: "staff-1", classArmId: "arm-1", subjectId: "math" },
      { staffId: "staff-1", classArmId: "arm-1", subjectId: "french" },
    ]);
    prisma.classSubject.findMany.mockResolvedValue([
      { id: "cs-math", classLevelCategory: "JSS", subjectId: "math" },
      { id: "cs-french", classLevelCategory: "JSS", subjectId: "french" },
    ]);
    prisma.classSubjectTermStatus.findMany.mockResolvedValue([{ classSubjectId: "cs-french", subjectId: "french" }]);
    prisma.classSubjectLevelStatus.findMany.mockResolvedValue([]);
  });

  it("copies valid slots as APPROVED by the acting user and reports the ones it leaves out", async () => {
    prisma.timetableSlot.findMany.mockResolvedValue([
      slot("ok"),
      slot("left", { staffId: "staff-2", staff: { status: StaffStatus.INACTIVE, user: { firstName: "Bola", lastName: "Ade" } } }),
      slot("reassigned", { classArmId: "arm-2", classArm: { name: "B", classLevelId: "jss1", classLevel: { name: "JSS 1", category: "JSS" } } }),
      slot("switched-off", { subjectId: "french", subject: { name: "French", parentSubjectId: null, isGroup: false, isActive: true } }),
    ]);

    const result = await service.copyTimetable("t2", "admin");

    const rows = prisma.timetableSlot.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      termId: "t2",
      academicSessionId: "s1",
      classArmId: "arm-1",
      subjectId: "math",
      approvalStatus: TimetableApprovalStatus.APPROVED,
      approvedByUserId: "admin",
    });
    expect(rows[0]).not.toHaveProperty("scheduleGenerationRequestId");
    expect(result.created).toBe(1);
    expect(result.skipped.map((s) => s.reason)).toEqual([
      "ADE BOLA is no longer active staff",
      "OBI ADA no longer teaches it to this class",
      "the subject is switched off for 2ND TERM",
    ]);
    expect(prisma.timetableSlot.findMany.mock.calls[0][0].where).toEqual({
      termId: "t1",
      approvalStatus: TimetableApprovalStatus.APPROVED,
    });
  });

  it("refuses when the term already has a timetable, re-checking under a per-term lock inside the transaction", async () => {
    prisma.timetableSlot.findMany.mockResolvedValue([slot("ok")]);
    prisma.timetableSlot.count.mockResolvedValue(12);
    await expect(service.copyTimetable("t2", "admin")).rejects.toThrow(/already has 12 timetable slots/);
    expect(prisma.timetableSlot.createMany).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw.mock.calls[0].slice(1)).toEqual(["timetable-copy:t2"]);
    expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(prisma.timetableSlot.count.mock.invocationCallOrder[0]!);
  });

  it("ignores REJECTED slots when deciding whether the term already has a timetable", async () => {
    prisma.timetableSlot.findMany.mockResolvedValue([slot("ok")]);
    await service.copyTimetable("t2", "admin");
    expect(prisma.timetableSlot.count.mock.calls[0][0].where).toEqual({
      termId: "t2",
      approvalStatus: { not: TimetableApprovalStatus.REJECTED },
    });
    expect(prisma.timetableSlot.createMany).toHaveBeenCalledTimes(1);
  });

  it("refuses to copy across sessions (class arms belong to a session)", async () => {
    prisma.term.findFirst.mockResolvedValue({ ...term1, academicSessionId: "s0" });
    await expect(service.copyTimetable("t2", "admin")).rejects.toThrow(/another academic session/);
  });
});

describe("TermPreparationService.carryForwardElectives", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let enrollments: { enrollMany: jest.Mock };
  let service: TermPreparationService;

  const enrollment = (studentId: string, subjectId: string, overrides: Record<string, unknown> = {}) => ({
    studentId,
    subjectId,
    classArmId: "sss2a",
    classArm: { classLevel: { category: "SSS" } },
    subject: { name: subjectId.toUpperCase() },
    student: { currentClassId: "sss2a", admissionNumber: `ADM-${studentId}`, user: { firstName: "Stu", lastName: studentId } },
    ...overrides,
  });

  beforeEach(() => {
    prisma = buildPrismaMock();
    enrollments = { enrollMany: jest.fn() };
    service = new TermPreparationService(prisma as never, enrollments as never);
    prisma.term.findUniqueOrThrow.mockResolvedValue(term2);
    prisma.term.findFirst.mockResolvedValue(term1);
    prisma.classSubject.findMany.mockResolvedValue([
      { classLevelCategory: "SSS", subjectId: "physics" },
      { classLevelCategory: "SSS", subjectId: "biology" },
      { classLevelCategory: "SSS", subjectId: "lit" },
    ]);
  });

  it("enrolls through enrollMany, never revives an existing (e.g. DROPPED) row, and reports what it can't carry", async () => {
    prisma.studentSubjectEnrollment.findMany
      .mockResolvedValueOnce([
        enrollment("a", "physics"),
        enrollment("a", "biology"),
        enrollment("a", "english"), // compulsory — not an elective, ignored
        enrollment("b", "biology"), // already in 2nd term (dropped there on purpose)
        enrollment("c", "lit", { student: { currentClassId: "sss2b", admissionNumber: "ADM-c", user: { firstName: "Stu", lastName: "c" } } }),
        enrollment("d", "lit"),
      ])
      .mockResolvedValueOnce([{ studentId: "b", subjectId: "biology" }]);
    enrollments.enrollMany
      .mockResolvedValueOnce({ enrolled: ["physics", "biology"], failed: [] })
      .mockResolvedValueOnce({ enrolled: [], failed: [{ subjectId: "lit", error: "Student's department does not match this subject's department" }] });

    const result = await service.carryForwardElectives("t2");

    expect(enrollments.enrollMany).toHaveBeenCalledTimes(2);
    expect(enrollments.enrollMany).toHaveBeenNthCalledWith(1, {
      studentId: "a",
      classArmId: "sss2a",
      academicSessionId: "s1",
      termId: "t2",
      subjectIds: ["physics", "biology"],
    });
    expect(result.created).toBe(2);
    expect(result.alreadyPresent).toBe(1);
    expect(result.skipped).toEqual([
      { label: "C STU (ADM-c) · LIT", reason: expect.stringMatching(/moved to another class/) },
      { label: "D STU (ADM-d) · LIT", reason: "Student's department does not match this subject's department" },
    ]);
  });

  it("refuses when there's no earlier term", async () => {
    prisma.term.findFirst.mockResolvedValue(null);
    await expect(service.carryForwardElectives("t2")).rejects.toThrow(/no earlier term/);
  });

  it("runs several students at once and reports a student whose enrollMany throws instead of failing the batch", async () => {
    const students = ["a", "b", "c", "d", "e", "f"];
    prisma.studentSubjectEnrollment.findMany
      .mockResolvedValueOnce(students.map((id) => enrollment(id, "physics")))
      .mockResolvedValueOnce([]);
    let inFlight = 0;
    let peak = 0;
    enrollments.enrollMany.mockImplementation(async ({ studentId }: { studentId: string }) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      if (studentId === "c") throw new Error("connection reset");
      return { enrolled: ["physics"], failed: [] };
    });

    const result = await service.carryForwardElectives("t2");

    expect(enrollments.enrollMany).toHaveBeenCalledTimes(6);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(result.created).toBe(5);
    expect(result.skipped).toEqual([{ label: "C STU (ADM-c) · PHYSICS", reason: "connection reset" }]);
  });
});

describe("TermPreparationService checklist items", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: TermPreparationService;
  type Items = {
    calendarItem(term: unknown): Promise<{ status: string; detail: string; issues: string[] }>;
    timetableItem(term: unknown, previous: unknown, sameSession: boolean): Promise<{ status: string; detail: string; action: string | null }>;
  };

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new TermPreparationService(prisma as never, {} as never);
    prisma.schoolEvent.findMany.mockResolvedValue([]);
  });

  it("finds holidays by date as well as by term, since a holiday's term is optional", async () => {
    prisma.schoolHoliday.findMany.mockResolvedValue([{ name: "Mid-term break", date: new Date("2027-02-22") }]);
    const result = await (service as unknown as Items).calendarItem(term2);
    expect(prisma.schoolHoliday.findMany.mock.calls[0][0].where).toEqual({
      OR: [{ termId: "t2" }, { date: { gte: term2.startDate, lte: term2.endDate } }],
    });
    expect(result.status).toBe("done");
  });

  it("doesn't count REJECTED slots as a timetable, and points pending ones at review instead of offering a copy", async () => {
    prisma.timetableSlot.count.mockResolvedValueOnce(0).mockResolvedValueOnce(40);
    const pending = await (service as unknown as Items).timetableItem(term2, term1, true);
    expect(prisma.timetableSlot.count.mock.calls[0][0].where).toEqual({ termId: "t2", approvalStatus: TimetableApprovalStatus.APPROVED });
    expect(pending).toMatchObject({ status: "todo", action: null });
    expect(pending.detail).toMatch(/40 generated slots awaiting review/);
  });
});
