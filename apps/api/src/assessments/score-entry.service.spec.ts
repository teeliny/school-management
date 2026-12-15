import { AssessmentComponentStatus, ClassLevelCategory } from "@prisma/client";
import { ScoreEntryService } from "./score-entry";
import type { RequestUser } from "../auth/jwt.strategy";
import type { CreateScoreEntryDto } from "./dto/score-entry.dto";

function buildPrismaMock() {
  return {
    staffProfile: { findUnique: jest.fn() },
    classArm: { findUniqueOrThrow: jest.fn() },
    assessmentComponent: { findUniqueOrThrow: jest.fn(), count: jest.fn().mockResolvedValue(1) },
    subject: { findUniqueOrThrow: jest.fn() },
    scoreEntry: { upsert: jest.fn(), findUnique: jest.fn() },
    studentSubjectEnrollment: { findFirst: jest.fn(), findMany: jest.fn() },
  };
}

function buildStaffAssignmentsMock() {
  return { findActiveAssignment: jest.fn() };
}

function buildClassSubjectTermStatusMock() {
  return { assertActiveForTerm: jest.fn() };
}

function buildClassSubjectLevelStatusMock() {
  return { assertActiveForClassLevel: jest.fn() };
}

const USER: RequestUser = { id: "user-1", roles: ["STAFF"], assignmentTypes: ["SUBJECT_TEACHER"] };
const ADMIN: RequestUser = { id: "admin-1", roles: ["ADMIN"], assignmentTypes: [] };

function buildDto(overrides: Partial<CreateScoreEntryDto> = {}): CreateScoreEntryDto {
  return {
    studentId: "student-1",
    subjectId: "subj-1",
    assessmentComponentId: "comp-1",
    classArmId: "arm-1",
    score: 15,
    ...overrides,
  };
}

