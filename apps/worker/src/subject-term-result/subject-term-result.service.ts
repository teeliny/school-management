import { Injectable } from "@nestjs/common";
import { ClassLevelCategory, EnrollmentStatus, TermReportCardStatus, TermReportCardType } from "@prisma/client";
import { findGradeScaleMatch } from "@school/types";
import { studentInTermWhere } from "../common/student-status-scope";
import { PrismaService } from "../prisma/prisma.service";
import { assignPositions } from "./position-ranking.util";

export interface AnnualSubjectSummary {
  subjectId: string;
  average: number;
  grade: string | null;
  remark: string | null;
  position: number | null;
}

export interface AnnualSummary {
  subjects: AnnualSubjectSummary[];
  overallAverage: number;
  overallGrade: string | null;
  overallRemark: string | null;
}

@Injectable()
export class SubjectTermResultService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * PRD §3.6/FR4.4: sums each student's ScoreEntry rows across every
   * AssessmentComponent for this (termId, classLevelCategory) into a
   * SubjectTermResult per subject, graded via GradeScale. Only the parent
   * subject of a grouped subject carries a StudentSubjectEnrollment row
   * (PRD §3.3), but scores are entered per child (PRD §3.6) under the same
   * shared components as any ordinary subject — so each child is summed the
   * same way a normal subject is, gets its own SubjectTermResult row for
   * transparency, and the parent's result is the SubjectGroupWeight-weighted
   * average of its children's totals (normalized by the actual weight sum,
   * not assumed to be exactly 100 — Phase 3 never enforced that on the
   * weight rows themselves). A child disabled for this term
   * (ClassSubjectTermStatus, see `disabledChildSubjectIds`) is dropped from
   * that weight sum entirely rather than counted as a 0, so the remaining
   * active children's weights are implicitly renormalized to the group's
   * full 100 for this term instead of the disabled child dragging the
   * average down by its original weight share. Position-in-class (PRD's
   * optional per-subject rank) is assigned in a second pass, once every
   * student's total for a (subjectId, classArmId) pair is known — ranking
   * requires the whole group, not just the one row being written.
   */
  async aggregateForClassCategoryTerm(termId: string, classLevelCategory: ClassLevelCategory): Promise<void> {
    const term = await this.prisma.term.findUniqueOrThrow({ where: { id: termId } });

    const components = await this.prisma.assessmentComponent.findMany({
      where: { termId, classLevelCategory },
      select: { id: true },
    });
    const componentIds = components.map((c) => c.id);
    if (componentIds.length === 0) return;

    const classArms = await this.prisma.classArm.findMany({
      where: { classLevel: { category: classLevelCategory }, academicSessionId: term.academicSessionId },
      select: { id: true },
    });
    const classArmIds = classArms.map((a) => a.id);
    if (classArmIds.length === 0) return;

    await this.purgeOrphanedResults(termId, classArmIds);

    const enrollments = await this.prisma.studentSubjectEnrollment.findMany({
      // Anyone who left before completing this term drops out of its
      // results and positions; someone who left later still ranks here.
      where: { classArmId: { in: classArmIds }, termId, status: EnrollmentStatus.ACTIVE, student: studentInTermWhere(term.endDate) },
      include: { subject: true },
    });

    const scoreEntries = await this.prisma.scoreEntry.findMany({
      where: { assessmentComponentId: { in: componentIds } },
      select: { studentId: true, subjectId: true, score: true },
    });

    const gradeScales = await this.fetchGradeScaleRows();

    const sumScores = (studentId: string, subjectId: string): number =>
      scoreEntries
        .filter((entry) => entry.studentId === studentId && entry.subjectId === subjectId)
        .reduce((sum, entry) => sum + Number(entry.score), 0);

    const written: { id: string; subjectId: string; classArmId: string; totalScore: number }[] = [];
    // One classSubject/status lookup per group (not per student) — every
    // enrollment for a given group subject shares the same disabled-child
    // set for this (classLevelCategory, termId).
    const disabledChildCache = new Map<string, Set<string>>();

    const upsertResult = async (studentId: string, subjectId: string, classArmId: string, totalScore: number) => {
      const { grade, remark } = findGradeScaleMatch(gradeScales, totalScore);
      const row = await this.prisma.subjectTermResult.upsert({
        where: { studentId_subjectId_termId: { studentId, subjectId, termId } },
        create: { studentId, subjectId, classArmId, termId, totalScore, grade, remark },
        update: { totalScore, grade, remark, classArmId },
      });
      written.push({ id: row.id, subjectId, classArmId, totalScore });
    };

    for (const enrollment of enrollments) {
      if (!enrollment.subject.isGroup) {
        const total = sumScores(enrollment.studentId, enrollment.subjectId);
        await upsertResult(enrollment.studentId, enrollment.subjectId, enrollment.classArmId, total);
        continue;
      }

      const weights = await this.prisma.subjectGroupWeight.findMany({
        where: { groupSubjectId: enrollment.subjectId },
      });

      let disabledChildIds = disabledChildCache.get(enrollment.subjectId);
      if (!disabledChildIds) {
        disabledChildIds = await this.disabledChildSubjectIds(enrollment.subjectId, classLevelCategory, termId);
        disabledChildCache.set(enrollment.subjectId, disabledChildIds);
      }

      let weightedSum = 0;
      let weightTotal = 0;
      for (const weight of weights) {
        const childTotal = sumScores(enrollment.studentId, weight.childSubjectId);
        await upsertResult(enrollment.studentId, weight.childSubjectId, enrollment.classArmId, childTotal);
        // A child disabled for this term (ClassSubjectTermStatus) is
        // excluded from the parent's weighted average rather than counted
        // at 0 — its weight share is implicitly redistributed across the
        // remaining active children, since weightTotal ends up being just
        // their own weights' sum instead of the group's full 100.
        if (disabledChildIds.has(weight.childSubjectId)) continue;
        weightedSum += childTotal * Number(weight.weight);
        weightTotal += Number(weight.weight);
      }

      const parentTotal = weightTotal > 0 ? weightedSum / weightTotal : 0;
      await upsertResult(enrollment.studentId, enrollment.subjectId, enrollment.classArmId, parentTotal);
    }

    const groups = new Map<string, typeof written>();
    for (const row of written) {
      const key = `${row.subjectId}:${row.classArmId}`;
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }

    for (const group of groups.values()) {
      const positions = assignPositions(group);
      for (const row of group) {
        await this.prisma.subjectTermResult.update({
          where: { id: row.id },
          data: { position: positions.get(row.id) },
        });
      }
    }
  }

  /**
   * Scoped counterpart to aggregateForClassCategoryTerm — recomputes just one
   * student's SubjectTermResult row(s) for one subject/term, instead of the
   * whole class-category batch. Fired (via SUBJECT_TERM_RESULT_RECOMPUTE)
   * right after StudentSubjectEnrollmentService.enroll's explicit opt-in, so
   * the broadsheet reflects a late opt-in immediately rather than waiting on
   * the next assessment-schedule-sweep tick — which only re-aggregates when
   * it detects a component in that (termId, classLevelCategory) group just
   * transitioned to fully-closed, so a late opt-in might never trigger one.
   * Any TermReportCard already generated for this student+term is flagged
   * needsRegeneration rather than silently regenerated — see
   * ReportCardListing's "Needs regeneration" badge/Regenerate button.
   */
  async recomputeForStudentSubjectTerm(params: {
    studentId: string;
    subjectId: string;
    classArmId: string;
    termId: string;
    reason?: string;
  }): Promise<void> {
    const { studentId, subjectId, classArmId, termId } = params;
    const staleReason = params.reason ?? "Subject enrollment changed";

    const classArm = await this.prisma.classArm.findUniqueOrThrow({
      where: { id: classArmId },
      include: { classLevel: true },
    });
    const classLevelCategory = classArm.classLevel.category;

    const components = await this.prisma.assessmentComponent.findMany({
      where: { termId, classLevelCategory },
      select: { id: true },
    });
    const componentIds = components.map((c) => c.id);
    if (componentIds.length === 0) return;

    const subject = await this.prisma.subject.findUniqueOrThrow({
      where: { id: subjectId },
      include: { childSubjects: { select: { id: true } } },
    });

    // The job is queued by enroll()/restore()/the compulsory sync but runs
    // later: if the enrolment was dropped in between, writing would bring
    // back the 0 row drop() just deleted, putting the dropped subject on
    // the student's report and a 0 into every classmate's lowest score.
    const enrollment = await this.prisma.studentSubjectEnrollment.findFirst({
      where: { studentId, subjectId, termId },
      select: { status: true },
    });
    if (enrollment?.status !== EnrollmentStatus.ACTIVE) {
      const subjectIds = [subjectId, ...subject.childSubjects.map((c) => c.id)];
      const { count } = await this.prisma.subjectTermResult.deleteMany({
        where: { studentId, termId, subjectId: { in: subjectIds } },
      });
      if (count > 0) await this.rerank(subjectIds, classArmId, termId);
      return;
    }

    const scoreEntries = await this.prisma.scoreEntry.findMany({
      where: { studentId, assessmentComponentId: { in: componentIds } },
      select: { subjectId: true, score: true },
    });
    const sumScores = (sid: string): number =>
      scoreEntries.filter((entry) => entry.subjectId === sid).reduce((sum, entry) => sum + Number(entry.score), 0);

    const gradeScales = await this.fetchGradeScaleRows();

    const written: { id: string; subjectId: string }[] = [];
    const upsertResult = async (sid: string, totalScore: number) => {
      const { grade, remark } = findGradeScaleMatch(gradeScales, totalScore);
      const row = await this.prisma.subjectTermResult.upsert({
        where: { studentId_subjectId_termId: { studentId, subjectId: sid, termId } },
        create: { studentId, subjectId: sid, classArmId, termId, totalScore, grade, remark },
        update: { totalScore, grade, remark, classArmId },
      });
      written.push({ id: row.id, subjectId: sid });
    };

    if (!subject.isGroup) {
      await upsertResult(subjectId, sumScores(subjectId));
    } else {
      const weights = await this.prisma.subjectGroupWeight.findMany({ where: { groupSubjectId: subjectId } });
      const disabledChildIds = await this.disabledChildSubjectIds(subjectId, classLevelCategory, termId);

      let weightedSum = 0;
      let weightTotal = 0;
      for (const weight of weights) {
        const childTotal = sumScores(weight.childSubjectId);
        await upsertResult(weight.childSubjectId, childTotal);
        if (disabledChildIds.has(weight.childSubjectId)) continue;
        weightedSum += childTotal * Number(weight.weight);
        weightTotal += Number(weight.weight);
      }
      const parentTotal = weightTotal > 0 ? weightedSum / weightTotal : 0;
      await upsertResult(subjectId, parentTotal);
    }

    // Inserting/updating this student's row(s) shifts classmates' ranks too
    // — re-rank the whole (subjectId, classArmId) pair for every subject
    // touched, not just this one student.
    const touchedSubjectIds = written.map((w) => w.subjectId);
    await this.rerank(touchedSubjectIds, classArmId, termId);

    await this.prisma.termReportCard.updateMany({
      where: { studentId, termId, status: { in: [TermReportCardStatus.READY, TermReportCardStatus.PUBLISHED] } },
      data: { needsRegeneration: true, staleReason, staleSince: new Date() },
    });
    // Classmates' full-term cards print this subject's position and the
    // class's lowest/highest score, which this row can have moved.
    await this.prisma.termReportCard.updateMany({
      where: {
        termId,
        studentId: { not: studentId },
        reportType: TermReportCardType.FULL_TERM,
        status: { in: [TermReportCardStatus.READY, TermReportCardStatus.PUBLISHED] },
        student: { subjectTermResults: { some: { termId, classArmId, subjectId: { in: touchedSubjectIds } } } },
      },
      data: { needsRegeneration: true, staleReason: "A classmate's result changed", staleSince: new Date() },
    });
  }

  /** Re-ranks every row of each (subjectId, classArmId, termId) group. */
  private async rerank(subjectIds: string[], classArmId: string, termId: string): Promise<void> {
    for (const subjectId of subjectIds) {
      const group = await this.prisma.subjectTermResult.findMany({
        where: { subjectId, classArmId, termId },
        select: { id: true, totalScore: true },
      });
      const positions = assignPositions(group.map((row) => ({ id: row.id, totalScore: Number(row.totalScore) })));
      for (const row of group) {
        await this.prisma.subjectTermResult.update({
          where: { id: row.id },
          data: { position: positions.get(row.id) },
        });
      }
    }
  }

  /**
   * Deletes SubjectTermResult rows in these class arms for the term that no
   * ACTIVE enrollment backs: not for the subject itself, nor (a group's
   * child) its parent. They come from a dropped enrollment (drops made
   * before drop() deleted them, or a recompute that raced one) or from a
   * ClassSubject removed before removal cleaned up. An enrollment in an arm
   * outside this class group doesn't count either: the student moved to
   * another group, and if that group has no components (Reception) nothing
   * would ever overwrite the row. The full-term report
   * lists every row for the student+term, and every classmate's lowest
   * score reads them too, so one leftover 0 reaches the whole class.
   * Student status isn't checked: someone who left keeps ACTIVE enrollments,
   * so their rows stay.
   */
  private async purgeOrphanedResults(termId: string, classArmIds: string[]): Promise<void> {
    const rows = await this.prisma.subjectTermResult.findMany({
      where: { termId, classArmId: { in: classArmIds } },
      select: { id: true, studentId: true, subjectId: true, subject: { select: { parentSubjectId: true } } },
    });
    if (rows.length === 0) return;
    const active = await this.prisma.studentSubjectEnrollment.findMany({
      where: {
        termId,
        status: EnrollmentStatus.ACTIVE,
        classArmId: { in: classArmIds },
        studentId: { in: [...new Set(rows.map((r) => r.studentId))] },
      },
      select: { studentId: true, subjectId: true },
    });
    const backed = new Set(active.map((e) => `${e.studentId}:${e.subjectId}`));
    const orphanIds = rows
      .filter(
        (r) =>
          !backed.has(`${r.studentId}:${r.subjectId}`) &&
          !(r.subject.parentSubjectId && backed.has(`${r.studentId}:${r.subject.parentSubjectId}`)),
      )
      .map((r) => r.id);
    if (orphanIds.length > 0) await this.prisma.subjectTermResult.deleteMany({ where: { id: { in: orphanIds } } });
  }

  /**
   * PRD §3.6 (added post-Phase-4): whichever term is chronologically last in
   * its academic session (by Term.startDate, not by name — a school isn't
   * assumed to run exactly 3 terms) grades each subject on the average of
   * that subject's SubjectTermResult.totalScore across every term in the
   * session that has one (a missing term is excluded from the average, not
   * treated as zero) — not that term's own total in isolation. Returns null
   * for any term that isn't the session's last, so the caller knows to keep
   * using the term's own SubjectTermResult data untouched.
   *
   * "Reportable" subjects only (subject.parentSubjectId === null) — a
   * grouped subject's children aren't separately annualized, same
   * "never double-count a group's children alongside its parent" rule as
   * the regular overall-average calc.
   *
   * Position is ranked against classmates in the same ClassArm the student
   * was in for that subject (their most recent — i.e. current-term —
   * ClassArm if available), each ranked by their own annual average, not a
   * single term's total.
   */
  async computeAnnualSummary(studentId: string, termId: string): Promise<AnnualSummary | null> {
    const term = await this.prisma.term.findUniqueOrThrow({ where: { id: termId } });
    const sessionTerms = await this.prisma.term.findMany({
      where: { academicSessionId: term.academicSessionId },
      orderBy: { startDate: "asc" },
    });
    const currentIndex = sessionTerms.findIndex((t) => t.id === termId);
    const isLastTerm = currentIndex === sessionTerms.length - 1;
    if (!isLastTerm) return null;

    const sessionTermIds = sessionTerms.map((t) => t.id);

    const ownResults = await this.prisma.subjectTermResult.findMany({
      where: { studentId, termId: { in: sessionTermIds } },
      include: { subject: true },
    });
    const reportable = ownResults.filter((r) => r.subject.parentSubjectId === null);
    if (reportable.length === 0) return null;

    const gradeScales = await this.fetchGradeScaleRows();

    const bySubject = new Map<string, { classArmId: string; totals: number[] }>();
    for (const result of reportable) {
      const entry = bySubject.get(result.subjectId) ?? { classArmId: result.classArmId, totals: [] };
      entry.totals.push(Number(result.totalScore));
      if (result.termId === termId) entry.classArmId = result.classArmId;
      bySubject.set(result.subjectId, entry);
    }

    const subjects: AnnualSubjectSummary[] = [];
    for (const [subjectId, { classArmId, totals }] of bySubject) {
      const average = totals.reduce((sum, value) => sum + value, 0) / totals.length;

      const classmateResults = await this.prisma.subjectTermResult.findMany({
        where: { subjectId, classArmId, termId: { in: sessionTermIds } },
        select: { studentId: true, totalScore: true },
      });
      const classmateTotals = new Map<string, number[]>();
      for (const classmateResult of classmateResults) {
        const list = classmateTotals.get(classmateResult.studentId) ?? [];
        list.push(Number(classmateResult.totalScore));
        classmateTotals.set(classmateResult.studentId, list);
      }
      const rankable = [...classmateTotals.entries()].map(([id, values]) => ({
        id,
        totalScore: values.reduce((sum, value) => sum + value, 0) / values.length,
      }));
      const positions = assignPositions(rankable);

      const { grade, remark } = findGradeScaleMatch(gradeScales, average);
      subjects.push({ subjectId, average, grade, remark, position: positions.get(studentId) ?? null });
    }

    const overallAverage = subjects.reduce((sum, s) => sum + s.average, 0) / subjects.length;
    const { grade: overallGrade, remark: overallRemark } = findGradeScaleMatch(gradeScales, overallAverage);

    return { subjects, overallAverage, overallGrade, overallRemark };
  }

  /**
   * Child subjects of `groupSubjectId` disabled for this specific
   * (classLevelCategory, termId) via ClassSubjectTermStatus — only the
   * group's own ClassSubject row exists (its children don't get their own,
   * see the ClassSubjectTermStatus model comment in schema.prisma), so the
   * lookup goes: group subject -> its ClassSubject row for this class group
   * -> any ClassSubjectTermStatus rows against it for this term. Public —
   * ReportCardProcessor's per-component weighting (report-card.processor.ts)
   * reuses this rather than duplicating the same lookup.
   */
  async disabledChildSubjectIds(
    groupSubjectId: string,
    classLevelCategory: ClassLevelCategory,
    termId: string,
  ): Promise<Set<string>> {
    const classSubject = await this.prisma.classSubject.findUnique({
      where: { classLevelCategory_subjectId: { classLevelCategory, subjectId: groupSubjectId } },
    });
    if (!classSubject) return new Set();

    const statuses = await this.prisma.classSubjectTermStatus.findMany({
      where: { classSubjectId: classSubject.id, termId, isActive: false },
      select: { subjectId: true },
    });
    return new Set(statuses.map((s) => s.subjectId));
  }

  // Prisma's Decimal type isn't the plain `number` findGradeScaleMatch (in
  // @school/types, framework-free) expects. Public — ReportCardProcessor
  // reuses this rather than duplicating the Decimal-to-number mapping.
  async fetchGradeScaleRows() {
    const scales = await this.prisma.gradeScale.findMany();
    return scales.map((scale) => ({
      minScore: Number(scale.minScore),
      maxScore: Number(scale.maxScore),
      grade: scale.grade,
      remark: scale.remark,
    }));
  }
}
