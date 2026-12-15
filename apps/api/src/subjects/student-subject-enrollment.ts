import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import {
  ClassLevelCategory,
  ClassSubject,
  EnrollmentStatus,
  Prisma,
  SubjectType,
  StudentStatus,
  TermReportCardStatus,
  TermReportCardType,
} from "@prisma/client";
import { QUEUE_NAMES, type SubjectTermResultRecomputeJob } from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { canAccessStudent } from "../common/student-access";
import { CreateBulkEnrollmentDto, CreateEnrollmentDto } from "./dto/student-subject-enrollment.dto";
import { ClassSubjectTermStatusService } from "./class-subject-term-status";
import { ClassSubjectLevelStatusService } from "./class-subject-level-status";
import { Audited } from "../audit/audited.decorator";

type Tx = Prisma.TransactionClient;

/**
 * Subject ids whose ACTIVE enrollment covers `subject` for scoring/homework:
 * the subject itself plus, for a child subject, its group parent. Students
 * are enrolled in the group (ClassSubject points at the group, so auto-enroll
 * creates exactly that row), never in each child — and the report pipeline
 * (SubjectTermResultService, the mid-term report processor) already expands
 * a group enrollment into its children. So don't "fix" this by backfilling
 * child enrollments: those readers would then count each child twice.
 */
export function coveringEnrollmentSubjectIds(subject: { id: string; parentSubjectId: string | null }): string[] {
  return subject.parentSubjectId ? [subject.id, subject.parentSubjectId] : [subject.id];
}

/**
 * PRD §3.3 applicability rules engine:
 *  - COMPULSORY: auto-applies to every student in the assigned class.
 *  - GENERAL: available to any student in the assigned class; opt-in.
 *  - DEPARTMENT: only students whose StudentDepartment matches the
 *    ClassSubject's department may enroll; only valid for
 *    ClassLevel.category = SSS.
 * `resolveEffectiveType` is the single place both the auto-enroll hook
 * (student.ts's create/update) and explicit enroll() consult, so they can't
 * drift on how a ClassSubject's type is read.
 */