describe("ScoreEntryService.enter (PRD §3.6/FR4.2)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let staffAssignments: ReturnType<typeof buildStaffAssignmentsMock>;
  let classSubjectTermStatus: ReturnType<typeof buildClassSubjectTermStatusMock>;
  let classSubjectLevelStatus: ReturnType<typeof buildClassSubjectLevelStatusMock>;
  let recomputeQueue: { add: jest.Mock };
  let service: ScoreEntryService;

  beforeEach(() => {
    prisma = buildPrismaMock();
    recomputeQueue = { add: jest.fn() };
    staffAssignments = buildStaffAssignmentsMock();
    classSubjectTermStatus = buildClassSubjectTermStatusMock();
    classSubjectLevelStatus = buildClassSubjectLevelStatusMock();
    service = new ScoreEntryService(
      prisma as never,
      staffAssignments as never,
      classSubjectTermStatus as never,
      classSubjectLevelStatus as never,
      recomputeQueue as never,
    );
    prisma.classArm.findUniqueOrThrow.mockResolvedValue({
      id: "arm-1",
      classLevelId: "level-1",
      classLevel: { category: ClassLevelCategory.JSS },
      academicSessionId: "session-1",
    });
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      termId: "term-1",
      status: AssessmentComponentStatus.OPEN,
    });
    prisma.subject.findUniqueOrThrow.mockResolvedValue({ id: "subj-1", isGroup: false, parentSubjectId: null });
    // Default: no existing row, i.e. this write is a first entry — tests
    // that want to exercise the "correction" path override this.
    prisma.scoreEntry.findUnique.mockResolvedValue(null);
    // Default: the student is actively enrolled — tests exercising the
    // enrollment gate itself override this.
    prisma.studentSubjectEnrollment.findFirst.mockResolvedValue({ id: "enrollment-1", subjectId: "subj-1" });
  });

  describe("after the class group's results are aggregated (every component closed)", () => {
    beforeEach(() => {
      prisma.assessmentComponent.count.mockResolvedValue(0);
      prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
        id: "comp-1",
        termId: "term-1",
        status: AssessmentComponentStatus.CLOSED,
        maxScore: 60,
      });
      prisma.staffProfile.findUnique.mockResolvedValue(null);
      prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });
    });

    it("queues a recompute of the enrolled subject (the group, for a child subject) when an override changes a score", async () => {
      prisma.subject.findUniqueOrThrow.mockResolvedValue({ id: "subj-child", isGroup: false, parentSubjectId: "subj-group" });
      prisma.studentSubjectEnrollment.findFirst.mockResolvedValue({ id: "enrollment-1", subjectId: "subj-group" });

      await service.enter(buildDto({ subjectId: "subj-child", score: 56 }), ADMIN, true);

      expect(recomputeQueue.add).toHaveBeenCalledWith("recompute", {
        studentId: "student-1",
        subjectId: "subj-group",
        classArmId: "arm-1",
        termId: "term-1",
        reason: "Score changed after results were computed",
      });
    });

    it("doesn't queue one when the score is unchanged", async () => {
      prisma.scoreEntry.findUnique.mockResolvedValue({ id: "score-1", score: "56.00" });

      await service.enter(buildDto({ score: 56 }), ADMIN, true);

      expect(recomputeQueue.add).not.toHaveBeenCalled();
    });
  });

  it("doesn't queue a recompute while a component is still open (the closing aggregation covers it)", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto(), USER, false);

    expect(recomputeQueue.add).not.toHaveBeenCalled();
  });

  it("allows the assigned subject teacher to score while the component is OPEN", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto(), USER, false);

    expect(prisma.scoreEntry.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ enteredByStaffId: "staff-1", score: 15 }),
      }),
    );
  });

  it("rejects a teacher with no active assignment for this subject/class", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue(null);

    await expect(service.enter(buildDto(), USER, false)).rejects.toThrow(/not the assigned subject teacher/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("rejects the assigned teacher when the component is not OPEN", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      status: AssessmentComponentStatus.CLOSED,
    });

    await expect(service.enter(buildDto(), USER, false)).rejects.toThrow(/not open/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("allows an Admin override regardless of assignment or component status", async () => {
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      termId: "term-1",
      status: AssessmentComponentStatus.CLOSED,
    });
    prisma.staffProfile.findUnique.mockResolvedValue(null);
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto(), USER, true);

    expect(staffAssignments.findActiveAssignment).not.toHaveBeenCalled();
    expect(prisma.scoreEntry.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ enteredByStaffId: null }),
      }),
    );
  });

  it("checks the class-subject's per-term status before writing, for both regular and override entry", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto(), USER, false);

    expect(classSubjectTermStatus.assertActiveForTerm).toHaveBeenCalledWith({
      subjectId: "subj-1",
      classLevelCategory: ClassLevelCategory.JSS,
      termId: "term-1",
    });
  });

  it("blocks score entry — even as an Admin override — when the subject is disabled for this class+term", async () => {
    classSubjectTermStatus.assertActiveForTerm.mockRejectedValue(new Error("disabled for this class for this term"));

    await expect(service.enter(buildDto(), USER, true)).rejects.toThrow(/disabled for this class for this term/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("checks the class-subject's per-class-level status before writing, for both regular and override entry", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto(), USER, false);

    expect(classSubjectLevelStatus.assertActiveForClassLevel).toHaveBeenCalledWith({
      subjectId: "subj-1",
      classLevelCategory: ClassLevelCategory.JSS,
      classLevelId: "level-1",
    });
  });

  it("blocks score entry — even as an Admin override — when the subject is disabled for this specific class level", async () => {
    classSubjectLevelStatus.assertActiveForClassLevel.mockRejectedValue(new Error("disabled for this class level"));

    await expect(service.enter(buildDto(), USER, true)).rejects.toThrow(/disabled for this class level/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("checks the student's active subject enrollment for this class arm/term before writing", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto(), USER, false);

    expect(prisma.studentSubjectEnrollment.findFirst).toHaveBeenCalledWith({
      where: {
        studentId: "student-1",
        subjectId: { in: ["subj-1"] },
        classArmId: "arm-1",
        termId: "term-1",
        status: "ACTIVE",
      },
    });
  });

  it("accepts the student's enrollment in the group as covering a child subject", async () => {
    prisma.subject.findUniqueOrThrow.mockResolvedValue({ id: "subj-1", isGroup: false, parentSubjectId: "group-1" });
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto(), USER, false);

    expect(prisma.studentSubjectEnrollment.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ subjectId: { in: ["subj-1", "group-1"] } }),
    });
  });

  it("blocks score entry — even as an Admin override — when the student has no active enrollment for this subject/term", async () => {
    prisma.studentSubjectEnrollment.findFirst.mockResolvedValue(null);

    await expect(service.enter(buildDto(), USER, true)).rejects.toThrow(/not actively enrolled/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("rejects score entry against a group subject for a regular teacher", async () => {
    prisma.subject.findUniqueOrThrow.mockResolvedValue({ id: "subj-1", isGroup: true });

    await expect(service.enter(buildDto(), USER, false)).rejects.toThrow(/group subject/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
    expect(staffAssignments.findActiveAssignment).not.toHaveBeenCalled();
  });

  it("rejects score entry against a group subject — even as an Admin override", async () => {
    prisma.subject.findUniqueOrThrow.mockResolvedValue({ id: "subj-1", isGroup: true });

    await expect(service.enter(buildDto(), USER, true)).rejects.toThrow(/group subject/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("rejects a score above the component's maxScore", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      termId: "term-1",
      status: AssessmentComponentStatus.OPEN,
      maxScore: 20,
    });

    await expect(service.enter(buildDto({ score: 25 }), USER, false)).rejects.toThrow(/cannot exceed/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("rejects a score above the component's maxScore — even as an Admin override", async () => {
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      termId: "term-1",
      status: AssessmentComponentStatus.CLOSED,
      maxScore: 20,
    });

    await expect(service.enter(buildDto({ score: 21 }), USER, true)).rejects.toThrow(/cannot exceed/);
    expect(prisma.scoreEntry.upsert).not.toHaveBeenCalled();
  });

  it("allows a score exactly at the component's maxScore", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({
      id: "comp-1",
      termId: "term-1",
      status: AssessmentComponentStatus.OPEN,
      maxScore: 20,
    });
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1" });

    await service.enter(buildDto({ score: 20 }), USER, false);

    expect(prisma.scoreEntry.upsert).toHaveBeenCalled();
  });

  it("returns before: null for a first-time entry, so the controller can log it as a CREATE", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    prisma.scoreEntry.findUnique.mockResolvedValue(null);
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1", score: 15 });

    const result = await service.enter(buildDto(), USER, false);

    expect(prisma.scoreEntry.findUnique).toHaveBeenCalledWith({
      where: {
        studentId_subjectId_assessmentComponentId: {
          studentId: "student-1",
          subjectId: "subj-1",
          assessmentComponentId: "comp-1",
        },
      },
    });
    expect(result).toEqual({ scoreEntry: { id: "score-1", score: 15 }, before: null });
  });

  it("returns the prior row as before: when a score is corrected, so the controller can log it as an UPDATE with a real snapshot", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ id: "assignment-1", staffId: "staff-1" });
    const existing = { id: "score-1", score: 10 };
    prisma.scoreEntry.findUnique.mockResolvedValue(existing);
    prisma.scoreEntry.upsert.mockResolvedValue({ id: "score-1", score: 15 });

    const result = await service.enter(buildDto({ score: 15 }), USER, false);

    expect(result).toEqual({ scoreEntry: { id: "score-1", score: 15 }, before: existing });
  });
});

