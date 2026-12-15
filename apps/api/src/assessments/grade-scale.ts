import { Body, Controller, Delete, Get, Injectable, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { Prisma, TermReportCardStatus, TermReportCardType } from "@prisma/client";
import { findGradeScaleMatch } from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { Audited } from "../audit/audited.decorator";
import { CreateGradeScaleDto, UpdateGradeScaleDto } from "./dto/grade-scale.dto";

// Re-grading reads and rewrites a whole term of results.
const REGRADE_TX_OPTIONS = { timeout: 30_000 };

@Injectable()
export class GradeScaleService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * A SubjectTermResult stores the grade and remark it was given when it was
   * computed, and the full-term report prints those stored values. Changing
   * the scale therefore re-grades the current term's results in the same
   * transaction, and flags those students' generated full-term cards so the
   * Regenerate button shows. Past terms keep the grades they were issued with.
   */
  create(dto: CreateGradeScaleDto) {
    return this.prisma.$transaction(async (tx) => {
      const scale = await tx.gradeScale.create({ data: dto });
      await this.regradeCurrentTerm(tx);
      return scale;
    }, REGRADE_TX_OPTIONS);
  }

  findAll() {
    return this.prisma.gradeScale.findMany({ orderBy: { minScore: "desc" } });
  }

  update(id: string, dto: UpdateGradeScaleDto) {
    return this.prisma.$transaction(async (tx) => {
      const scale = await tx.gradeScale.update({ where: { id }, data: dto });
      await this.regradeCurrentTerm(tx);
      return scale;
    }, REGRADE_TX_OPTIONS);
  }

  remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const scale = await tx.gradeScale.delete({ where: { id } });
      await this.regradeCurrentTerm(tx);
      return scale;
    }, REGRADE_TX_OPTIONS);
  }

  private async regradeCurrentTerm(tx: Prisma.TransactionClient): Promise<void> {
    const term = await tx.term.findFirst({ where: { isCurrent: true }, select: { id: true } });
    if (!term) return;

    const scales = (await tx.gradeScale.findMany()).map((s) => ({
      minScore: Number(s.minScore),
      maxScore: Number(s.maxScore),
      grade: s.grade,
      remark: s.remark,
    }));
    const results = await tx.subjectTermResult.findMany({
      where: { termId: term.id },
      select: { id: true, studentId: true, totalScore: true, grade: true, remark: true },
    });

    // One updateMany per distinct new (grade, remark), not one write per row.
    const changes = new Map<string, { grade: string | null; remark: string | null; ids: string[] }>();
    const studentIds = new Set<string>();
    for (const result of results) {
      const { grade, remark } = findGradeScaleMatch(scales, Number(result.totalScore));
      if (grade === result.grade && remark === result.remark) continue;
      const key = JSON.stringify([grade, remark]);
      const entry = changes.get(key) ?? { grade, remark, ids: [] };
      entry.ids.push(result.id);
      changes.set(key, entry);
      studentIds.add(result.studentId);
    }
    if (studentIds.size === 0) return;

    for (const { grade, remark, ids } of changes.values()) {
      await tx.subjectTermResult.updateMany({ where: { id: { in: ids } }, data: { grade, remark } });
    }
    await tx.termReportCard.updateMany({
      where: {
        termId: term.id,
        studentId: { in: [...studentIds] },
        reportType: TermReportCardType.FULL_TERM,
        status: { in: [TermReportCardStatus.READY, TermReportCardStatus.PUBLISHED] },
      },
      data: { needsRegeneration: true, staleReason: "Grade scale changed", staleSince: new Date() },
    });
  }
}

@Controller("grade-scales")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class GradeScaleController {
  constructor(private readonly service: GradeScaleService) {}

  @Post()
  @CheckPolicies((ability) => ability.can("manage", "AssessmentComponent"))
  @Audited("GradeScale")
  create(@Body() dto: CreateGradeScaleDto) {
    return this.service.create(dto);
  }

  @Get()
  findAll() {
    return this.service.findAll();
  }

  @Patch(":id")
  @CheckPolicies((ability) => ability.can("manage", "AssessmentComponent"))
  @Audited("GradeScale", "gradeScale")
  update(@Param("id") id: string, @Body() dto: UpdateGradeScaleDto) {
    return this.service.update(id, dto);
  }

  @Delete(":id")
  @CheckPolicies((ability) => ability.can("manage", "AssessmentComponent"))
  @Audited("GradeScale", "gradeScale")
  remove(@Param("id") id: string) {
    return this.service.remove(id);
  }
}
