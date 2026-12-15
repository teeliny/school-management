import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Post, Query, Req, UseGuards } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { AssessmentComponentStatus, AssignmentType, type ClassLevelCategory, EnrollmentStatus } from "@prisma/client";
import { QUEUE_NAMES, type SubjectTermResultRecomputeJob } from "@school/types";
import { studentInTermWhere } from "../common/student-status-scope";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { AbilityFactory } from "../casl/ability.factory";
import { StaffAssignmentService } from "../staff-assignments/staff-assignment";
import { ClassSubjectTermStatusService } from "../subjects/class-subject-term-status";
import { ClassSubjectLevelStatusService } from "../subjects/class-subject-level-status";
import { coveringEnrollmentSubjectIds } from "../subjects/student-subject-enrollment";
import { resolvePrincipalHeadteacherCategories } from "../common/class-level-category-scope";
import { Audited } from "../audit/audited.decorator";
import type { AuditRequestOverrides } from "../audit/audit.interceptor";
import { CreateScoreEntryDto } from "./dto/score-entry.dto";

@Injectable()
export class ScoreEntryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly staffAssignments: StaffAssignmentService,
    private readonly classSubjectTermStatus: ClassSubjectTermStatusService,
    private readonly classSubjectLevelStatus: ClassSubjectLevelStatusService,
    @InjectQueue(QUEUE_NAMES.SUBJECT_TERM_RESULT_RECOMPUTE)
    private readonly recomputeQueue: Queue<SubjectTermResultRecomputeJob>,
  ) {}

  /**
   * PRD §3.6/FR4.2: only the SUBJECT_TEACHER assigned to this exact
   * subject+classArm, and only while the component is OPEN — or Admin/
   * Super-Admin, any time, as override. `enteredByStaffId` is left null for
   * an override entered by someone with no StaffProfile.
   */
  // `sourceHomeworkId` is set only by HomeworkService.transferToGradebook
  // (PRD §3.6a); every manual gradebook write leaves it null, which also
  // clears a prior homework provenance on correction.
  async enter(dto: CreateScoreEntryDto, user: RequestUser, isOverride: boolean, sourceHomeworkId: string | null = null) {
    let enteredByStaffId: string | null = null;

    const classArm = await this.prisma.classArm.findUniqueOrThrow({
      where: { id: dto.classArmId },
      include: { classLevel: true },
    });
    const component = await this.prisma.assessmentComponent.findUniqueOrThrow({
      where: { id: dto.assessmentComponentId },
    });
    const subject = await this.prisma.subject.findUniqueOrThrow({ where: { id: dto.subjectId } });

    // Applies regardless of override: a group subject (e.g. Basic Science and
    // Technology) is never scored directly — only its child subjects are.
    // The group's own SubjectTermResult is a weighted average of its
    // children (SubjectGroupWeight), computed by the worker at report time.
    if (subject.isGroup) {
      throw new BadRequestException(
        "Cannot enter a score directly against a group subject — enter scores against its child subjects instead",
      );
    }

    // component.maxScore is per-component, not a fixed value, so the upper
    // bound can't be a static @Max() on the DTO — it's checked here once the
    // component is loaded. @Min(0) on the DTO already covers the lower bound.
    if (dto.score > Number(component.maxScore)) {
      throw new BadRequestException(`Score cannot exceed this component's max score of ${component.maxScore}`);
    }

    // Applies regardless of override: an explicit per-term disable means the
    // subject doesn't apply to this class this term at all, not just "component
    // isn't open yet" — Admin re-enables it to unblock scoring again.
    await this.classSubjectTermStatus.assertActiveForTerm({
      subjectId: dto.subjectId,
      classLevelCategory: classArm.classLevel.category,
      termId: component.termId,
    });
    // Same "applies regardless of override" reasoning, one class-group level
    // down: a subject assigned to the NURSERY category can still be disabled
    // for one specific ClassLevel (e.g. "Nursery 1") while staying active for
    // another (e.g. "Nursery 2") in that same category.
    await this.classSubjectLevelStatus.assertActiveForClassLevel({
      subjectId: dto.subjectId,
      classLevelCategory: classArm.classLevel.category,
      classLevelId: classArm.classLevelId,
    });

    // Applies regardless of override, same as the two status checks above:
    // GENERAL/DEPARTMENT (elective) subjects only cover students who
    // explicitly opted in (StudentSubjectEnrollmentService.enroll) — a
    // COMPULSORY subject auto-enrolls everyone in the class instead, so this
    // is never a real block for the common case. This mirrors the enrollment
    // gate TermReportCardService.assertFullTermPublishGate already uses to
    // decide which subjects a student needs a result for; without it, a
    // ScoreEntry could be written for a subject the student never enrolled
    // in and would never surface in that completeness check.
    // A child subject (e.g. Basic Science) is covered by the student's
    // enrollment in its group (Basic Science and Technology).
    const enrollment = await this.prisma.studentSubjectEnrollment.findFirst({
      where: {
        studentId: dto.studentId,
        subjectId: { in: coveringEnrollmentSubjectIds(subject) },
        classArmId: dto.classArmId,
        termId: component.termId,
        status: EnrollmentStatus.ACTIVE,
      },
    });
    if (!enrollment) {
      throw new BadRequestException("This student is not actively enrolled in this subject for this class arm/term");
    }

    if (isOverride) {
      // A Principal/Headteacher's override reaches here via CASL's
      // unconditioned "manage ScoreEntry" grant (ability.factory.ts) — scope
      // it to their own section, same as the list/read side of this
      // resource. Admin/Super-Admin (resolvePrincipalHeadteacherCategories
      // returns null for them) stay unrestricted.
      const categories = resolvePrincipalHeadteacherCategories(user);
      if (categories && !categories.includes(classArm.classLevel.category)) {
        throw new ForbiddenException("This class is outside your assigned section");
      }
      const staffProfile = await this.prisma.staffProfile.findUnique({ where: { userId: user.id } });
      enteredByStaffId = staffProfile?.id ?? null;
    } else {
      const assignment = await this.staffAssignments.findActiveAssignment({
        userId: user.id,
        assignmentType: AssignmentType.SUBJECT_TEACHER,
        subjectId: dto.subjectId,
        classArmId: dto.classArmId,
      });
      if (!assignment) {
        throw new ForbiddenException("You are not the assigned subject teacher for this subject/class");
      }
      enteredByStaffId = assignment.staffId;

      if (component.status !== AssessmentComponentStatus.OPEN) {
        throw new BadRequestException("This assessment component is not open for score entry");
      }
    }

    const where = {
      studentId_subjectId_assessmentComponentId: {
        studentId: dto.studentId,
        subjectId: dto.subjectId,
        assessmentComponentId: dto.assessmentComponentId,
      },
    };
    // Read-only, purely so the controller can tell AuditInterceptor whether
    // this write is a first entry or a correction — this route has no :id,
    // only a composite natural key, so the interceptor's generic
    // :id-param before-fetch can't run here (see AuditRequestOverrides).
    // The actual write below stays a single atomic upsert either way.
    const before = await this.prisma.scoreEntry.findUnique({ where });

    const scoreEntry = await this.prisma.scoreEntry.upsert({
      where,
      create: { ...dto, enteredByStaffId, sourceHomeworkId },
      update: { score: dto.score, classArmId: dto.classArmId, enteredByStaffId, sourceHomeworkId },
    });

    // The worker aggregates SubjectTermResult once, when the class group's
    // last component closes. A score entered or corrected after that (an
    // Admin override) never reached the total, so the report kept the old
    // total, grade, position and the class's lowest/highest score (e.g. an
    // exam entered a day after closing left the total at the CA sum).
    // Recompute this student's result for the enrolled subject (the group,
    // for a child subject), which also re-ranks the arm and flags the cards.
    if (Number(before?.score ?? NaN) !== dto.score && (await this.resultsAggregated(component.termId, classArm.classLevel.category))) {
      await this.recomputeQueue.add("recompute", {
        studentId: dto.studentId,
        subjectId: enrollment.subjectId,
        classArmId: dto.classArmId,
        termId: component.termId,
        reason: "Score changed after results were computed",
      });
    }

    return { scoreEntry, before };
  }

  /** True once every component of the class group's term is CLOSED/PUBLISHED, i.e. the worker has aggregated it. */
  private async resultsAggregated(termId: string, classLevelCategory: ClassLevelCategory): Promise<boolean> {
    const open = await this.prisma.assessmentComponent.count({
      where: {
        termId,
        classLevelCategory,
        status: { notIn: [AssessmentComponentStatus.CLOSED, AssessmentComponentStatus.PUBLISHED] },
      },
    });
    return open === 0;
  }

  findAll(
    filters: { subjectId?: string; assessmentComponentId?: string; classArmId?: string; studentId?: string },
    user?: RequestUser,
  ) {
    const categories = user ? resolvePrincipalHeadteacherCategories(user) : null;
    return this.prisma.scoreEntry.findMany({
      where: {
        ...filters,
        ...(categories ? { classArm: { classLevel: { category: { in: categories } } } } : {}),
      },
      // Powers the gradebook's "from: <homework>" hint (PRD §3.6a).
      include: { sourceHomework: { select: { id: true, title: true } } },
      orderBy: { enteredAt: "desc" },
    });
  }

  // Powers the "X of Y students scored" indicator on the gradebook —
  // actively-enrolled roster size for this exact subject+term (not the whole
  // class arm — see the enrollment gate in enter() above) vs. how many of
  // them have a ScoreEntry for this exact subject+component, independent of
  // any search filter applied to the visible (paginated) student list.
  async summary(filters: { classArmId: string; subjectId: string; assessmentComponentId: string }) {
    const component = await this.prisma.assessmentComponent.findUniqueOrThrow({
      where: { id: filters.assessmentComponentId },
    });
    const subject = await this.prisma.subject.findUniqueOrThrow({ where: { id: filters.subjectId } });
    // Roster for the component's own term — someone who left after
    // completing it still counts (studentInTermWhere).
    const term = await this.prisma.term.findUniqueOrThrow({ where: { id: component.termId }, select: { endDate: true } });
    const inTerm = studentInTermWhere(term.endDate);
    const [enrolled, enteredCount] = await Promise.all([
      this.prisma.studentSubjectEnrollment.findMany({
        where: {
          classArmId: filters.classArmId,
          subjectId: { in: coveringEnrollmentSubjectIds(subject) },
          termId: component.termId,
          status: EnrollmentStatus.ACTIVE,
          student: inTerm,
        },
        select: { studentId: true },
        distinct: ["studentId"],
      }),
      this.prisma.scoreEntry.count({ where: { ...filters, student: inTerm } }),
    ]);
    return { totalStudents: enrolled.length, enteredCount };
  }
}

