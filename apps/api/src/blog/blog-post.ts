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
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { BlogCommissionStatus, BlogPostEventAction, BlogPostStage, Prisma } from "@prisma/client";
import { blogBodyImageIds, parseBlogBody } from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { Audited } from "../audit/audited.decorator";
import type { AuditRequestOverrides } from "../audit/audit.interceptor";
import { BlogAccessService, type BlogPostWithContext } from "./blog-access";
import { BlogMediaService } from "./blog-media";
import { BlogRevalidationService } from "./blog-revalidation";
import { BlogNotificationService, type BlogStageNotice } from "./blog-notifications";
import {
  type BlogActor,
  type BlogPostContext,
  type BlogWorkflowAction,
  type BylineAuthor,
  allowedActions,
  bylineFor,
  contentEditMode,
  eventAction,
  isAdminTier,
  isWaitingOn,
  postHasContent,
  postHasImages,
  slugify,
  stageAllows,
  targetStage,
  whyNot,
} from "./blog-workflow";
import {
  BlogReviewNoteDto,
  CreateBlogPostDto,
  CreateBlogReviewCommentDto,
  PublishBlogPostDto,
  SignOffBlogPostDto,
  UpdateBlogPostDto,
} from "./dto/blog.dto";

const personSelect = { id: true, firstName: true, lastName: true } as const;

type TransitionInput = {
  note?: string;
  publishAt?: Date;
  photoConsentConfirmed?: boolean;
};

const NOTE_REQUIRED: BlogWorkflowAction[] = ["requestChanges", "reject"];

/** The stages a post can be "waiting on" someone at (see isWaitingOn). */
const ACTIONABLE_STAGES: readonly BlogPostStage[] = [
  BlogPostStage.DRAFT,
  BlogPostStage.CHANGES_REQUESTED,
  BlogPostStage.IN_EDITORIAL_REVIEW,
  BlogPostStage.AWAITING_PRINCIPAL,
  BlogPostStage.AWAITING_ADMIN,
];

/**
 * PRD §6.10: blog posts in-app — participant-scoped reads, content editing,
 * and every stage change, via `transition()`. The rules themselves live in
 * blog-workflow.ts; this class loads the inputs, enforces the answer, and
 * writes the revision/timeline rows.
 */