@Injectable()
export class StudentSubjectEnrollmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly classSubjectTermStatus: ClassSubjectTermStatusService,
    private readonly classSubjectLevelStatus: ClassSubjectLevelStatusService,
    @InjectQueue(QUEUE_NAMES.SUBJECT_TERM_RESULT_RECOMPUTE)
    private readonly recomputeQueue: Queue<SubjectTermResultRecomputeJob>,
  ) {}

  resolveEffectiveType(classSubject: ClassSubject | null): SubjectType | null {
    return classSubject?.type ?? null;
  }

  /**
   * Class-assignment hook (PRD §3.3): called from StudentService.create/update
   * whenever a student's currentClassId is set, inside the same transaction
   * — never opens its own. Auto-creates/reactivates a StudentSubjectEnrollment
   * for every subject that resolves to COMPULSORY for that class this session.
   */
  async syncCompulsoryEnrollmentsOnClassAssignment(
    tx: Tx,
    params: { studentId: string; classArmId: string },
  ): Promise<void> {
    const classArm = await tx.classArm.findUniqueOrThrow({
      where: { id: params.classArmId },
      include: { classLevel: true },
    });

    // No enforced "current term" concept exists yet (Term.isCurrent has no
    // singleton guarantee, unlike AcademicSession.isCurrent) — a known,
    // pre-existing gap. Without a current term to stamp, auto-enrollment is
    // a no-op rather than guessing which term applies.
    const term = await tx.term.findFirst({ where: { academicSessionId: classArm.academicSessionId, isCurrent: true } });
    if (!term) return;

    await this.moveTermResultsToClassArm(tx, params.studentId, term.id, classArm);

    const classSubjects = await tx.classSubject.findMany({
      where: { classLevelCategory: classArm.classLevel.category },
      include: { subject: true },
    });

    // A per-student exemption (StudentSubjectExemption, created by drop())
    // overrides COMPULSORY — without this check every profile save would
    // silently reactivate a compulsory subject the student was excused from.
    const exemptSubjectIds = new Set(
      (
        await tx.studentSubjectExemption.findMany({ where: { studentId: params.studentId }, select: { subjectId: true } })
      ).map((e) => e.subjectId),
    );

    for (const classSubject of classSubjects) {
      if (!classSubject.subject.isActive) continue;

      const effectiveType = this.resolveEffectiveType(classSubject);
      if (effectiveType !== SubjectType.COMPULSORY) continue;
      if (exemptSubjectIds.has(classSubject.subjectId)) continue;

      const status = await tx.classSubjectTermStatus.findUnique({
        where: {
          classSubjectId_subjectId_termId: {
            classSubjectId: classSubject.id,
            subjectId: classSubject.subjectId,
            termId: term.id,
          },
        },
      });
      if (status && !status.isActive) continue;

      const levelStatus = await tx.classSubjectLevelStatus.findUnique({
        where: {
          classSubjectId_classLevelId: {
            classSubjectId: classSubject.id,
            classLevelId: classArm.classLevelId,
          },
        },
      });
      if (levelStatus && !levelStatus.isActive) continue;

      await tx.studentSubjectEnrollment.upsert({
        where: {
          studentId_subjectId_academicSessionId_termId: {
            studentId: params.studentId,
            subjectId: classSubject.subjectId,
            academicSessionId: classArm.academicSessionId,
            termId: term.id,
          },
        },
        create: {
          studentId: params.studentId,
          subjectId: classSubject.subjectId,
          classArmId: params.classArmId,
          academicSessionId: classArm.academicSessionId,
          termId: term.id,
          status: EnrollmentStatus.ACTIVE,
        },
        update: { status: EnrollmentStatus.ACTIVE, classArmId: params.classArmId },
      });
    }

    // A class change leaves the old class's enrollments behind — the upsert
    // above only reaches subjects the new class also has as COMPULSORY. Left
    // ACTIVE on the old arm, they keep showing the old class's homework and
    // put the old subjects on the full-term report (which reads every
    // SubjectTermResult for the student+term, not just the current arm's).
    // Move the ones that still apply to the new class (e.g. an elective after
    // an arm change within the same category); drop the rest along with
    // their term results, which no aggregation would ever refresh again.
    const leftovers = await tx.studentSubjectEnrollment.findMany({
      where: {
        studentId: params.studentId,
        termId: term.id,
        status: EnrollmentStatus.ACTIVE,
        classArmId: { not: params.classArmId },
      },
      select: { id: true, subjectId: true, classArmId: true, subject: { select: { childSubjects: { select: { id: true } } } } },
    });
    for (const enrollment of leftovers) {
      const classSubject = classSubjects.find((cs) => cs.subjectId === enrollment.subjectId);
      const levelStatus = classSubject
        ? await tx.classSubjectLevelStatus.findUnique({
            where: {
              classSubjectId_classLevelId: { classSubjectId: classSubject.id, classLevelId: classArm.classLevelId },
            },
          })
        : null;
      const stillApplies = classSubject?.subject.isActive && !(levelStatus && !levelStatus.isActive);

      if (stillApplies) {
        await tx.studentSubjectEnrollment.update({ where: { id: enrollment.id }, data: { classArmId: params.classArmId } });
        continue;
      }
      await tx.studentSubjectEnrollment.update({ where: { id: enrollment.id }, data: { status: EnrollmentStatus.DROPPED } });
      await tx.subjectTermResult.deleteMany({
        where: {
          studentId: params.studentId,
          termId: term.id,
          classArmId: enrollment.classArmId,
          subjectId: { in: [enrollment.subjectId, ...enrollment.subject.childSubjects.map((c) => c.id)] },
        },
      });
    }
  }

  /**
   * A class change moves the student's enrollments to the new arm (the
   * upsert below, and the leftovers pass), but a SubjectTermResult row keeps
   * the arm it was computed for, and the old arm's report cards count it in
   * that subject's lowest/highest score. A row left in another class group
   * is deleted: that group's assessment components never apply to the new
   * class, and if the new group has none (Reception) nothing would ever
   * overwrite it, so a student with no scores showed as a 0 among his old
   * classmates. A row from another arm of the same group still holds valid
   * scores, so it follows the student, with its position cleared until the
   * next aggregation re-ranks it. Report cards are flagged on both sides.
   */
  private async moveTermResultsToClassArm(
    tx: Tx,
    studentId: string,
    termId: string,
    classArm: { id: string; classLevel: { category: ClassLevelCategory } },
  ): Promise<void> {
    const stale = await tx.subjectTermResult.findMany({
      where: { studentId, termId, classArmId: { not: classArm.id } },
      select: { id: true, subjectId: true, classArmId: true, classArm: { select: { classLevel: { select: { category: true } } } } },
    });
    if (stale.length === 0) return;

    const otherGroup = stale.filter((r) => r.classArm.classLevel.category !== classArm.classLevel.category);
    const sameGroup = stale.filter((r) => r.classArm.classLevel.category === classArm.classLevel.category);
    if (otherGroup.length > 0) {
      await tx.subjectTermResult.deleteMany({ where: { id: { in: otherGroup.map((r) => r.id) } } });
    }
    if (sameGroup.length > 0) {
      await tx.subjectTermResult.updateMany({
        where: { id: { in: sameGroup.map((r) => r.id) } },
        data: { classArmId: classArm.id, position: null },
      });
    }

    await this.flagReportCardsForRegeneration(tx, studentId, termId, "Student changed class");
    // Former classmates' lowest/highest scores (and positions) included this student.
    await tx.termReportCard.updateMany({
      where: {
        termId,
        reportType: TermReportCardType.FULL_TERM,
        status: { in: [TermReportCardStatus.READY, TermReportCardStatus.PUBLISHED] },
        student: {
          subjectTermResults: {
            some: { termId, OR: stale.map((r) => ({ subjectId: r.subjectId, classArmId: r.classArmId })) },
          },
        },
      },
      data: { needsRegeneration: true, staleReason: "A classmate changed class", staleSince: new Date() },
    });
  }

  /**
   * ClassSubjectService.create/update hook: syncCompulsoryEnrollmentsOnClassAssignment
   * only runs at class-assignment time, so a ClassSubject that transitions
   * to (or is created as) COMPULSORY after students are already sitting in
   * that class category would otherwise never backfill them — this closes
   * that gap by walking every currently-assigned student for the one
   * ClassSubject instead of every ClassSubject for one student. Recompute is
   * always queued (unlike the assignment-time sync, where a freshly-assigned
   * student can't yet have scores) since ScoreEntry rows may already exist
   * for the subject from before the type change.
   */
  async syncEnrollmentsForClassSubject(classSubjectId: string): Promise<void> {
    const classSubject = await this.prisma.classSubject.findUniqueOrThrow({
      where: { id: classSubjectId },
      include: { subject: true },
    });
    if (!classSubject.subject.isActive) return;
    if (this.resolveEffectiveType(classSubject) !== SubjectType.COMPULSORY) return;

    const students = await this.prisma.studentProfile.findMany({
      where: { status: StudentStatus.ACTIVE, currentClass: { classLevel: { category: classSubject.classLevelCategory } } },
      include: { currentClass: true },
    });
    // Same per-student exemption override as the class-assignment sync.
    const exemptStudentIds = new Set(
      (
        await this.prisma.studentSubjectExemption.findMany({
          where: { subjectId: classSubject.subjectId },
          select: { studentId: true },
        })
      ).map((e) => e.studentId),
    );

    for (const student of students) {
      const classArm = student.currentClass;
      if (!classArm) continue;
      if (exemptStudentIds.has(student.id)) continue;

      const term = await this.prisma.term.findFirst({
        where: { academicSessionId: classArm.academicSessionId, isCurrent: true },
      });
      if (!term) continue;

      const status = await this.prisma.classSubjectTermStatus.findUnique({
        where: {
          classSubjectId_subjectId_termId: {
            classSubjectId: classSubject.id,
            subjectId: classSubject.subjectId,
            termId: term.id,
          },
        },
      });
      if (status && !status.isActive) continue;

      const levelStatus = await this.prisma.classSubjectLevelStatus.findUnique({
        where: {
          classSubjectId_classLevelId: {
            classSubjectId: classSubject.id,
            classLevelId: classArm.classLevelId,
          },
        },
      });
      if (levelStatus && !levelStatus.isActive) continue;

      await this.prisma.studentSubjectEnrollment.upsert({
        where: {
          studentId_subjectId_academicSessionId_termId: {
            studentId: student.id,
            subjectId: classSubject.subjectId,
            academicSessionId: classArm.academicSessionId,
            termId: term.id,
          },
        },
        create: {
          studentId: student.id,
          subjectId: classSubject.subjectId,
          classArmId: classArm.id,
          academicSessionId: classArm.academicSessionId,
          termId: term.id,
          status: EnrollmentStatus.ACTIVE,
        },
        update: { status: EnrollmentStatus.ACTIVE, classArmId: classArm.id },
      });

      await this.recomputeQueue.add("recompute", {
        studentId: student.id,
        subjectId: classSubject.subjectId,
        classArmId: classArm.id,
        termId: term.id,
      });
    }
  }

  /**
   * Term.setCurrent() hook: syncCompulsoryEnrollmentsOnClassAssignment
   * silently no-ops for a student created/assigned while no term is current
   * yet (see its comment), and that student is never revisited unless
   * someone later happens to create/edit the specific ClassSubject they
   * missed — syncEnrollmentsForClassSubject's per-subject backfill has no
   * reason to re-run otherwise. Once a term IS marked current, sweep every
   * COMPULSORY ClassSubject so anyone stranded during that gap gets caught
   * up immediately instead of depending on an unrelated future edit.
   */
  async syncAllCompulsoryEnrollmentsForCurrentTerm(): Promise<void> {
    const compulsoryClassSubjects = await this.prisma.classSubject.findMany({
      where: { type: SubjectType.COMPULSORY },
      select: { id: true },
    });
    for (const { id } of compulsoryClassSubjects) {
      await this.syncEnrollmentsForClassSubject(id);
    }
  }

  /** Explicit GENERAL/DEPARTMENT opt-in (PRD FR2.5). */
  async enroll(dto: CreateEnrollmentDto) {
    const classArm = await this.prisma.classArm.findUniqueOrThrow({
      where: { id: dto.classArmId },
      include: { classLevel: true },
    });

    const classSubject = await this.prisma.classSubject.findUnique({
      where: {
        classLevelCategory_subjectId: {
          classLevelCategory: classArm.classLevel.category,
          subjectId: dto.subjectId,
        },
      },
    });
    if (!classSubject) {
      throw new NotFoundException("This subject is not assigned to that class");
    }

    const effectiveType = this.resolveEffectiveType(classSubject);

    if (effectiveType === SubjectType.COMPULSORY) {
      throw new BadRequestException(
        "Compulsory subjects auto-enroll on class assignment — they can't be opted into manually",
      );
    }

    if (effectiveType === SubjectType.DEPARTMENT) {
      if (classArm.classLevel.category !== ClassLevelCategory.SSS) {
        throw new BadRequestException("Department-restricted subjects are only available to SSS class levels");
      }
      const studentDepartment = await this.prisma.studentDepartment.findUnique({
        where: { studentId_academicSessionId: { studentId: dto.studentId, academicSessionId: dto.academicSessionId } },
      });
      if (!studentDepartment || studentDepartment.departmentId !== classSubject.departmentId) {
        throw new BadRequestException("Student's department does not match this subject's department");
      }
    }

    await this.classSubjectTermStatus.assertActiveForTerm({
      subjectId: dto.subjectId,
      classLevelCategory: classArm.classLevel.category,
      termId: dto.termId,
    });
    await this.classSubjectLevelStatus.assertActiveForClassLevel({
      subjectId: dto.subjectId,
      classLevelCategory: classArm.classLevel.category,
      classLevelId: classArm.classLevelId,
    });

    const enrollment = await this.prisma.studentSubjectEnrollment.upsert({
      where: {
        studentId_subjectId_academicSessionId_termId: {
          studentId: dto.studentId,
          subjectId: dto.subjectId,
          academicSessionId: dto.academicSessionId,
          termId: dto.termId,
        },
      },
      create: { ...dto, status: EnrollmentStatus.ACTIVE },
      update: { status: EnrollmentStatus.ACTIVE, classArmId: dto.classArmId },
    });

    // Fire-and-forget: refreshes SubjectTermResult for just this
    // student+subject+term immediately, rather than waiting on the next
    // assessment-schedule-sweep tick (which may not fire again for this
    // group at all — see SubjectTermResultService.recomputeForStudentSubjectTerm).
    await this.recomputeQueue.add("recompute", {
      studentId: dto.studentId,
      subjectId: dto.subjectId,
      classArmId: dto.classArmId,
      termId: dto.termId,
    });

    return enrollment;
  }

  /**
   * Same GENERAL/DEPARTMENT opt-in as enroll(), for several subjects in one
   * request — resolves each subjectId through the unchanged single-subject
   * enroll() and reports per-subject outcomes rather than aborting the
   * whole batch, same "batch op, partial-result summary" shape as
   * InvoiceService.generate. enroll() has no transaction wrapper of its
   * own today, so looping it here doesn't remove any atomicity that
   * existed before.
   */
  async enrollMany(dto: CreateBulkEnrollmentDto): Promise<{
    enrolled: string[];
    failed: { subjectId: string; error: string }[];
  }> {
    const enrolled: string[] = [];
    const failed: { subjectId: string; error: string }[] = [];

    for (const subjectId of dto.subjectIds) {
      try {
        await this.enroll({
          studentId: dto.studentId,
          subjectId,
          classArmId: dto.classArmId,
          academicSessionId: dto.academicSessionId,
          termId: dto.termId,
        });
        enrolled.push(subjectId);
      } catch (err) {
        failed.push({ subjectId, error: err instanceof Error ? err.message : "Unknown error" });
      }
    }

    return { enrolled, failed };
  }

  /**
   * Drops one enrollment. Beyond the status flip:
   *  - a COMPULSORY subject also records a StudentSubjectExemption, so the
   *    compulsory auto-enroll syncs don't reactivate it later;
   *  - the student's SubjectTermResult rows for the subject (and a group's
   *    children) in that term are deleted — the full-term report lists every
   *    SubjectTermResult for the student+term regardless of enrollment, same
   *    reason the class-change path above deletes them;
   *  - any already-generated report card for that student+term is flagged
   *    needsRegeneration (the subject list it printed is now wrong), which
   *    is what surfaces ReportCardListing's Regenerate button.
   */
  async drop(id: string) {
    const enrollment = await this.prisma.studentSubjectEnrollment.findUnique({
      where: { id },
      include: {
        classArm: { include: { classLevel: true } },
        subject: { select: { childSubjects: { select: { id: true } } } },
      },
    });
    if (!enrollment) throw new NotFoundException("Subject enrollment not found");
    const { classArm, subject, ...row } = enrollment;
    if (row.status === EnrollmentStatus.DROPPED) return { ...row, exempted: false, reportCardsFlagged: 0 };

    const classSubject = await this.prisma.classSubject.findUnique({
      where: {
        classLevelCategory_subjectId: { classLevelCategory: classArm.classLevel.category, subjectId: row.subjectId },
      },
    });
    const exempted = this.resolveEffectiveType(classSubject) === SubjectType.COMPULSORY;

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.studentSubjectEnrollment.update({
        where: { id },
        data: { status: EnrollmentStatus.DROPPED },
      });
      if (exempted) {
        await tx.studentSubjectExemption.upsert({
          where: { studentId_subjectId: { studentId: row.studentId, subjectId: row.subjectId } },
          create: { studentId: row.studentId, subjectId: row.subjectId },
          update: {},
        });
      }
      await tx.subjectTermResult.deleteMany({
        where: {
          studentId: row.studentId,
          termId: row.termId,
          subjectId: { in: [row.subjectId, ...subject.childSubjects.map((c) => c.id)] },
        },
      });
      const reportCardsFlagged = await this.flagReportCardsForRegeneration(tx, row.studentId, row.termId, "Subject dropped");
      return { ...updated, exempted, reportCardsFlagged };
    });
  }

  /**
   * Undoes drop(): reactivates a DROPPED enrollment. A GENERAL/DEPARTMENT
   * subject goes through enroll() unchanged (department/term/level gates
   * included). A COMPULSORY one can't — enroll() rejects compulsory opt-in —
   * so it's handled here: same per-term/per-level applicability gates, the
   * StudentSubjectExemption is removed so the auto-enroll syncs own it
   * again, and a recompute is queued the same way enroll() does. Either way
   * the term's existing report cards are flagged for regeneration.
   */
  async restore(id: string) {
    const enrollment = await this.prisma.studentSubjectEnrollment.findUnique({
      where: { id },
      include: { classArm: { include: { classLevel: true } } },
    });
    if (!enrollment) throw new NotFoundException("Subject enrollment not found");
    const { classArm, ...row } = enrollment;
    if (row.status === EnrollmentStatus.ACTIVE) return { ...row, reportCardsFlagged: 0 };

    const classSubject = await this.prisma.classSubject.findUnique({
      where: {
        classLevelCategory_subjectId: { classLevelCategory: classArm.classLevel.category, subjectId: row.subjectId },
      },
    });
    if (!classSubject) throw new NotFoundException("This subject is no longer assigned to that class");

    const target = {
      studentId: row.studentId,
      subjectId: row.subjectId,
      classArmId: row.classArmId,
      academicSessionId: row.academicSessionId,
      termId: row.termId,
    };

    if (this.resolveEffectiveType(classSubject) !== SubjectType.COMPULSORY) {
      const restored = await this.enroll(target);
      const reportCardsFlagged = await this.flagReportCardsForRegeneration(
        this.prisma,
        row.studentId,
        row.termId,
        "Subject restored",
      );
      return { ...restored, reportCardsFlagged };
    }

    await this.classSubjectTermStatus.assertActiveForTerm({
      subjectId: row.subjectId,
      classLevelCategory: classArm.classLevel.category,
      termId: row.termId,
    });
    await this.classSubjectLevelStatus.assertActiveForClassLevel({
      subjectId: row.subjectId,
      classLevelCategory: classArm.classLevel.category,
      classLevelId: classArm.classLevelId,
    });

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.studentSubjectExemption.deleteMany({ where: { studentId: row.studentId, subjectId: row.subjectId } });
      const restored = await tx.studentSubjectEnrollment.update({
        where: { id },
        data: { status: EnrollmentStatus.ACTIVE },
      });
      const reportCardsFlagged = await this.flagReportCardsForRegeneration(tx, row.studentId, row.termId, "Subject restored");
      return { ...restored, reportCardsFlagged };
    });

    await this.recomputeQueue.add("recompute", {
      studentId: row.studentId,
      subjectId: row.subjectId,
      classArmId: row.classArmId,
      termId: row.termId,
    });
    return result;
  }

  /**
   * A ClassSubject was deleted, or disabled for one ClassLevel: the subject
   * no longer applies to those students. Deletes their current-term
   * enrollments and the matching SubjectTermResult rows (a group's children
   * included), and flags their report cards for regeneration. Without this
   * the rows outlived the assignment, and the full-term report (which lists
   * every SubjectTermResult for the student+term) kept printing the subject
   * at 0. Earlier terms are left as they were reported.
   */
  async withdrawClassSubject(params: {
    subjectId: string;
    classLevelCategory: ClassLevelCategory;
    classLevelId?: string;
  }): Promise<{ enrollmentsRemoved: number; reportCardsFlagged: number }> {
    const enrollments = await this.prisma.studentSubjectEnrollment.findMany({
      where: {
        subjectId: params.subjectId,
        term: { isCurrent: true },
        classArm: {
          classLevel: params.classLevelId ? { id: params.classLevelId } : { category: params.classLevelCategory },
        },
      },
      select: { id: true, studentId: true, termId: true, subject: { select: { childSubjects: { select: { id: true } } } } },
    });
    if (enrollments.length === 0) return { enrollmentsRemoved: 0, reportCardsFlagged: 0 };

    return this.prisma.$transaction(async (tx) => {
      await tx.studentSubjectEnrollment.deleteMany({ where: { id: { in: enrollments.map((e) => e.id) } } });
      let reportCardsFlagged = 0;
      for (const enrollment of enrollments) {
        await tx.subjectTermResult.deleteMany({
          where: {
            studentId: enrollment.studentId,
            termId: enrollment.termId,
            subjectId: { in: [params.subjectId, ...enrollment.subject.childSubjects.map((c) => c.id)] },
          },
        });
        reportCardsFlagged += await this.flagReportCardsForRegeneration(
          tx,
          enrollment.studentId,
          enrollment.termId,
          "Subject removed from class",
        );
      }
      return { enrollmentsRemoved: enrollments.length, reportCardsFlagged };
    });
  }

  /**
   * Same flag SubjectTermResultService.recomputeForStudentSubjectTerm sets
   * (worker) — flagged, not silently regenerated, so an Admin decides when
   * to reissue a report a parent may already have seen.
   */
  private async flagReportCardsForRegeneration(
    client: Tx | PrismaService,
    studentId: string,
    termId: string,
    reason: string,
  ): Promise<number> {
    const { count } = await client.termReportCard.updateMany({
      where: { studentId, termId, status: { in: [TermReportCardStatus.READY, TermReportCardStatus.PUBLISHED] } },
      data: { needsRegeneration: true, staleReason: reason, staleSince: new Date() },
    });
    return count;
  }

  async findForStudent(studentId: string, filters: { academicSessionId?: string; termId?: string }) {
    const [rows, exemptions] = await Promise.all([
      this.prisma.studentSubjectEnrollment.findMany({
        where: { studentId, academicSessionId: filters.academicSessionId, termId: filters.termId },
        include: { subject: true },
        orderBy: { createdAt: "asc" },
      }),
      this.prisma.studentSubjectExemption.findMany({ where: { studentId }, select: { subjectId: true } }),
    ]);
    const exemptSubjectIds = new Set(exemptions.map((e) => e.subjectId));
    // `exempt` = dropped AND excused from a compulsory subject (so the UI can
    // tell an exemption from an ordinary dropped elective).
    return rows.map((row) => ({
      ...row,
      exempt: row.status === EnrollmentStatus.DROPPED && exemptSubjectIds.has(row.subjectId),
    }));
  }

  // Same visibility rule as the student profile page itself
  // (StudentService.findOneForUser) — if you can't view the student, you
  // can't view their subjects either.
  async findForStudentAsUser(
    studentId: string,
    filters: { academicSessionId?: string; termId?: string },
    user: RequestUser,
  ) {
    const student = await this.prisma.studentProfile.findUnique({
      where: { id: studentId },
      select: {
        userId: true,
        status: true,
        currentClassId: true,
        currentClass: { select: { classLevel: { select: { category: true } } } },
        guardians: { select: { parentId: true } },
      },
    });
    if (!student) throw new NotFoundException("Student not found");

    if (!(await canAccessStudent(this.prisma, student, user))) {
      throw new ForbiddenException("Insufficient permissions to view this student's subject enrollments");
    }

    return this.findForStudent(studentId, filters);
  }
}

