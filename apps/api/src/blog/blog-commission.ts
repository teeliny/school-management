import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import { BlogCommissionStatus, BlogPostEventAction, BlogPostStage, Prisma, StudentStatus, UserStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { Audited } from "../audit/audited.decorator";
import type { AuditRequestOverrides } from "../audit/audit.interceptor";
import { BlogAccessService } from "./blog-access";
import { canCancelCommissionAt } from "./blog-workflow";
import { BlogNotificationService } from "./blog-notifications";
import {
  CancelBlogCommissionDto,
  CreateBlogCommissionDto,
  ExtendBlogWindowDto,
  SetBlogCommissionWritersDto,
  SetBlogLeadEditorDto,
} from "./dto/blog.dto";

const personSelect = { id: true, firstName: true, lastName: true } as const;

const commissionInclude = {
  leadEditorUser: { select: personSelect },
  createdByUser: { select: personSelect },
  academicSession: { select: { id: true, name: true } },
  writers: {
    orderBy: { createdAt: "asc" },
    include: { user: { select: { ...personSelect, studentProfile: { select: { status: true } } } } },
  },
  post: { select: { id: true, title: true, stage: true, stageChangedAt: true } },
} satisfies Prisma.BlogCommissionInclude;

/**
 * PRD FR10.2: an editor commissions a post (topic, brief, lead editor,
 * writers, writing deadline). Creating a commission also creates its one
 * BlogPost in DRAFT. Writers are staff, or ACTIVE students; the lead editor
 * can never also be a writer (self-approval at the editor stage).
 */
@Injectable()
export class BlogCommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BlogAccessService,
    private readonly notices: BlogNotificationService,
  ) {}

  async findAll(user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    const seesAll = actor.isSuperAdmin || actor.isAdmin || actor.isPrincipalTier || actor.isEditor;
    return this.prisma.blogCommission.findMany({
      where: seesAll ? {} : { writers: { some: { userId: user.id } } },
      include: commissionInclude,
      orderBy: { createdAt: "desc" },
    });
  }

  async create(dto: CreateBlogCommissionDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    this.access.assertEditor(actor);
    if (dto.writingClosesAt <= new Date()) throw new BadRequestException("The writing deadline must be in the future");
    await this.assertLeadEditor(dto.leadEditorUserId, dto.writerUserIds);
    await this.assertWriters(dto.writerUserIds);

    const session = await this.prisma.academicSession.findFirst({ where: { isCurrent: true }, select: { id: true } });
    if (!session) throw new BadRequestException("Set a current academic session before commissioning posts");

    const created = await this.prisma.$transaction(async (tx) => {
      const commission = await tx.blogCommission.create({
        data: {
          academicSessionId: session.id,
          topic: dto.topic,
          brief: dto.brief ?? null,
          leadEditorUserId: dto.leadEditorUserId,
          createdByUserId: user.id,
          writingClosesAt: dto.writingClosesAt,
          writers: { create: dto.writerUserIds.map((userId) => ({ userId })) },
        },
      });
      await tx.blogPost.create({
        data: { commissionId: commission.id, title: dto.topic, createdByUserId: user.id },
      });
      return tx.blogCommission.findUniqueOrThrow({ where: { id: commission.id }, include: commissionInclude });
    });
    await this.notices.commissioned(
      { topic: created.topic, writingClosesAt: created.writingClosesAt, writerUserIds: dto.writerUserIds },
      user.id,
    );
    return created;
  }

  async setWriters(id: string, dto: SetBlogCommissionWritersDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    this.access.assertEditor(actor);
    const commission = await this.findOpenOrThrow(id);
    if (commission.post && !canCancelCommissionAt(commission.post.stage)) {
      throw new ConflictException("Writers can't change after the post has been signed off");
    }
    if (dto.writerUserIds.includes(commission.leadEditorUserId)) {
      throw new BadRequestException("The lead editor can't also be a writer on this commission");
    }
    await this.assertWriters(dto.writerUserIds);

    return this.prisma.$transaction(async (tx) => {
      await tx.blogCommissionWriter.deleteMany({ where: { commissionId: id, userId: { notIn: dto.writerUserIds } } });
      await tx.blogCommissionWriter.createMany({
        data: dto.writerUserIds.map((userId) => ({ commissionId: id, userId })),
        skipDuplicates: true,
      });
      return tx.blogCommission.findUniqueOrThrow({ where: { id }, include: commissionInclude });
    });
  }

  /** FR10.2: move the deadline (logged on the post's timeline). */
  async extendWindow(id: string, dto: ExtendBlogWindowDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    this.access.assertEditor(actor);
    const commission = await this.findOpenOrThrow(id);
    if (dto.writingClosesAt <= new Date()) throw new BadRequestException("The new deadline must be in the future");

    return this.prisma.$transaction(async (tx) => {
      await tx.blogCommission.update({
        where: { id },
        // Re-arm the "closing in 24 hours" reminder for the new deadline.
        data: { writingClosesAt: dto.writingClosesAt, windowClosingNotifiedAt: null },
      });
      if (commission.post) {
        await tx.blogPostEvent.create({
          data: {
            postId: commission.post.id,
            action: BlogPostEventAction.WINDOW_EXTENDED,
            actorUserId: user.id,
            note: `Writing window now closes ${dto.writingClosesAt.toISOString()}`,
          },
        });
      }
      return tx.blogCommission.findUniqueOrThrow({ where: { id }, include: commissionInclude });
    });
  }

  /** FR10.1: editors or a Principal/Headteacher reassign the lead (e.g. before revoking an editor). */
  async setLeadEditor(id: string, dto: SetBlogLeadEditorDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    if (!actor.isEditor && !actor.canManageEditorialTeam) {
      throw new ForbiddenException("Only an editor, Principal or Headteacher can change the lead editor");
    }
    const commission = await this.findOpenOrThrow(id);
    await this.assertLeadEditor(
      dto.userId,
      commission.writers.map((w) => w.userId),
    );
    return this.prisma.blogCommission.update({
      where: { id },
      data: { leadEditorUserId: dto.userId },
      include: commissionInclude,
    });
  }

  /** Cancelling is only possible before sign-off; afterwards, reviewers reject instead. */
  async cancel(id: string, dto: CancelBlogCommissionDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    this.access.assertEditor(actor);
    const commission = await this.findOpenOrThrow(id);
    const post = commission.post;
    if (post && !canCancelCommissionAt(post.stage)) {
      throw new ConflictException("This post has been signed off. A reviewer can reject it instead");
    }

    const cancelled = await this.prisma.$transaction(async (tx) => {
      await tx.blogCommission.update({ where: { id }, data: { status: BlogCommissionStatus.CANCELLED } });
      if (post) {
        await this.access.changeStage(tx, post, {
          to: BlogPostStage.REJECTED,
          action: BlogPostEventAction.COMMISSION_CANCELLED,
          actorUserId: user.id,
          note: dto.note ?? null,
        });
      }
      return tx.blogCommission.findUniqueOrThrow({ where: { id }, include: commissionInclude });
    });
    if (post) {
      await this.notices.sentBack(
        {
          postId: post.id,
          postTitle: post.title,
          actorUserId: user.id,
          writerUserIds: commission.writers.map((w) => w.userId),
          note: dto.note ? `Commission cancelled. ${dto.note}` : "Commission cancelled",
        },
        "BLOG_REJECTED",
      );
    }
    return cancelled;
  }

  private async findOpenOrThrow(id: string) {
    const commission = await this.prisma.blogCommission.findUnique({ where: { id }, include: commissionInclude });
    if (!commission) throw new NotFoundException("Commission not found");
    if (commission.status !== BlogCommissionStatus.OPEN) throw new ConflictException("This commission is no longer open");
    return commission;
  }

  private async assertLeadEditor(leadEditorUserId: string, writerUserIds: string[]) {
    if (writerUserIds.includes(leadEditorUserId)) {
      throw new BadRequestException("The lead editor can't also be a writer on this commission");
    }
    const editor = await this.prisma.blogEditorAssignment.findFirst({
      where: { userId: leadEditorUserId, isActive: true },
      select: { id: true },
    });
    if (!editor) throw new BadRequestException("The lead editor must be on the editorial team");
  }

  /** Writers: active accounts that are staff, or students whose status is ACTIVE. */
  private async assertWriters(userIds: string[]) {
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        status: true,
        deletedAt: true,
        staffProfile: { select: { id: true } },
        studentProfile: { select: { status: true } },
      },
    });
    const found = new Map(users.map((u) => [u.id, u]));
    const invalid: string[] = [];
    for (const id of userIds) {
      const u = found.get(id);
      const eligible =
        u &&
        !u.deletedAt &&
        u.status === UserStatus.active &&
        (u.staffProfile !== null || u.studentProfile?.status === StudentStatus.ACTIVE);
      if (!eligible) invalid.push(u ? `${u.firstName} ${u.lastName}` : id);
    }
    if (invalid.length > 0) {
      throw new BadRequestException(
        `Writers must be active staff or active students with an account. Not eligible: ${invalid.join(", ")}`,
      );
    }
  }
}

