import { GradeScaleService } from "./grade-scale";

function buildPrismaMock() {
  const prisma = {
    gradeScale: { create: jest.fn(), findMany: jest.fn(), update: jest.fn(), delete: jest.fn() },
    term: { findFirst: jest.fn() },
    subjectTermResult: { findMany: jest.fn(), updateMany: jest.fn() },
    termReportCard: { updateMany: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) => fn(prisma));
  return prisma;
}

const SCALE = [
  { minScore: 70, maxScore: 100, grade: "A", remark: "EXCELLENT" },
  { minScore: 45, maxScore: 69.99, grade: "D", remark: "VERY FAIR" },
  { minScore: 0, maxScore: 44.99, grade: "F", remark: "POOR" },
];

describe("GradeScaleService", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let service: GradeScaleService;

  beforeEach(() => {
    prisma = buildPrismaMock();
    service = new GradeScaleService(prisma as never);
    prisma.term.findFirst.mockResolvedValue({ id: "term-1" });
    prisma.gradeScale.findMany.mockResolvedValue(SCALE);
    prisma.subjectTermResult.findMany.mockResolvedValue([]);
  });

  it("creates a grade scale row from the dto as-is", async () => {
    const dto = { minScore: 70, maxScore: 100, grade: "A1", remark: "Excellent" };
    prisma.gradeScale.create.mockResolvedValue({ id: "scale-1", ...dto });

    await service.create(dto);

    expect(prisma.gradeScale.create).toHaveBeenCalledWith({ data: dto });
  });

  it("lists grade scales ordered from highest to lowest minScore", async () => {
    prisma.gradeScale.findMany.mockResolvedValue([]);

    await service.findAll();

    expect(prisma.gradeScale.findMany).toHaveBeenCalledWith({ orderBy: { minScore: "desc" } });
  });

  it("re-grades the current term's results and flags only the affected students' full-term cards", async () => {
    prisma.gradeScale.update.mockResolvedValue({ id: "scale-d" });
    prisma.subjectTermResult.findMany.mockResolvedValue([
      { id: "r1", studentId: "s1", totalScore: 47, grade: "D", remark: "POOR" },
      { id: "r2", studentId: "s2", totalScore: 48, grade: "D", remark: "POOR" },
      { id: "r3", studentId: "s3", totalScore: 30, grade: "F", remark: "FAIL" },
      { id: "r4", studentId: "s4", totalScore: 90, grade: "A", remark: "EXCELLENT" },
    ]);

    const result = await service.update("scale-d", { remark: "VERY FAIR" });

    expect(result).toEqual({ id: "scale-d" });
    expect(prisma.subjectTermResult.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { termId: "term-1" } }));
    expect(prisma.subjectTermResult.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["r1", "r2"] } },
      data: { grade: "D", remark: "VERY FAIR" },
    });
    expect(prisma.subjectTermResult.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["r3"] } },
      data: { grade: "F", remark: "POOR" },
    });
    expect(prisma.subjectTermResult.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.termReportCard.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ termId: "term-1", studentId: { in: ["s1", "s2", "s3"] }, reportType: "FULL_TERM" }),
      data: expect.objectContaining({ needsRegeneration: true, staleReason: "Grade scale changed" }),
    });
  });

  it("writes nothing when no result's grade or remark changes", async () => {
    prisma.gradeScale.update.mockResolvedValue({ id: "scale-a" });
    prisma.subjectTermResult.findMany.mockResolvedValue([
      { id: "r4", studentId: "s4", totalScore: 90, grade: "A", remark: "EXCELLENT" },
    ]);

    await service.update("scale-a", { gradePoint: 5 });

    expect(prisma.subjectTermResult.updateMany).not.toHaveBeenCalled();
    expect(prisma.termReportCard.updateMany).not.toHaveBeenCalled();
  });
});
