import { ConflictException } from "@nestjs/common";
import { performanceBand } from "@school/types";
import { ReportCommentAutoGenerator } from "./comment-auto-generate";

const SKILLS = { strengths: ["Punctuality"], satisfactory: ["Neatness"], weak: [] };
const STUDENT = { id: "student-1", currentClass: { id: "arm-1", academicSessionId: "session-1", classLevel: { category: "JSS" } } };
const RATING_ITEMS = [
  { id: "item-1", group: { valueType: "RATING" } },
  { id: "item-2", group: { valueType: "RATING" } },
  { id: "item-3", group: { valueType: "RANGE_TEXT" } },
];
const FULL_RATINGS = [
  { skillAssessmentItemId: "item-1", rating: "EXCELLENT", rangeText: null },
  { skillAssessmentItemId: "item-2", rating: "GOOD", rangeText: null },
  { skillAssessmentItemId: "item-3", rating: null, rangeText: "1-20" },
];

function buildPrismaMock() {
  return {
    schoolProfile: { findFirst: jest.fn().mockResolvedValue({ autoReportCommentsEnabled: true }) },
    studentProfile: { findUniqueOrThrow: jest.fn().mockResolvedValue(STUDENT), findMany: jest.fn().mockResolvedValue([]) },
    skillAssessmentItem: { findMany: jest.fn().mockResolvedValue(RATING_ITEMS) },
    skillRating: { findMany: jest.fn().mockResolvedValue(FULL_RATINGS) },
    reportComment: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: "comment-1", ...data })),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    staffAssignment: { findFirst: jest.fn().mockResolvedValue({ staffId: "class-teacher-staff" }) },
    term: { findFirst: jest.fn().mockResolvedValue({ id: "term-1", academicSessionId: "session-1" }) },
    reportWindow: { findMany: jest.fn().mockResolvedValue([]) },
    studentSubjectEnrollment: { findMany: jest.fn().mockResolvedValue([]) },
    subjectTermResult: { findMany: jest.fn().mockResolvedValue([]) },
    assessmentComponent: { count: jest.fn().mockResolvedValue(4) },
    classArm: { findMany: jest.fn().mockResolvedValue([{ id: "arm-1", classLevel: { category: "JSS" } }]) },
  };
}

function buildSuggestionsMock() {
  return {
    savedSkillSummary: jest.fn().mockResolvedValue(SKILLS),
    generateComment: jest.fn().mockResolvedValue("Ada is punctual and works neatly every day."),
    principalBand: jest.fn().mockResolvedValue({ band: performanceBand(82), average: 82 }),
    unfinishedComponents: jest.fn().mockResolvedValue([]),
  };
}