@Controller("score-entries")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class ScoreEntryController {
  constructor(
    private readonly service: ScoreEntryService,
    private readonly abilityFactory: AbilityFactory,
  ) {}

  // No :id route param (upsert keyed by studentId+subjectId+
  // assessmentComponentId), so AuditInterceptor's generic before-fetch
  // can't run here — instead the service tells us whether this was a first
  // entry or a correction, and we stash that on the request for the
  // interceptor to prefer over its own derivation (AuditRequestOverrides),
  // so a correction is logged as UPDATE with a real before-snapshot rather
  // than every submission looking like a CREATE.
  @Post()
  @Audited("ScoreEntry", "scoreEntry")
  async enter(@Body() dto: CreateScoreEntryDto, @CurrentUser() user: RequestUser, @Req() request: AuditRequestOverrides) {
    const ability = this.abilityFactory.createForUser(user);
    const isOverride = ability.can("manage", "ScoreEntry");
    const { scoreEntry, before } = await this.service.enter(dto, user, isOverride);
    request.auditAction = before ? "UPDATE" : "CREATE";
    request.auditBefore = before;
    return scoreEntry;
  }

  @Get()
  findAll(
    @CurrentUser() user: RequestUser,
    @Query("subjectId") subjectId?: string,
    @Query("assessmentComponentId") assessmentComponentId?: string,
    @Query("classArmId") classArmId?: string,
    @Query("studentId") studentId?: string,
  ) {
    return this.service.findAll({ subjectId, assessmentComponentId, classArmId, studentId }, user);
  }

  @Get("summary")
  summary(
    @Query("classArmId") classArmId: string,
    @Query("subjectId") subjectId: string,
    @Query("assessmentComponentId") assessmentComponentId: string,
  ) {
    return this.service.summary({ classArmId, subjectId, assessmentComponentId });
  }
}