@Injectable()
export class BlogPostService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BlogAccessService,
    private readonly media: BlogMediaService,
    private readonly revalidation: BlogRevalidationService,
    private readonly notices: BlogNotificationService,
  ) {}

  async findAll(user: RequestUser, filter: { stage?: BlogPostStage; waiting?: boolean }) {
    const actor = await this.access.resolveActor(user);
    const rows = await this.listWithContext(actor, filter.stage);
    const now = new Date();
    const listed = rows.map(({ post, ctx }) => ({
      id: post.id,
      title: post.title,
      slug: post.slug,
      stage: post.stage,
      stageChangedAt: post.stageChangedAt,
      publishAt: post.publishAt,
      publishedAt: post.publishedAt,
      updatedAt: post.updatedAt,
      commission: post.commission
        ? {
            id: post.commission.id,
            topic: post.commission.topic,
            writingClosesAt: post.commission.writingClosesAt,
            leadEditorUser: post.commission.leadEditorUser,
            writers: post.commission.writers.map((w) => ({
              user: { id: w.user.id, firstName: w.user.firstName, lastName: w.user.lastName },
            })),
          }
        : null,
      viewer: { waitingOnYou: isWaitingOn(actor, ctx, now) },
    }));
    return filter.waiting ? listed.filter((p) => p.viewer.waitingOnYou) : listed;
  }

  /**
   * What the in-app UI needs before it can lay out the blog pages: the
   * viewer's blog roles (read fresh, like every blog check) and how many
   * posts are waiting on them. `isParticipant` decides whether the sidebar
   * shows "Blog" at all.
   */
  async viewerSummary(user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    const isWriter =
      (await this.prisma.blogCommissionWriter.count({ where: { userId: user.id } })) > 0;
    const isParticipant =
      actor.isSuperAdmin || actor.isAdmin || actor.isPrincipalTier || actor.isEditor || isWriter;
    const now = new Date();
    const waitingCount = isParticipant
      ? (await this.listWithContext(actor, undefined, ACTIONABLE_STAGES)).filter(({ ctx }) => isWaitingOn(actor, ctx, now)).length
      : 0;
    return {
      isSuperAdmin: actor.isSuperAdmin,
      isAdmin: actor.isAdmin,
      isPrincipalTier: actor.isPrincipalTier,
      canManageEditorialTeam: actor.canManageEditorialTeam,
      isEditor: actor.isEditor,
      isWriter,
      isParticipant,
      waitingCount,
    };
  }

  private async listWithContext(actor: BlogActor, stage?: BlogPostStage, stages?: readonly BlogPostStage[]) {
    const posts = await this.prisma.blogPost.findMany({
      where: {
        ...this.access.participantPostWhere(actor),
        ...(stage ? { stage } : stages ? { stage: { in: [...stages] } } : {}),
      },
      include: {
        commission: {
          include: {
            leadEditorUser: { select: personSelect },
            writers: {
              orderBy: { createdAt: "asc" },
              include: { user: { select: { ...personSelect, studentProfile: { select: { status: true } } } } },
            },
          },
        },
      },
      orderBy: { stageChangedAt: "desc" },
    });
    const contexts = await this.access.buildContexts(posts);
    return posts.map((post, i) => ({ post, ctx: contexts[i]! }));
  }

  /** The post with its timeline, plus what this viewer may do next (FR10.15). */
  async findOne(id: string, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    const post = await this.access.loadPost(id);
    const ctx = await this.access.buildContext(post);
    this.access.assertParticipant(actor, ctx);
    return this.present(post, actor, ctx);
  }

  /** FR10.8: the Super-Admin writing a post directly, outside any commission. */
  async createDirect(dto: CreateBlogPostDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    if (!actor.isSuperAdmin) throw new ForbiddenException("Only the Super-Admin can write a post without a commission");
    const post = await this.prisma.blogPost.create({ data: { title: dto.title, createdByUserId: user.id } });
    return this.findOne(post.id, user);
  }

  async update(id: string, dto: UpdateBlogPostDto, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    const touchesContent =
      dto.title !== undefined || dto.excerpt !== undefined || dto.body !== undefined || dto.coverMediaId !== undefined;
    if (!touchesContent && dto.slug === undefined) throw new BadRequestException("Nothing to update");

    let liveSlug: string | null = null;
    await this.prisma.$transaction(async (tx) => {
      await this.lockPost(tx, id);
      const post = await this.access.loadPost(id, tx);
      const ctx = await this.access.buildContext(post, tx);
      this.access.assertParticipant(actor, ctx);

      const data: Prisma.BlogPostUpdateInput = {};

      if (dto.slug !== undefined) {
        if (!isAdminTier(actor)) throw new ForbiddenException("Only an Admin can change a post's URL");
        if (post.publishedAt) throw new ConflictException("A post's URL can't change after it has been published");
        await this.assertSlugFree(tx, dto.slug, id);
        data.slug = dto.slug;
      }

      let editedPublished = false;
      if (touchesContent) {
        const mode = contentEditMode(actor, ctx, new Date());
        if ("denied" in mode) throw new ForbiddenException(mode.denied);
        editedPublished = mode.mode === "editPublished";
        if (dto.title !== undefined) data.title = dto.title;
        if (dto.excerpt !== undefined) data.excerpt = dto.excerpt;
        if (dto.body !== undefined) data.body = dto.body === null ? Prisma.DbNull : await this.cleanBody(tx, id, dto.body);
        if (dto.coverMediaId !== undefined) {
          if (dto.coverMediaId === null) {
            data.coverImageKey = null;
          } else {
            const cover = await tx.blogMedia.findFirst({ where: { id: dto.coverMediaId, postId: id } });
            if (!cover) throw new BadRequestException("The cover must be an image uploaded to this post");
            data.coverImageKey = cover.storageKey;
          }
        }
      }

      const updated = await tx.blogPost.update({ where: { id }, data });

      if (editedPublished) {
        // FR10.10: a live edit is its own revision and timeline entry.
        const revision = await this.snapshot(tx, updated, user.id);
        await tx.blogPostEvent.create({
          data: {
            postId: id,
            action: BlogPostEventAction.EDITED_AFTER_PUBLISH,
            fromStage: post.stage,
            toStage: post.stage,
            actorUserId: user.id,
            revisionId: revision.id,
          },
        });
        liveSlug = updated.slug;
      }
    });
    // After commit, so the web app re-reads the edited version.
    if (liveSlug) this.revalidation.revalidate([liveSlug]);
    return this.findOne(id, user);
  }

  /** Every stage change goes through here (BUILD_PLAN Phase 9 step 2). */
  async transition(id: string, action: BlogWorkflowAction, user: RequestUser, input: TransitionInput = {}) {
    const actor = await this.access.resolveActor(user);
    const note = input.note?.trim() || null;
    if (NOTE_REQUIRED.includes(action) && !note) throw new BadRequestException("A note is required");

    // Set when this change alters what the public site shows (FR10.9).
    let publicSlug: string | null = null;
    // Who to tell, once the change has committed (FR10.16).
    let notice: (BlogStageNotice & { to: BlogPostStage }) | null = null;
    await this.prisma.$transaction(async (tx) => {
      await this.lockPost(tx, id);
      const post = await this.access.loadPost(id, tx);
      const ctx = await this.access.buildContext(post, tx);
      this.access.assertParticipant(actor, ctx);

      if (!stageAllows(action, post.stage)) {
        throw new ConflictException(whyNot(action, actor, ctx, new Date()) ?? `Not possible while ${post.stage}`);
      }
      const denied = whyNot(action, actor, ctx, new Date());
      if (denied) throw new ForbiddenException(denied);

      const now = new Date();
      const to = targetStage(action, { publishAt: input.publishAt, now });
      const data: Prisma.BlogPostUpdateInput = {};
      let revisionId: string | null = null;

      switch (action) {
        case "submit":
          revisionId = (await this.snapshot(tx, post, user.id)).id;
          break;

        case "signOff": {
          this.assertPublishable(post);
          if (postHasImages(post.body, post.coverImageKey) && input.photoConsentConfirmed !== true) {
            throw new BadRequestException(
              "This post contains images. Confirm consent has been obtained for every identifiable person in them",
            );
          }
          if (postHasImages(post.body, post.coverImageKey)) {
            data.photoConsentConfirmedAt = now;
            data.photoConsentConfirmedByUser = { connect: { id: user.id } };
          }
          if (!post.publishedAt) data.slug = await this.uniqueSlug(tx, post.title, post.id);
          revisionId = (await this.snapshot(tx, post, user.id)).id;
          break;
        }

        case "approvePrincipal":
          revisionId = await this.latestRevisionId(tx, post.id);
          break;

        case "publish":
        case "publishDirectly": {
          this.assertPublishable(post);
          if (action === "publishDirectly") {
            // The text being published may never have been snapshotted.
            revisionId = (await this.snapshot(tx, post, user.id)).id;
            data.bypassedByUser = { connect: { id: user.id } };
          } else {
            revisionId = await this.latestRevisionId(tx, post.id);
          }
          if (!post.slug) data.slug = await this.uniqueSlug(tx, post.title, post.id);
          if (!post.bylineSnapshot) data.bylineSnapshot = { authors: await this.buildByline(tx, post) };
          const goesLiveAt = to === BlogPostStage.SCHEDULED ? input.publishAt! : now;
          data.publishAt = goesLiveAt;
          data.publishedByUser = { connect: { id: user.id } };
          if (to === BlogPostStage.PUBLISHED) data.publishedAt = post.publishedAt ?? now;
          if (post.commission) {
            await tx.blogCommission.update({ where: { id: post.commission.id }, data: { status: BlogCommissionStatus.CLOSED } });
          }
          // A SCHEDULED post goes live later, via the worker's blog-sweep,
          // which revalidates then.
          if (to === BlogPostStage.PUBLISHED) publicSlug = (data.slug as string | undefined) ?? post.slug;
          break;
        }

        case "requestChanges":
          // Content may change, so consent has to be confirmed again at the
          // next sign-off; and a scheduled post comes off the schedule.
          data.photoConsentConfirmedAt = null;
          data.photoConsentConfirmedByUser = { disconnect: true };
          data.publishAt = null;
          revisionId = await this.latestRevisionId(tx, post.id);
          break;

        case "reject":
          data.publishAt = null;
          if (post.commission) {
            await tx.blogCommission.update({ where: { id: post.commission.id }, data: { status: BlogCommissionStatus.CLOSED } });
          }
          revisionId = await this.latestRevisionId(tx, post.id);
          break;

        case "archive":
          data.archivedAt = now;
          publicSlug = post.slug;
          break;
      }

      await this.access.changeStage(tx, post, {
        to,
        action: eventAction(action, to),
        actorUserId: user.id,
        note,
        revisionId,
        data,
      });
      notice = {
        postId: post.id,
        postTitle: post.title,
        actorUserId: user.id,
        writerUserIds: post.commission?.writers.map((w) => w.userId) ?? [],
        note,
        to,
      };
    });

    if (publicSlug) this.revalidation.revalidate([publicSlug]);
    if (notice) await this.notify(action, notice);
    return this.findOne(id, user);
  }

  async revisions(id: string, user: RequestUser) {
    await this.assertCanView(id, user);
    return this.prisma.blogPostRevision.findMany({
      where: { postId: id },
      include: { createdByUser: { select: personSelect } },
      orderBy: { revisionNumber: "desc" },
    });
  }

  async comments(id: string, user: RequestUser) {
    await this.assertCanView(id, user);
    return this.prisma.blogReviewComment.findMany({
      where: { postId: id },
      include: { authorUser: { select: personSelect } },
      orderBy: { createdAt: "asc" },
    });
  }

  async addComment(id: string, dto: CreateBlogReviewCommentDto, user: RequestUser) {
    await this.assertCanView(id, user);
    const revisionId = await this.latestRevisionId(this.prisma, id);
    return this.prisma.blogReviewComment.create({
      data: { postId: id, revisionId, authorUserId: user.id, body: dto.body },
      include: { authorUser: { select: personSelect } },
    });
  }

  async resolveComment(id: string, commentId: string, user: RequestUser) {
    const { actor } = await this.assertCanView(id, user);
    const comment = await this.prisma.blogReviewComment.findFirst({ where: { id: commentId, postId: id } });
    if (!comment) throw new NotFoundException("Comment not found");
    if (comment.authorUserId !== user.id && !actor.isEditor && !isAdminTier(actor)) {
      throw new ForbiddenException("Only the comment's author or an editor can resolve it");
    }
    return this.prisma.blogReviewComment.update({
      where: { id: commentId },
      data: { resolvedAt: comment.resolvedAt ? null : new Date() },
      include: { authorUser: { select: personSelect } },
    });
  }

  // ---------------------------------------------------------------------

  /** FR10.16: tell whoever acts next. Failures are logged, never thrown. */
  private async notify(action: BlogWorkflowAction, n: BlogStageNotice & { to: BlogPostStage }) {
    switch (action) {
      case "submit":
        return this.notices.submitted(n);
      case "signOff":
        return this.notices.signedOff(n);
      case "approvePrincipal":
        return this.notices.principalApproved(n);
      case "requestChanges":
        return this.notices.sentBack(n, "BLOG_CHANGES_REQUESTED");
      case "reject":
        return this.notices.sentBack(n, "BLOG_REJECTED");
      case "publish":
      case "publishDirectly":
        // A scheduled post is announced when the worker puts it live.
        if (n.to === BlogPostStage.PUBLISHED) return this.notices.published(n.postId, n.postTitle, n.writerUserIds, n.actorUserId);
        return;
      case "archive":
        return;
    }
  }

  private async assertCanView(id: string, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    const post = await this.access.loadPost(id);
    const ctx = await this.access.buildContext(post);
    this.access.assertParticipant(actor, ctx);
    return { actor, post, ctx };
  }

  /** Row lock so two reviewers acting at once can't both move the post. */
  private async lockPost(tx: Prisma.TransactionClient, id: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM blog_posts WHERE id = ${id} FOR UPDATE`;
    if (rows.length === 0) throw new NotFoundException("Blog post not found");
  }

  /**
   * FR10.13: only the shared allowlist is stored — the *parsed* document, so
   * unknown attributes never reach the database — and every image must be a
   * BlogMedia row uploaded to this same post (FR10.14).
   */
  private async cleanBody(tx: Prisma.TransactionClient, postId: string, raw: unknown): Promise<Prisma.InputJsonObject> {
    const parsed = parseBlogBody(raw);
    if (!parsed.ok) throw new BadRequestException(parsed.error);
    const mediaIds = [...new Set(blogBodyImageIds(parsed.body))];
    if (mediaIds.length > 0) {
      const found = await tx.blogMedia.count({ where: { postId, id: { in: mediaIds } } });
      if (found !== mediaIds.length) throw new BadRequestException("Images must be uploaded to this post first");
    }
    return parsed.body as unknown as Prisma.InputJsonObject;
  }

  private assertPublishable(post: { title: string; body: Prisma.JsonValue | null }) {
    if (!post.title.trim() || !postHasContent(post.body)) {
      throw new BadRequestException("The post needs a title and some content first");
    }
  }

  private async snapshot(
    tx: Prisma.TransactionClient,
    post: { id: string; title: string; excerpt: string | null; body: Prisma.JsonValue | null; coverImageKey: string | null },
    userId: string,
  ) {
    const last = await tx.blogPostRevision.findFirst({
      where: { postId: post.id },
      orderBy: { revisionNumber: "desc" },
      select: { revisionNumber: true },
    });
    return tx.blogPostRevision.create({
      data: {
        postId: post.id,
        revisionNumber: (last?.revisionNumber ?? 0) + 1,
        title: post.title,
        excerpt: post.excerpt,
        body: post.body === null ? Prisma.DbNull : (post.body as Prisma.InputJsonValue),
        coverImageKey: post.coverImageKey,
        createdByUserId: userId,
      },
      select: { id: true },
    });
  }

  private async latestRevisionId(db: Prisma.TransactionClient | PrismaService, postId: string) {
    const last = await db.blogPostRevision.findFirst({
      where: { postId },
      orderBy: { revisionNumber: "desc" },
      select: { id: true },
    });
    return last?.id ?? null;
  }

  private async assertSlugFree(tx: Prisma.TransactionClient, slug: string, postId: string) {
    const clash = await tx.blogPost.findFirst({ where: { slug, id: { not: postId } }, select: { id: true } });
    if (clash) throw new ConflictException("Another post already uses this URL");
  }

  /** "sports-day", then "sports-day-2", "sports-day-3"… among other posts. */
  private async uniqueSlug(tx: Prisma.TransactionClient, title: string, postId: string) {
    const base = slugify(title);
    const taken = new Set(
      (
        await tx.blogPost.findMany({
          where: { slug: { startsWith: base }, id: { not: postId } },
          select: { slug: true },
        })
      ).map((p) => p.slug),
    );
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) {
      if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
    }
  }

  /** FR10.11, frozen at first publish. Students: first name + class level only. */
  private async buildByline(tx: Prisma.TransactionClient, post: BlogPostWithContext): Promise<BylineAuthor[]> {
    const userIds = post.commission ? post.commission.writers.map((w) => w.userId) : [post.createdByUserId];
    const users = await tx.user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        studentProfile: { select: { currentClass: { select: { classLevel: { select: { name: true } } } } } },
      },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    return userIds.flatMap((uid) => {
      const u = byId.get(uid);
      if (!u) return [];
      return [
        bylineFor({
          firstName: u.firstName,
          lastName: u.lastName,
          student: u.studentProfile ? { classLevelName: u.studentProfile.currentClass?.classLevel.name ?? null } : null,
        }),
      ];
    });
  }

  private async present(post: BlogPostWithContext, actor: BlogActor, ctx: BlogPostContext) {
    const now = new Date();
    const [events, leadEditor, mediaRows] = await Promise.all([
      this.prisma.blogPostEvent.findMany({
        where: { postId: post.id },
        include: { actorUser: { select: personSelect }, revision: { select: { revisionNumber: true } } },
        orderBy: { createdAt: "asc" },
      }),
      post.commission
        ? this.prisma.user.findUnique({ where: { id: post.commission.leadEditorUserId }, select: personSelect })
        : null,
      this.prisma.blogMedia.findMany({ where: { postId: post.id }, orderBy: { createdAt: "asc" } }),
    ]);
    // Signed per response (FR10.14); the stored key itself never leaves the API.
    const media = await this.media.withUrls(mediaRows);
    const coverRow = mediaRows.find((m) => m.storageKey === post.coverImageKey);
    const cover = coverRow ? (media.find((m) => m.id === coverRow.id) ?? null) : null;
    const edit = contentEditMode(actor, ctx, now);
    const c = post.commission;
    return {
      id: post.id,
      title: post.title,
      excerpt: post.excerpt,
      body: post.body,
      slug: post.slug,
      cover: cover ? { mediaId: cover.id, url: cover.url } : null,
      media,
      stage: post.stage,
      stageChangedAt: post.stageChangedAt,
      publishAt: post.publishAt,
      publishedAt: post.publishedAt,
      archivedAt: post.archivedAt,
      bylineSnapshot: post.bylineSnapshot,
      photoConsentConfirmedAt: post.photoConsentConfirmedAt,
      hasImages: postHasImages(post.body, post.coverImageKey),
      commission: c
        ? {
            id: c.id,
            topic: c.topic,
            brief: c.brief,
            status: c.status,
            writingClosesAt: c.writingClosesAt,
            leadEditor,
            writers: c.writers.map((w) => ({ id: w.user.id, firstName: w.user.firstName, lastName: w.user.lastName })),
          }
        : null,
      events: events.map((e) => ({
        id: e.id,
        action: e.action,
        fromStage: e.fromStage,
        toStage: e.toStage,
        note: e.note,
        createdAt: e.createdAt,
        actor: e.actorUser,
        revisionNumber: e.revision?.revisionNumber ?? null,
      })),
      viewer: {
        allowedActions: allowedActions(actor, ctx, now),
        canEditContent: "mode" in edit,
        editBlockedReason: "denied" in edit ? edit.denied : null,
        canEditSlug: isAdminTier(actor) && !post.publishedAt,
      },
    };
  }
}

@Controller("blog/posts")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class BlogPostController {
  constructor(private readonly service: BlogPostService) {}

  // Stage changes set req.auditAction so the audit log names the step
  // (SIGN_OFF, PUBLISH_DIRECTLY…) instead of a generic CREATE.
  //
  // No @CheckPolicies on any route: blog access is participation-based and
  // checked in the service (BlogAccessService + blog-workflow.ts), with the
  // Admin/Super-Admin capabilities read from CASL there.
  @Get()
  findAll(@CurrentUser() user: RequestUser, @Query("stage") stage?: BlogPostStage, @Query("waiting") waiting?: string) {
    if (stage && !Object.values(BlogPostStage).includes(stage)) throw new BadRequestException("Invalid stage");
    return this.service.findAll(user, { stage, waiting: waiting === "true" });
  }

  @Get(":id")
  findOne(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.service.findOne(id, user);
  }

  @Post()
  @Audited("BlogPost", "blogPost")
  createDirect(@Body() dto: CreateBlogPostDto, @CurrentUser() user: RequestUser) {
    return this.service.createDirect(dto, user);
  }

  @Patch(":id")
  @Audited("BlogPost", "blogPost")
  update(@Param("id") id: string, @Body() dto: UpdateBlogPostDto, @CurrentUser() user: RequestUser) {
    return this.service.update(id, dto, user);
  }

  @Post(":id/submit")
  @Audited("BlogPost", "blogPost")
  submit(@Param("id") id: string, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "SUBMIT";
    return this.service.transition(id, "submit", user);
  }

  @Post(":id/sign-off")
  @Audited("BlogPost", "blogPost")
  signOff(@Param("id") id: string, @Body() dto: SignOffBlogPostDto, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "SIGN_OFF";
    return this.service.transition(id, "signOff", user, { photoConsentConfirmed: dto.photoConsentConfirmed });
  }

  @Post(":id/approve")
  @Audited("BlogPost", "blogPost")
  approve(@Param("id") id: string, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "APPROVE";
    return this.service.transition(id, "approvePrincipal", user);
  }

  @Post(":id/publish")
  @Audited("BlogPost", "blogPost")
  publish(@Param("id") id: string, @Body() dto: PublishBlogPostDto, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "PUBLISH";
    return this.service.transition(id, "publish", user, { publishAt: dto.publishAt });
  }

  // FR10.8: separate from /publish so the bypass is always an explicit,
  // separately audited request, never an accident of who clicked Publish.
  @Post(":id/publish-directly")
  @Audited("BlogPost", "blogPost")
  publishDirectly(@Param("id") id: string, @Body() dto: PublishBlogPostDto, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "PUBLISH_DIRECTLY";
    return this.service.transition(id, "publishDirectly", user, { publishAt: dto.publishAt });
  }

  @Post(":id/request-changes")
  @Audited("BlogPost", "blogPost")
  requestChanges(@Param("id") id: string, @Body() dto: BlogReviewNoteDto, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "REQUEST_CHANGES";
    return this.service.transition(id, "requestChanges", user, { note: dto.note });
  }

  @Post(":id/reject")
  @Audited("BlogPost", "blogPost")
  reject(@Param("id") id: string, @Body() dto: BlogReviewNoteDto, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "REJECT";
    return this.service.transition(id, "reject", user, { note: dto.note });
  }

  @Post(":id/archive")
  @Audited("BlogPost", "blogPost")
  archive(@Param("id") id: string, @CurrentUser() user: RequestUser, @Req() req: AuditRequestOverrides) {
    req.auditAction = "ARCHIVE";
    return this.service.transition(id, "archive", user);
  }

  @Get(":id/revisions")
  revisions(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.service.revisions(id, user);
  }

  @Get(":id/comments")
  comments(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.service.comments(id, user);
  }

  @Post(":id/comments")
  addComment(@Param("id") id: string, @Body() dto: CreateBlogReviewCommentDto, @CurrentUser() user: RequestUser) {
    return this.service.addComment(id, dto, user);
  }

  @Post(":id/comments/:commentId/resolve")
  resolveComment(@Param("id") id: string, @Param("commentId") commentId: string, @CurrentUser() user: RequestUser) {
    return this.service.resolveComment(id, commentId, user);
  }
}