describe("ReportCommentAutoGenerator", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let suggestions: ReturnType<typeof buildSuggestionsMock>;
  let broadsheet: { build: jest.Mock };
  let generator: ReportCommentAutoGenerator;

  beforeEach(() => {
    prisma = buildPrismaMock();
    suggestions = buildSuggestionsMock();
    broadsheet = { build: jest.fn() };
    generator = new ReportCommentAutoGenerator(prisma as never, suggestions as never, broadsheet as never);
  });

  describe("Super-Admin on/off switch", () => {
    beforeEach(() => {
      prisma.schoolProfile.findFirst.mockResolvedValue({ autoReportCommentsEnabled: false });
    });

    it("ensureClassTeacher only returns what's on file while switched off", async () => {
      prisma.reportComment.findFirst.mockResolvedValue({ id: "comment-1", comment: "Existing" });

      await expect(generator.ensureClassTeacher("student-1", "term-1")).resolves.toMatchObject({ comment: "Existing" });
      expect(suggestions.generateComment).not.toHaveBeenCalled();
      expect(prisma.reportComment.create).not.toHaveBeenCalled();
    });

    it("ensurePrincipal generates nothing while switched off", async () => {
      await expect(generator.ensurePrincipal("student-1", "term-1")).resolves.toBeNull();
      expect(suggestions.principalBand).not.toHaveBeenCalled();
      expect(suggestions.generateComment).not.toHaveBeenCalled();
    });

    it("the sweep does nothing while switched off", async () => {
      await expect(generator.sweep()).resolves.toEqual({ classTeacher: 0, principal: 0 });
      expect(prisma.term.findFirst).not.toHaveBeenCalled();
    });

    it("treats a missing school profile as off", async () => {
      prisma.schoolProfile.findFirst.mockResolvedValue(null);

      await expect(generator.isEnabled()).resolves.toBe(false);
    });
  });

  describe("ensureClassTeacher", () => {
    it("generates and saves the comment once every applicable skill is filled in, marked auto-generated", async () => {
      await generator.ensureClassTeacher("student-1", "term-1");

      expect(suggestions.generateComment).toHaveBeenCalledWith("student-1", "term-1", { commentType: "CLASS_TEACHER", skills: SKILLS });
      expect(prisma.reportComment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          studentId: "student-1",
          termId: "term-1",
          commentType: "CLASS_TEACHER",
          comment: "Ada is punctual and works neatly every day.",
          authorStaffId: "class-teacher-staff",
          autoGeneratedAt: expect.any(Date),
          autoGeneratedFrom: `skills:${JSON.stringify(SKILLS)}`,
        }),
      });
    });

    it("only counts skills that apply to the student's class group", async () => {
      await generator.ensureClassTeacher("student-1", "term-1");

      expect(prisma.skillAssessmentItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            group: { OR: [{ classLevelCategories: { none: {} } }, { classLevelCategories: { some: { classLevelCategory: "JSS" } } }] },
          }),
        }),
      );
    });

    it("does nothing until every applicable skill (rating or range text) is filled in", async () => {
      prisma.skillRating.findMany.mockResolvedValue(FULL_RATINGS.slice(0, 2));

      await generator.ensureClassTeacher("student-1", "term-1");

      expect(suggestions.generateComment).not.toHaveBeenCalled();
      expect(prisma.reportComment.create).not.toHaveBeenCalled();
    });

    it("never touches a comment a person wrote or saved", async () => {
      prisma.reportComment.findFirst.mockResolvedValue({ id: "comment-1", comment: "Mine", autoGeneratedAt: null });

      const result = await generator.ensureClassTeacher("student-1", "term-1");

      expect(result).toMatchObject({ comment: "Mine" });
      expect(suggestions.generateComment).not.toHaveBeenCalled();
      expect(prisma.reportComment.updateMany).not.toHaveBeenCalled();
    });

    it("leaves an auto-generated comment alone when the ratings summary hasn't changed", async () => {
      prisma.reportComment.findFirst.mockResolvedValue({
        id: "comment-1",
        autoGeneratedAt: new Date(),
        autoGeneratedFrom: `skills:${JSON.stringify(SKILLS)}`,
      });

      await generator.ensureClassTeacher("student-1", "term-1");

      expect(suggestions.generateComment).not.toHaveBeenCalled();
    });

    it("regenerates an auto-generated comment when the ratings changed, never overwriting a concurrent human save", async () => {
      prisma.reportComment.findFirst.mockResolvedValue({ id: "comment-1", autoGeneratedAt: new Date(), autoGeneratedFrom: "skills:old" });

      await generator.ensureClassTeacher("student-1", "term-1");

      expect(prisma.reportComment.updateMany).toHaveBeenCalledWith({
        where: { id: "comment-1", autoGeneratedAt: { not: null } },
        data: expect.objectContaining({ comment: "Ada is punctual and works neatly every day.", autoGeneratedFrom: `skills:${JSON.stringify(SKILLS)}` }),
      });
    });

    it("shares one generation between concurrent calls for the same student (parallel rating saves)", async () => {
      await Promise.all([
        generator.ensureClassTeacher("student-1", "term-1"),
        generator.ensureClassTeacher("student-1", "term-1"),
        generator.ensureClassTeacher("student-1", "term-1"),
      ]);

      expect(suggestions.generateComment).toHaveBeenCalledTimes(1);
    });

    it("returns the existing row when a parallel create won the race", async () => {
      const { Prisma } = jest.requireActual("@prisma/client");
      prisma.reportComment.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }));
      prisma.reportComment.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "comment-1", comment: "First" });

      await expect(generator.ensureClassTeacher("student-1", "term-1")).resolves.toMatchObject({ comment: "First" });
    });
  });

  describe("ensurePrincipal", () => {
    it("generates from the performance band once results are complete, authored by the section head", async () => {
      prisma.staffAssignment.findFirst.mockResolvedValue({ staffId: "principal-staff" });

      await generator.ensurePrincipal("student-1", "term-1");

      const band = performanceBand(82);
      expect(prisma.staffAssignment.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ assignmentType: "PRINCIPAL" }) }));
      expect(suggestions.generateComment).toHaveBeenCalledWith("student-1", "term-1", { commentType: "PRINCIPAL", band });
      expect(prisma.reportComment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ commentType: "PRINCIPAL", authorStaffId: "principal-staff", autoGeneratedFrom: `band:${band}` }),
      });
    });

    it("uses the Headteacher for Creche–Primary", async () => {
      prisma.studentProfile.findUniqueOrThrow.mockResolvedValue({ ...STUDENT, currentClass: { ...STUDENT.currentClass, classLevel: { category: "NURSERY" } } });

      await generator.ensurePrincipal("student-1", "term-1");

      expect(prisma.staffAssignment.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ assignmentType: "HEADTEACHER" }) }));
    });

    it("does nothing while results are incomplete", async () => {
      suggestions.principalBand.mockRejectedValue(new ConflictException("Results incomplete"));

      await expect(generator.ensurePrincipal("student-1", "term-1")).resolves.toBeNull();
      expect(suggestions.generateComment).not.toHaveBeenCalled();
    });

    it("regenerates an auto-generated comment when a late score moved the band", async () => {
      prisma.reportComment.findFirst.mockResolvedValue({ id: "comment-1", autoGeneratedAt: new Date(), autoGeneratedFrom: "band:SOMETHING_ELSE" });

      await generator.ensurePrincipal("student-1", "term-1", { average: 45 });

      expect(suggestions.principalBand).not.toHaveBeenCalled();
      expect(prisma.reportComment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ autoGeneratedFrom: `band:${performanceBand(45)}` }) }),
      );
    });
  });

  describe("sweep", () => {
    it("writes principal comments only for students whose results are complete, one broadsheet per class arm", async () => {
      prisma.studentProfile.findMany.mockResolvedValue([
        { id: "student-1", currentClassId: "arm-1" },
        { id: "student-2", currentClassId: "arm-1" },
      ]);
      prisma.studentSubjectEnrollment.findMany.mockResolvedValue([
        { studentId: "student-1", subjectId: "maths" },
        { studentId: "student-2", subjectId: "maths" },
      ]);
      prisma.subjectTermResult.findMany.mockResolvedValue([{ studentId: "student-1", subjectId: "maths" }]);
      broadsheet.build.mockResolvedValue({ rows: [{ studentId: "student-1", overallAverage: 71 }] });

      const result = await generator.sweep();

      expect(broadsheet.build).toHaveBeenCalledTimes(1);
      expect(suggestions.generateComment).toHaveBeenCalledTimes(1);
      expect(suggestions.generateComment).toHaveBeenCalledWith("student-1", "term-1", { commentType: "PRINCIPAL", band: performanceBand(71) });
      expect(result.principal).toBe(1);
    });

    it("writes no principal comments while the class group still has an open assessment component", async () => {
      prisma.studentProfile.findMany.mockResolvedValue([{ id: "student-1", currentClassId: "arm-1" }]);
      prisma.studentSubjectEnrollment.findMany.mockResolvedValue([{ studentId: "student-1", subjectId: "maths" }]);
      prisma.subjectTermResult.findMany.mockResolvedValue([{ studentId: "student-1", subjectId: "maths" }]);
      suggestions.unfinishedComponents.mockResolvedValue(["EXAMINATION"]);

      const result = await generator.sweep();

      expect(suggestions.unfinishedComponents).toHaveBeenCalledWith("term-1", "JSS");
      expect(broadsheet.build).not.toHaveBeenCalled();
      expect(suggestions.generateComment).not.toHaveBeenCalled();
      expect(result.principal).toBe(0);
    });

    it("uses the skill ratings, not a broadsheet, for a skills-only class group, and skips a student not fully rated", async () => {
      prisma.assessmentComponent.count.mockResolvedValue(0);
      prisma.studentProfile.findMany.mockResolvedValue([
        { id: "student-1", currentClassId: "arm-1" },
        { id: "student-2", currentClassId: "arm-1" },
      ]);
      suggestions.principalBand.mockResolvedValueOnce({ band: "EXCELLENT" }).mockRejectedValueOnce(new ConflictException("Skill ratings incomplete"));

      const result = await generator.sweep();

      expect(broadsheet.build).not.toHaveBeenCalled();
      expect(suggestions.generateComment).toHaveBeenCalledTimes(1);
      expect(suggestions.generateComment).toHaveBeenCalledWith("student-1", "term-1", { commentType: "PRINCIPAL", band: "EXCELLENT" });
      expect(result.principal).toBe(1);
    });

    it("skips class-teacher generation when no report window is OPEN", async () => {
      await generator.sweep();

      expect(suggestions.savedSkillSummary).not.toHaveBeenCalled();
    });

    it("only considers students with no comment or an auto-generated one", async () => {
      await generator.sweep();

      expect(prisma.studentProfile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            reportComments: { none: { termId: "term-1", commentType: "PRINCIPAL", subjectId: null, autoGeneratedAt: null } },
          }),
        }),
      );
    });
  });
});