describe("ScoreEntryService.summary", () => {
  it("counts the actively-enrolled roster for this subject/term, not the whole class arm", async () => {
    const prisma = buildPrismaMock();
    prisma.scoreEntry.count = jest.fn().mockResolvedValue(12);
    prisma.assessmentComponent.findUniqueOrThrow.mockResolvedValue({ id: "comp-1", termId: "term-1" });
    prisma.subject.findUniqueOrThrow.mockResolvedValue({ id: "subj-1", parentSubjectId: "group-1" });
    prisma.term = { findUniqueOrThrow: jest.fn().mockResolvedValue({ endDate: new Date("2026-12-18") }) };
    prisma.studentSubjectEnrollment.findMany.mockResolvedValue(Array.from({ length: 18 }, (_, i) => ({ studentId: `s-${i}` })));
    const service = new ScoreEntryService(prisma as never, {} as never, {} as never, {} as never);

    const result = await service.summary({ classArmId: "arm-1", subjectId: "subj-1", assessmentComponentId: "comp-1" });

    expect(prisma.studentSubjectEnrollment.findMany).toHaveBeenCalledWith({
      where: {
        classArmId: "arm-1",
        subjectId: { in: ["subj-1", "group-1"] },
        termId: "term-1",
        status: "ACTIVE",
        student: { OR: [{ status: "ACTIVE" }, { inactiveSince: { gte: new Date("2026-12-18") } }] },
      },
      select: { studentId: true },
      distinct: ["studentId"],
    });
    expect(result).toEqual({ totalStudents: 18, enteredCount: 12 });
  });
});
