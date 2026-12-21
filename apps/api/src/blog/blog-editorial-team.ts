import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { BlogCommissionStatus, UserStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { Audited } from "../audit/audited.decorator";
import type { AuditRequestOverrides } from "../audit/audit.interceptor";
import { BlogAccessService } from "./blog-access";
import { AssignBlogEditorDto } from "./dto/blog.dto";

export const MAX_BLOG_EDITORS = 3;

// Any constant works as long as nothing else locks on it; hashtext keeps it
// readable and consistent with student.ts's admission-number lock.
const EDITORIAL_TEAM_LOCK = "blog-editorial-team";

const editorSelect = {
  id: true,
  userId: true,
  assignedAt: true,
  user: { select: { id: true, firstName: true, lastName: true, email: true } },
  assignedByUser: { select: { id: true, firstName: true, lastName: true } },
} as const;

/**
 * PRD FR10.1: the school's standing editorial team, 1–3 staff, appointed and
 * changed at any time by a Principal or Headteacher (or the Super-Admin).
 * Not tied to an academic session, so it carries over automatically.
 */
@Injectable()
export class BlogEditorialTeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BlogAccessService,
  ) {}

  async findActive(user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    if (!actor.isSuperAdmin && !actor.isAdmin && !actor.isPrincipalTier && !actor.isEditor) {
      throw new ForbiddenException("You can't view the editorial team");
    }
    return this.prisma.blogEditorAssignment.findMany({
      where: { isActive: true },
      select: editorSelect,
      orderBy: { assignedAt: "asc" },
    });
  }

  async assign(dto: AssignBlogEditorDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    this.access.assertCanManageTeam(actor);

    const target = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: { status: true, deletedAt: true, staffProfile: { select: { id: true } } },
    });
    if (!target || target.deletedAt) throw new NotFoundException("User not found");
    if (!target.staffProfile) throw new BadRequestException("Editors must be members of staff");
    if (target.status !== UserStatus.active) throw new BadRequestException("This staff member's account isn't active");

    return this.prisma.$transaction(async (tx) => {
      // Serialises concurrent assignments so two requests can't both see 2
      // active editors and each add a third (a partial index can't count).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${EDITORIAL_TEAM_LOCK}))`;

      const active = await tx.blogEditorAssignment.findMany({ where: { isActive: true }, select: { userId: true } });
      if (active.some((a) => a.userId === dto.userId)) {
        throw new ConflictException("This person is already on the editorial team");
      }
      if (active.length >= MAX_BLOG_EDITORS) {
        throw new ConflictException(
          `The editorial team already has ${MAX_BLOG_EDITORS} editors. Revoke one before adding another`,
        );
      }
      return tx.blogEditorAssignment.create({
        data: { userId: dto.userId, assignedByUserId: user.id },
        select: editorSelect,
      });
    });
  }

  async revoke(id: string, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    this.access.assertCanManageTeam(actor);

    const row = await this.prisma.blogEditorAssignment.findUnique({ where: { id } });
    if (!row || !row.isActive) throw new NotFoundException("Active editor assignment not found");

    const leading = await this.prisma.blogCommission.count({
      where: { leadEditorUserId: row.userId, status: BlogCommissionStatus.OPEN },
    });
    if (leading > 0) {
      throw new ConflictException(
        `This editor leads ${leading} open commission${leading === 1 ? "" : "s"}. Reassign the lead editor first`,
      );
    }

    return this.prisma.blogEditorAssignment.update({
      where: { id },
      data: { isActive: false, revokedAt: new Date() },
      select: editorSelect,
    });
  }
}

@Controller("blog/editorial-team")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class BlogEditorialTeamController {
  constructor(private readonly service: BlogEditorialTeamService) {}

  // No @CheckPolicies: every route is checked in the service against fresh
  // StaffAssignment/BlogEditorAssignment rows (BlogAccessService), not the
  // JWT. Reading: Admin, Principal tier and editors; writing: PRINCIPAL/
  // HEADTEACHER (not VICE_PRINCIPAL) or the Super-Admin.
  @Get()
  findActive(@CurrentUser() user: RequestUser) {
    return this.service.findActive(user);
  }

  @Post()
  @Audited("BlogEditorAssignment", "blogEditorAssignment")
  assign(@Body() dto: AssignBlogEditorDto, @CurrentUser() user: RequestUser) {
    return this.service.assign(dto, user);
  }

  @Delete(":id")
  @Audited("BlogEditorAssignment", "blogEditorAssignment")
  revoke(@Param("id") id: string, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "REVOKE";
    return this.service.revoke(id, user);
  }
}
