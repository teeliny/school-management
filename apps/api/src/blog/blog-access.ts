import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AssignmentType, BlogPostEventAction, BlogPostStage, Prisma, StudentStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import type { RequestUser } from "../auth/jwt.strategy";
import { AbilityFactory } from "../casl/ability.factory";
import { type BlogActor, type BlogPostContext, isParticipant } from "./blog-workflow";

const PRINCIPAL_TIER: AssignmentType[] = [
  AssignmentType.PRINCIPAL,
  AssignmentType.HEADTEACHER,
  AssignmentType.VICE_PRINCIPAL,
];
const TEAM_MANAGERS: AssignmentType[] = [AssignmentType.PRINCIPAL, AssignmentType.HEADTEACHER];

export const blogPostContextInclude = {
  commission: {
    include: {
      writers: {
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              studentProfile: { select: { status: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.BlogPostInclude;

export type BlogPostWithContext = Prisma.BlogPostGetPayload<{ include: typeof blogPostContextInclude }>;

type Db = Prisma.TransactionClient | PrismaService;

/**
 * Loads the inputs blog-workflow.ts decides on. The actor is read from the
 * database on every call rather than from the JWT's `assignmentTypes`, so a
 * revoked Principal/Headteacher/Vice Principal or editor loses blog rights
 * immediately, not when their token next refreshes. Approvals are exactly
 * where that staleness would matter.
 */
@Injectable()
export class BlogAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilityFactory: AbilityFactory,
  ) {}

  async resolveActor(user: RequestUser, db: Db = this.prisma): Promise<BlogActor> {
    const [assignments, editorRow] = await Promise.all([
      db.staffAssignment.findMany({
        where: { isActive: true, staff: { userId: user.id } },
        select: { assignmentType: true },
        distinct: ["assignmentType"],
      }),
      db.blogEditorAssignment.findFirst({ where: { userId: user.id, isActive: true }, select: { id: true } }),
    ]);
    const types = assignments.map((a) => a.assignmentType);
    const ability = this.abilityFactory.createForUser(user);
    const isSuperAdmin = ability.can("manage", "BlogPostBypass");
    return {
      userId: user.id,
      isSuperAdmin,
      isAdmin: !isSuperAdmin && ability.can("manage", "BlogPost"),
      isPrincipalTier: types.some((t) => PRINCIPAL_TIER.includes(t)),
      canManageEditorialTeam: isSuperAdmin || types.some((t) => TEAM_MANAGERS.includes(t)),
      isEditor: editorRow !== null,
    };
  }

  async loadPost(id: string, db: Db = this.prisma): Promise<BlogPostWithContext> {
    const post = await db.blogPost.findUnique({ where: { id }, include: blogPostContextInclude });
    if (!post) throw new NotFoundException("Blog post not found");
    return post;
  }

  async buildContext(post: BlogPostWithContext, db: Db = this.prisma): Promise<BlogPostContext> {
    const signedOffByUserId = await this.currentSignOffActor(post.id, db);
    const c = post.commission;
    return {
      stage: post.stage,
      commission: c
        ? {
            status: c.status,
            leadEditorUserId: c.leadEditorUserId,
            writingClosesAt: c.writingClosesAt,
            writerUserIds: c.writers.map((w) => w.userId),
            inactiveStudentWriterUserIds: c.writers
              .filter((w) => w.user.studentProfile && w.user.studentProfile.status !== StudentStatus.ACTIVE)
              .map((w) => w.userId),
          }
        : null,
      signedOffByUserId,
      firstPublishedAt: post.publishedAt,
    };
  }

  /**
   * The signing editor for the *current* pass: the latest SIGNED_OFF event,
   * unless the post has been sent back (CHANGES_REQUESTED) since then, in
   * which case there's no live sign-off.
   */
  private async currentSignOffActor(postId: string, db: Db): Promise<string | null> {
    const latest = await db.blogPostEvent.findFirst({
      where: {
        postId,
        action: { in: [BlogPostEventAction.SIGNED_OFF, BlogPostEventAction.CHANGES_REQUESTED] },
      },
      orderBy: { createdAt: "desc" },
      select: { action: true, actorUserId: true },
    });
    return latest?.action === BlogPostEventAction.SIGNED_OFF ? latest.actorUserId : null;
  }

  /**
   * The only way a post's stage changes: updates the stage (plus any extra
   * fields), resets the reminder clock, and writes the timeline event, all on
   * the caller's transaction. Phase 9 steps 5–7 hook in after this returns:
   * scheduled-publish job, public-page revalidation, notifications.
   */
  async changeStage(
    tx: Prisma.TransactionClient,
    post: { id: string; stage: BlogPostStage },
    change: {
      to: BlogPostStage;
      action: BlogPostEventAction;
      actorUserId: string | null;
      note?: string | null;
      revisionId?: string | null;
      data?: Prisma.BlogPostUpdateInput;
    },
  ) {
    const now = new Date();
    await tx.blogPost.update({
      where: { id: post.id },
      data: { ...change.data, stage: change.to, stageChangedAt: now, stageReminderSentAt: null },
    });
    return tx.blogPostEvent.create({
      data: {
        postId: post.id,
        action: change.action,
        fromStage: post.stage,
        toStage: change.to,
        actorUserId: change.actorUserId,
        note: change.note ?? null,
        revisionId: change.revisionId ?? null,
        createdAt: now,
      },
    });
  }

  /** 404 rather than 403 for non-participants, so drafts' existence isn't leaked. */
  assertParticipant(actor: BlogActor, ctx: BlogPostContext): void {
    if (!isParticipant(actor, ctx)) throw new NotFoundException("Blog post not found");
  }

  /** The Prisma filter matching `isParticipant` for list endpoints. */
  participantPostWhere(actor: BlogActor): Prisma.BlogPostWhereInput {
    if (actor.isSuperAdmin || actor.isAdmin || actor.isPrincipalTier || actor.isEditor) return {};
    return { commission: { writers: { some: { userId: actor.userId } } } };
  }

  assertCanManageTeam(actor: BlogActor): void {
    if (!actor.canManageEditorialTeam) {
      throw new ForbiddenException("Only a Principal, Headteacher or the Super-Admin can change the editorial team");
    }
  }

  /** Editors (and the Super-Admin) run commissions. */
  assertEditor(actor: BlogActor): void {
    if (!actor.isEditor && !actor.isSuperAdmin) {
      throw new ForbiddenException("Only members of the editorial team can do this");
    }
  }
}
