import { AssignmentType, ReportWindowStatus, SkillGroupValueType, SkillRatingValue } from "@prisma/client";
import { SkillRatingService } from "./skill-rating";
import type { RequestUser } from "../auth/jwt.strategy";
import type { CreateSkillRatingDto } from "./dto/skill-rating.dto";

function buildPrismaMock() {
  return {
    staffProfile: { findUnique: jest.fn() },
    studentProfile: { findUniqueOrThrow: jest.fn() },
    reportWindow: { findFirst: jest.fn() },
    skillAssessmentItem: { findUniqueOrThrow: jest.fn() },
    skillRating: { upsert: jest.fn() },
  };
}

function buildStaffAssignmentsMock() {
  return { findActiveAssignment: jest.fn() };
}

const USER: RequestUser = { id: "user-1", roles: ["STAFF"], assignmentTypes: ["CLASS_TEACHER"] };

function buildDto(overrides: Partial<CreateSkillRatingDto> = {}): CreateSkillRatingDto {
  return {
    studentId: "student-1",
    termId: "term-1",
    skillAssessmentItemId: "item-1",
    rating: SkillRatingValue.GOOD,
    ...overrides,
  };
}

describe("SkillRatingService.rate (PRD §3.6 — CLASS_TEACHER + ReportWindow gating)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let staffAssignments: ReturnType<typeof buildStaffAssignmentsMock>;
  let service: SkillRatingService;
  let autoComments: { ensureClassTeacher: jest.Mock };

  beforeEach(() => {
    prisma = buildPrismaMock();
    staffAssignments = buildStaffAssignmentsMock();
    autoComments = { ensureClassTeacher: jest.fn().mockResolvedValue(null) };
    service = new SkillRatingService(prisma as never, staffAssignments as never, autoComments as never);
    prisma.studentProfile.findUniqueOrThrow.mockResolvedValue({
      currentClass: { id: "arm-1", classLevel: { category: "JSS" } },
    });
    prisma.skillAssessmentItem.findUniqueOrThrow.mockResolvedValue({
      name: "Punctuality",
      group: { valueType: SkillGroupValueType.RATING, classLevelCategories: [] },
    });
  });

  it("allows the class teacher to rate while the report window is OPEN", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ staffId: "staff-1" });
    prisma.reportWindow.findFirst.mockResolvedValue({ status: ReportWindowStatus.OPEN });
    prisma.skillRating.upsert.mockResolvedValue({ id: "rating-1" });

    await service.rate(buildDto(), USER, false);

    expect(prisma.skillRating.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ ratedByStaffId: "staff-1" }) }),
    );
  });

  it("asks the auto generator for the class-teacher comment after saving (it decides whether the set is complete)", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ staffId: "staff-1" });
    prisma.reportWindow.findFirst.mockResolvedValue({ status: ReportWindowStatus.OPEN });
    prisma.skillRating.upsert.mockResolvedValue({ id: "rating-1" });

    await service.rate(buildDto(), USER, false);

    expect(autoComments.ensureClassTeacher).toHaveBeenCalledWith("student-1", "term-1");
  });

  it("still returns the saved rating when comment generation fails", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ staffId: "staff-1" });
    prisma.reportWindow.findFirst.mockResolvedValue({ status: ReportWindowStatus.OPEN });
    prisma.skillRating.upsert.mockResolvedValue({ id: "rating-1" });
    autoComments.ensureClassTeacher.mockRejectedValue(new Error("LLM down"));

    await expect(service.rate(buildDto(), USER, false)).resolves.toEqual({ id: "rating-1" });
  });

  it("rejects a caller who is not the class teacher for this student", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue(null);

    await expect(service.rate(buildDto(), USER, false)).rejects.toThrow(/not the class teacher/);
    expect(prisma.skillRating.upsert).not.toHaveBeenCalled();
  });

  it("rejects the class teacher when the report window is not OPEN", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ staffId: "staff-1" });
    prisma.reportWindow.findFirst.mockResolvedValue({ status: ReportWindowStatus.CLOSED });

    await expect(service.rate(buildDto(), USER, false)).rejects.toThrow(/not open/);
    expect(prisma.skillRating.upsert).not.toHaveBeenCalled();
  });

  it("rejects when no ReportWindow exists yet for this term/class level", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ staffId: "staff-1" });
    prisma.reportWindow.findFirst.mockResolvedValue(null);

    await expect(service.rate(buildDto(), USER, false)).rejects.toThrow(/not open/);
  });

  it("allows an Admin override regardless of assignment or window status", async () => {
    prisma.staffProfile.findUnique.mockResolvedValue(null);
    prisma.skillRating.upsert.mockResolvedValue({ id: "rating-1" });

    await service.rate(buildDto(), USER, true);

    expect(staffAssignments.findActiveAssignment).not.toHaveBeenCalled();
    expect(prisma.reportWindow.findFirst).not.toHaveBeenCalled();
    expect(prisma.skillRating.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ ratedByStaffId: null }) }),
    );
  });

  it("verifies the CLASS_TEACHER assignment check is scoped to this student's class arm", async () => {
    staffAssignments.findActiveAssignment.mockResolvedValue({ staffId: "staff-1" });
    prisma.reportWindow.findFirst.mockResolvedValue({ status: ReportWindowStatus.OPEN });

    await service.rate(buildDto(), USER, false);

    expect(staffAssignments.findActiveAssignment).toHaveBeenCalledWith({
      userId: "user-1",
      assignmentType: AssignmentType.CLASS_TEACHER,
      classArmId: "arm-1",
    });
  });

  describe("value-type and class-level applicability (RANGE_TEXT items, e.g. Reception's Counting/Sounding)", () => {
    beforeEach(() => {
      staffAssignments.findActiveAssignment.mockResolvedValue({ staffId: "staff-1" });
      prisma.reportWindow.findFirst.mockResolvedValue({ status: ReportWindowStatus.OPEN });
      prisma.skillRating.upsert.mockResolvedValue({ id: "rating-1" });
    });

    it("rejects a rating-type item given rangeText instead of rating", async () => {
      await expect(
        service.rate(buildDto({ rating: undefined, rangeText: "1-10" }), USER, false),
      ).rejects.toThrow(/rating is required/);
      expect(prisma.skillRating.upsert).not.toHaveBeenCalled();
    });

    it("accepts a RANGE_TEXT item given rangeText and stores rating: null", async () => {
      prisma.skillAssessmentItem.findUniqueOrThrow.mockResolvedValue({
        name: "Counting",
        group: { valueType: SkillGroupValueType.RANGE_TEXT, classLevelCategories: [] },
      });

      await service.rate(buildDto({ rating: undefined, rangeText: "1-10" }), USER, false);

      expect(prisma.skillRating.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ create: expect.objectContaining({ rating: null, rangeText: "1-10" }) }),
      );
    });

    it("rejects a RANGE_TEXT item given rating instead of rangeText", async () => {
      prisma.skillAssessmentItem.findUniqueOrThrow.mockResolvedValue({
        name: "Counting",
        group: { valueType: SkillGroupValueType.RANGE_TEXT, classLevelCategories: [] },
      });

      await expect(service.rate(buildDto(), USER, false)).rejects.toThrow(/rangeText is required/);
      expect(prisma.skillRating.upsert).not.toHaveBeenCalled();
    });

    it("rejects rating a student outside the item's restricted class-level categories, even as an Admin override", async () => {
      prisma.skillAssessmentItem.findUniqueOrThrow.mockResolvedValue({
        name: "Counting",
        group: { valueType: SkillGroupValueType.RANGE_TEXT, classLevelCategories: [{ classLevelCategory: "RECEPTION" }] },
      });

      await expect(service.rate(buildDto({ rating: undefined, rangeText: "1-10" }), USER, true)).rejects.toThrow(
        /does not apply to this student's class level/,
      );
      expect(prisma.skillRating.upsert).not.toHaveBeenCalled();
    });

    it("allows a restricted item when the student's class level matches", async () => {
      prisma.skillAssessmentItem.findUniqueOrThrow.mockResolvedValue({
        name: "Sounding",
        group: { valueType: SkillGroupValueType.RANGE_TEXT, classLevelCategories: [{ classLevelCategory: "JSS" }] },
      });

      await service.rate(buildDto({ rating: undefined, rangeText: "a-f" }), USER, false);

      expect(prisma.skillRating.upsert).toHaveBeenCalled();
    });
  });
});
