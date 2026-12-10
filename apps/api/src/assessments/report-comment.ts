import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Post, Query, UseGuards } from "@nestjs/common";
import { AssessmentComponentStatus, AssignmentType, ReportCommentType, ReportWindowStatus } from "@prisma/client";
import { studentInTermWhere } from "../common/student-status-scope";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { AbilityFactory } from "../casl/ability.factory";
import { StaffAssignmentService } from "../staff-assignments/staff-assignment";
import { resolvePrincipalHeadteacherCategories } from "../common/class-level-category-scope";
import { Audited } from "../audit/audited.decorator";
import { CreateReportCommentDto } from "./dto/report-comment.dto";

@Injectable()
export class ReportCommentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly staffAssignments: StaffAssignmentService,
  ) {}

  private assertSubjectIdConsistency(commentType: ReportCommentType, subjectId?: string) {
    if (commentType === ReportCommentType.SUBJECT && !subjectId) {
      throw new BadRequestException("subjectId is required for a SUBJECT comment");
    }
    if (commentType !== ReportCommentType.SUBJECT && subjectId) {
      throw new BadRequestException("subjectId is only valid for a SUBJECT comment");
    }
  }

  /**
   * PRD §3.6: only the assigned staff for the relevant scope may write —
   * SUBJECT (the subject teacher, gated on the term+classLevel's
   * AssessmentComponents all being CLOSED/PUBLISHED — the same "scoring is
   * effectively done" point SubjectTermResultService aggregates on, not a
   * ReportWindow), CLASS_TEACHER (the class teacher, gated on ReportWindow
   * being OPEN), PRINCIPAL (role-scoped only, no date gate; covers a
   * PRINCIPAL, HEADTEACHER, or VICE_PRINCIPAL StaffAssignment, per the
   * schema's ReportCommentType comment) — or Admin/Super-Admin, any time, as
   * override.
   */
  async write(dto: CreateReportCommentDto, user: RequestUser, isOverride: boolean) {
    const authorStaffId = await this.authorize(dto, user, isOverride);
    return this.save(dto, authorStaffId);
  }

  /**
   * Throws unless `user` may write this comment, and returns the staffId to
   * record as its author. Shared with CommentSuggestionService, so nobody
   * sees suggestions for a comment they couldn't save.
   */
  async authorize(
    dto: Pick<CreateReportCommentDto, "studentId" | "termId" | "commentType" | "subjectId">,
    user: RequestUser,
    isOverride: boolean,
  ): Promise<string | null> {
    this.assertSubjectIdConsistency(dto.commentType, dto.subjectId);

    let authorStaffId: string | null = null;

    if (isOverride) {
      // A Principal/Headteacher's write reaches here via CASL's
      // unconditioned "manage ReportComment" grant (ability.factory.ts) —
      // for any comment type, not just PRINCIPAL — so scope it to their own
      // section here rather than relying on the commentType-specific
      // PRINCIPAL branch below, which their override bypasses entirely.
      // Admin/Super-Admin (resolvePrincipalHeadteacherCategories returns
      // null for them) stay unrestricted.
      const categories = resolvePrincipalHeadteacherCategories(user);
      if (categories) {
        const student = await this.prisma.studentProfile.findUniqueOrThrow({
          where: { id: dto.studentId },
          include: { currentClass: { include: { classLevel: true } } },
        });
        if (!student.currentClass || !categories.includes(student.currentClass.classLevel.category)) {
          throw new ForbiddenException("This student is outside your assigned section");
        }
      }
      const staffProfile = await this.prisma.staffProfile.findUnique({ where: { userId: user.id } });
      authorStaffId = staffProfile?.id ?? null;
    } else if (dto.commentType === ReportCommentType.SUBJECT) {
      const student = await this.prisma.studentProfile.findUniqueOrThrow({
        where: { id: dto.studentId },
        include: { currentClass: { include: { classLevel: true } } },
      });
      if (!student.currentClass) {
        throw new BadRequestException("Student has no current class — cannot write a subject comment");
      }

      const assignment = await this.staffAssignments.findActiveAssignment({
        userId: user.id,
        assignmentType: AssignmentType.SUBJECT_TEACHER,
        subjectId: dto.subjectId,
        classArmId: student.currentClass.id,
      });
      if (!assignment) {
        throw new ForbiddenException("You are not the assigned subject teacher for this student's subject");
      }
      authorStaffId = assignment.staffId;

      const components = await this.prisma.assessmentComponent.findMany({
        where: { termId: dto.termId, classLevelCategory: student.currentClass.classLevel.category },
      });
      const allClosedOrPublished =
        components.length > 0 &&
        components.every(
          (c) => c.status === AssessmentComponentStatus.CLOSED || c.status === AssessmentComponentStatus.PUBLISHED,
        );
      if (!allClosedOrPublished) {
        throw new BadRequestException(
          "Subject comments open once every assessment component for this term/class group has closed",
        );
      }
    } else if (dto.commentType === ReportCommentType.CLASS_TEACHER) {
      const student = await this.prisma.studentProfile.findUniqueOrThrow({
        where: { id: dto.studentId },
        include: { currentClass: { include: { classLevel: true } } },
      });
      if (!student.currentClass) {
        throw new BadRequestException("Student has no current class — cannot write a class-teacher comment");
      }

      const assignment = await this.staffAssignments.findActiveAssignment({
        userId: user.id,
        assignmentType: AssignmentType.CLASS_TEACHER,
        classArmId: student.currentClass.id,
      });
      if (!assignment) {
        throw new ForbiddenException("You are not the class teacher for this student");
      }
      authorStaffId = assignment.staffId;

      const reportWindow = await this.prisma.reportWindow.findFirst({
        where: { termId: dto.termId, classLevelCategory: student.currentClass.classLevel.category },
      });
      if (!reportWindow || reportWindow.status !== ReportWindowStatus.OPEN) {
        throw new BadRequestException("The report window is not open for class-teacher comments");
      }
    } else {
      const principal = await this.staffAssignments.findActiveAssignment({
        userId: user.id,
        assignmentType: AssignmentType.PRINCIPAL,
      });
      const headteacher =
        principal ??
        (await this.staffAssignments.findActiveAssignment({
          userId: user.id,
          assignmentType: AssignmentType.HEADTEACHER,
        }));
      const vicePrincipal =
        headteacher ??
        (await this.staffAssignments.findActiveAssignment({
          userId: user.id,
          assignmentType: AssignmentType.VICE_PRINCIPAL,
        }));
      if (!vicePrincipal) {
        throw new ForbiddenException("You must hold an active PRINCIPAL, HEADTEACHER, or VICE_PRINCIPAL assignment");
      }
      authorStaffId = vicePrincipal.staffId;
    }
    return authorStaffId;
  }

  private async save(dto: CreateReportCommentDto, authorStaffId: string | null) {
    // SUBJECT (non-null subjectId) can use the compound-unique upsert
    // directly. CLASS_TEACHER/PRINCIPAL (subjectId always null) can't — a
    // standard unique index can't match on NULL, so Prisma's own typing
    // refuses `subjectId: null` in that compound-key lookup (the same
    // NULL-non-equality issue the hand-added partial index works around at
    // the DB level, see the model comment). A plain findFirst-then-branch
    // covers it instead, same "app-level check, index as backstop"
    // precedent as StaffAssignment's class-teacher-duplicate check.
    if (dto.subjectId) {
      return this.prisma.reportComment.upsert({
        where: {
          studentId_termId_commentType_subjectId: {
            studentId: dto.studentId,
            termId: dto.termId,
            commentType: dto.commentType,
            subjectId: dto.subjectId,
          },
        },
        create: { ...dto, authorStaffId },
        update: { comment: dto.comment, authorStaffId, autoGeneratedAt: null, autoGeneratedFrom: null },
      });
    }

    const existing = await this.prisma.reportComment.findFirst({
      where: { studentId: dto.studentId, termId: dto.termId, commentType: dto.commentType, subjectId: null },
    });
    if (existing) {
      return this.prisma.reportComment.update({
        where: { id: existing.id },
        // A person saving — even unchanged text — makes it theirs, so
        // ReportCommentAutoGenerator never rewrites it again.
        data: { comment: dto.comment, authorStaffId, autoGeneratedAt: null, autoGeneratedFrom: null },
      });
    }
    return this.prisma.reportComment.create({
      data: { studentId: dto.studentId, termId: dto.termId, commentType: dto.commentType, comment: dto.comment, authorStaffId },
    });
  }

  findAll(filters: { studentId?: string; termId?: string }, user?: RequestUser) {
    const categories = user ? resolvePrincipalHeadteacherCategories(user) : null;
    return this.prisma.reportComment.findMany({
      where: {
        ...filters,
        ...(categories ? { student: { currentClass: { classLevel: { category: { in: categories } } } } } : {}),
      },
    });
  }

  // Powers the "X of Y comments written" indicator for a class arm — total
  // roster size vs. how many students already have a comment of this exact
  // type (+ subjectId, for SUBJECT comments) for the term.
  async progress(filters: {
    classArmId: string;
    termId: string;
    commentType: ReportCommentType;
    subjectId?: string;
  }) {
    // Roster for *that* term — someone who left after completing it still
    // counts (studentInTermWhere), so a past term's progress doesn't shift.
    const term = await this.prisma.term.findUniqueOrThrow({ where: { id: filters.termId }, select: { endDate: true } });
    const inTerm = studentInTermWhere(term.endDate);
    const [totalStudents, completedCount] = await Promise.all([
      this.prisma.studentProfile.count({ where: { currentClassId: filters.classArmId, ...inTerm } }),
      this.prisma.reportComment.count({
        where: {
          termId: filters.termId,
          commentType: filters.commentType,
          subjectId: filters.subjectId ?? null,
          student: { currentClassId: filters.classArmId, ...inTerm },
        },
      }),
    ]);
    return { totalStudents, completedCount };
  }
}

@Controller("report-comments")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class ReportCommentController {
  constructor(
    private readonly service: ReportCommentService,
    private readonly abilityFactory: AbilityFactory,
  ) {}

  @Post()
  @Audited("ReportComment")
  write(@Body() dto: CreateReportCommentDto, @CurrentUser() user: RequestUser) {
    const ability = this.abilityFactory.createForUser(user);
    const isOverride = ability.can("manage", "ReportComment");
    return this.service.write(dto, user, isOverride);
  }

  @Get()
  findAll(@CurrentUser() user: RequestUser, @Query("studentId") studentId?: string, @Query("termId") termId?: string) {
    return this.service.findAll({ studentId, termId }, user);
  }

  @Get("progress")
  progress(
    @Query("classArmId") classArmId: string,
    @Query("termId") termId: string,
    @Query("commentType") commentType: ReportCommentType,
    @Query("subjectId") subjectId?: string,
  ) {
    return this.service.progress({ classArmId, termId, commentType, subjectId });
  }
}
