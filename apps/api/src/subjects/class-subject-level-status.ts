import {
  BadRequestException,
  Controller,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  UseGuards,
  forwardRef,
} from "@nestjs/common";
import { ClassLevelCategory, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { Audited } from "../audit/audited.decorator";
import { StudentSubjectEnrollmentService } from "./student-subject-enrollment";

type Tx = Prisma.TransactionClient | PrismaService;

// Per-ClassLevel disable/enable for a subject already assigned to a class
// group via ClassSubject — lets e.g. "Nursery 2" carry a subject the rest
// of NURSERY doesn't, by assigning it once at the category level (applies
// to every ClassLevel in the group by default) and disabling it here for
// every other ClassLevel in that group. Same sparse-override shape as
// ClassSubjectTermStatusService (absence of a row means active), just keyed
// by ClassLevel instead of Term — see the model comment in schema.prisma.
@Injectable()
export class ClassSubjectLevelStatusService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveClassSubjectAndLevel(classSubjectId: string, classLevelId: string) {
    const classSubject = await this.prisma.classSubject.findUnique({ where: { id: classSubjectId } });
    if (!classSubject) throw new NotFoundException("Class-subject assignment not found");

    const classLevel = await this.prisma.classLevel.findUnique({ where: { id: classLevelId } });
    if (!classLevel) throw new NotFoundException("Class level not found");

    if (classLevel.category !== classSubject.classLevelCategory) {
      throw new BadRequestException(
        `"${classLevel.name}" is in ${classLevel.category}, not ${classSubject.classLevelCategory} — this class-subject assignment doesn't apply to it`,
      );
    }

    return { classSubject, classLevel };
  }

  async setStatus(params: { classSubjectId: string; classLevelId: string }, isActive: boolean, userId: string) {
    await this.resolveClassSubjectAndLevel(params.classSubjectId, params.classLevelId);

    return this.prisma.classSubjectLevelStatus.upsert({
      where: {
        classSubjectId_classLevelId: {
          classSubjectId: params.classSubjectId,
          classLevelId: params.classLevelId,
        },
      },
      create: {
        classSubjectId: params.classSubjectId,
        classLevelId: params.classLevelId,
        isActive,
        disabledAt: isActive ? null : new Date(),
        disabledByUserId: isActive ? null : userId,
      },
      update: {
        isActive,
        disabledAt: isActive ? null : new Date(),
        disabledByUserId: isActive ? null : userId,
      },
    });
  }

  findClassSubject(classSubjectId: string) {
    return this.prisma.classSubject.findUniqueOrThrow({ where: { id: classSubjectId } });
  }

  findForClassSubject(classSubjectId: string) {
    return this.prisma.classSubjectLevelStatus.findMany({
      where: { classSubjectId },
      include: { classLevel: true },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * Consulted alongside ClassSubjectTermStatusService.assertActiveForTerm
   * everywhere a ClassSubject's applicability is resolved for one concrete
   * ClassLevel: a no-op if the subject is unaffected, a hard block if it's
   * been disabled for this specific ClassLevel. Same params shape as
   * assertActiveForTerm (subjectId + classLevelCategory, here plus
   * classLevelId) so call sites that already resolve both can pass them
   * straight through without a separate classSubjectId lookup.
   */
  async assertActiveForClassLevel(
    params: { subjectId: string; classLevelCategory: ClassLevelCategory; classLevelId: string },
    tx: Tx = this.prisma,
  ): Promise<void> {
    const subject = await tx.subject.findUnique({ where: { id: params.subjectId } });
    if (!subject) return;

    const classSubjectSubjectId = subject.parentSubjectId ?? subject.id;
    const classSubject = await tx.classSubject.findUnique({
      where: {
        classLevelCategory_subjectId: {
          classLevelCategory: params.classLevelCategory,
          subjectId: classSubjectSubjectId,
        },
      },
    });
    if (!classSubject) return;

    const status = await tx.classSubjectLevelStatus.findUnique({
      where: {
        classSubjectId_classLevelId: {
          classSubjectId: classSubject.id,
          classLevelId: params.classLevelId,
        },
      },
    });
    if (status && !status.isActive) {
      throw new BadRequestException(`${subject.name} is disabled for this class level`);
    }
  }
}

@Controller("class-subjects/:id/levels/:classLevelId")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class ClassSubjectLevelStatusController {
  // Wired here rather than in the service: StudentSubjectEnrollmentService
  // already depends on ClassSubjectLevelStatusService. forwardRef because the
  // two files import each other, so the class is still undefined when this
  // file's decorator metadata is evaluated.
  constructor(
    private readonly service: ClassSubjectLevelStatusService,
    @Inject(forwardRef(() => StudentSubjectEnrollmentService))
    private readonly enrollments: StudentSubjectEnrollmentService,
  ) {}

  @Patch("disable")
  @CheckPolicies((ability) => ability.can("manage", "ClassSubject"))
  @Audited("ClassSubjectLevelStatus")
  async disable(@Param("id") id: string, @Param("classLevelId") classLevelId: string, @CurrentUser() user: RequestUser) {
    const status = await this.service.setStatus({ classSubjectId: id, classLevelId }, false, user.id);
    const classSubject = await this.service.findClassSubject(id);
    await this.enrollments.withdrawClassSubject({
      subjectId: classSubject.subjectId,
      classLevelCategory: classSubject.classLevelCategory,
      classLevelId,
    });
    return status;
  }

  @Patch("enable")
  @CheckPolicies((ability) => ability.can("manage", "ClassSubject"))
  @Audited("ClassSubjectLevelStatus")
  async enable(@Param("id") id: string, @Param("classLevelId") classLevelId: string, @CurrentUser() user: RequestUser) {
    const status = await this.service.setStatus({ classSubjectId: id, classLevelId }, true, user.id);
    // Re-adds a COMPULSORY subject for the level's students (no-op otherwise).
    await this.enrollments.syncEnrollmentsForClassSubject(id);
    return status;
  }
}