@Controller("student-subject-enrollments")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class StudentSubjectEnrollmentController {
  constructor(private readonly service: StudentSubjectEnrollmentService) {}

  @Post()
  @CheckPolicies((ability) => ability.can("manage", "StudentSubjectEnrollment"))
  @Audited("StudentSubjectEnrollment")
  enroll(@Body() dto: CreateEnrollmentDto) {
    return this.service.enroll(dto);
  }

  @Post("bulk")
  @CheckPolicies((ability) => ability.can("manage", "StudentSubjectEnrollment"))
  @Audited("StudentSubjectEnrollment")
  enrollMany(@Body() dto: CreateBulkEnrollmentDto) {
    return this.service.enrollMany(dto);
  }

  @Get()
  findForStudent(
    @Query("studentId") studentId: string,
    @CurrentUser() user: RequestUser,
    @Query("academicSessionId") academicSessionId?: string,
    @Query("termId") termId?: string,
  ) {
    return this.service.findForStudentAsUser(studentId, { academicSessionId, termId }, user);
  }

  @Patch(":id/drop")
  @CheckPolicies((ability) => ability.can("manage", "StudentSubjectEnrollment"))
  @Audited("StudentSubjectEnrollment", "studentSubjectEnrollment")
  drop(@Param("id") id: string) {
    return this.service.drop(id);
  }

  @Patch(":id/restore")
  @CheckPolicies((ability) => ability.can("manage", "StudentSubjectEnrollment"))
  @Audited("StudentSubjectEnrollment", "studentSubjectEnrollment")
  restore(@Param("id") id: string) {
    return this.service.restore(id);
  }
}