@Controller("blog/commissions")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class BlogCommissionController {
  constructor(private readonly service: BlogCommissionService) {}

  // No @CheckPolicies: access is participation-based (editors run
  // commissions, writers see their own), checked in the service.
  @Get()
  findAll(@CurrentUser() user: RequestUser) {
    return this.service.findAll(user);
  }

  @Post()
  @Audited("BlogCommission", "blogCommission")
  create(@Body() dto: CreateBlogCommissionDto, @CurrentUser() user: RequestUser) {
    return this.service.create(dto, user);
  }

  @Put(":id/writers")
  @Audited("BlogCommission", "blogCommission")
  setWriters(@Param("id") id: string, @Body() dto: SetBlogCommissionWritersDto, @CurrentUser() user: RequestUser) {
    return this.service.setWriters(id, dto, user);
  }

  @Post(":id/extend")
  @Audited("BlogCommission", "blogCommission")
  extendWindow(@Param("id") id: string, @Body() dto: ExtendBlogWindowDto, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "EXTEND_WINDOW";
    return this.service.extendWindow(id, dto, user);
  }

  @Put(":id/lead-editor")
  @Audited("BlogCommission", "blogCommission")
  setLeadEditor(@Param("id") id: string, @Body() dto: SetBlogLeadEditorDto, @CurrentUser() user: RequestUser) {
    return this.service.setLeadEditor(id, dto, user);
  }

  @Post(":id/cancel")
  @Audited("BlogCommission", "blogCommission")
  cancel(@Param("id") id: string, @Body() dto: CancelBlogCommissionDto, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "CANCEL";
    return this.service.cancel(id, dto, user);
  }
}
