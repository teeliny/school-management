import { Logger, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import type { Job, Queue } from "bullmq";
import {
  BlogCommissionStatus,
  BlogPostEventAction,
  BlogPostStage,
  NotificationType,
  StudentStatus,
} from "@prisma/client";
import {
  BLOG_STAGE_REMINDER_LABELS,
  DEFAULT_BLOG_STAGE_REMINDER_DAYS,
  QUEUE_NAMES,
  formatBlogDeadline,
  requestBlogRevalidation,
} from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { WorkerNotificationService } from "../notifications/worker-notification.service";
import { adminIds, editorIds, principalTierIds } from "./blog-recipients";

// A post goes live at most this long after its publishAt. One sweep instead
// of a delayed job per post: nothing to cancel or move when a scheduled post
// is pulled back, rescheduled or bypass-published, and nothing lost if a
// job is dropped from Redis.
const SWEEP_INTERVAL_MS = 60 * 1000;
const REPEATABLE_JOB_ID = "blog-sweep-repeatable";
const WINDOW_CLOSING_NOTICE_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const REMINDER_STAGES = [
  BlogPostStage.IN_EDITORIAL_REVIEW,
  BlogPostStage.AWAITING_PRINCIPAL,
  BlogPostStage.AWAITING_ADMIN,
] as const;
type ReminderStage = (typeof REMINDER_STAGES)[number];

type PublishedPost = { id: string; slug: string | null; title: string; writerUserIds: string[] };

/**
 * PRD FR10.6 / FR10.16, every minute:
 *  1. flips SCHEDULED blog posts to PUBLISHED once publishAt passes, then
 *     revalidates the public pages and tells the post's participants;
 *  2. BLOG_WINDOW_CLOSING to writers 24 hours before their deadline;
 *  3. BLOG_STAGE_REMINDER to whoever must act when a post has sat at the
 *     same review stage for BLOG_STAGE_REMINDER_DAYS (default 3).
 * Each reminder is claimed with a conditional update before it's sent, so
 * overlapping sweeps can't send it twice. Mirrors the API's
 * BlogAccessService.changeStage for the stage flip.
 */
@Processor(QUEUE_NAMES.BLOG_SWEEP)
export class BlogSweepProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(BlogSweepProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.BLOG_SWEEP) private readonly sweepQueue: Queue,
    private readonly config: ConfigService,
    private readonly notifications: WorkerNotificationService,
  ) {
    super();
  }

  // Idempotent across worker restarts (BullMQ dedupes the repeatable by jobId).
  async onModuleInit() {
    await this.sweepQueue.add("sweep", {}, { repeat: { every: SWEEP_INTERVAL_MS }, jobId: REPEATABLE_JOB_ID });
  }

  async process(_job: Job): Promise<void> {
    const now = new Date();
    const published = await this.publishDueScheduledPosts(now);
    const closing = await this.sendWindowClosingReminders(now);
    const stalled = await this.sendStageReminders(now);
    if (published.length + closing + stalled > 0) {
      this.logger.log(`Blog sweep: published ${published.length}, window reminders ${closing}, stage reminders ${stalled}`);
    }
  }

  // ---------------------------------------------------------------------
  // 1. Scheduled publishing
  // ---------------------------------------------------------------------

  /** Returns the ids it published. Each post is its own transaction, so one failure doesn't block the rest. */
  async publishDueScheduledPosts(now: Date): Promise<string[]> {
    const due = await this.prisma.blogPost.findMany({
      where: { stage: BlogPostStage.SCHEDULED, publishAt: { lte: now } },
      select: { id: true },
      orderBy: { publishAt: "asc" },
    });

    const published: PublishedPost[] = [];
    for (const { id } of due) {
      try {
        const post = await this.publishOne(id, now);
        if (post) published.push(post);
      } catch (error) {
        this.logger.error(`Failed to publish scheduled blog post ${id}: ${String(error)}`);
      }
    }
    // After the commits: the web app re-reads the now-live posts, then people hear about them.
    await this.revalidate(published.flatMap((p) => (p.slug ? [p.slug] : [])));
    for (const post of published) await this.notifyPublished(post);
    return published.map((p) => p.id);
  }

  /** FR10.9. Never throws. */
  private async revalidate(slugs: string[]) {
    if (slugs.length === 0) return;
    const result = await requestBlogRevalidation({
      webBaseUrl: this.config.get<string>("WEB_BASE_URL"),
      secret: this.config.get<string>("BLOG_REVALIDATE_SECRET"),
      slugs,
    });
    if (!result.ok && !("skipped" in result)) {
      this.logger.warn(`Blog revalidation failed for ${slugs.join(", ")}: ${result.error}`);
    }
  }

  /** The published post, or null if it was skipped (pulled back, rescheduled, already live). */
  private publishOne(id: string, now: Date): Promise<PublishedPost | null> {
    return this.prisma.$transaction(async (tx) => {
      // Same lock the API takes for every stage change, so an Admin pulling
      // the post back at this exact moment can't interleave with us.
      await tx.$queryRaw`SELECT id FROM blog_posts WHERE id = ${id} FOR UPDATE`;
      const post = await tx.blogPost.findUnique({
        where: { id },
        select: {
          stage: true,
          publishAt: true,
          publishedAt: true,
          slug: true,
          title: true,
          commission: { select: { writers: { select: { userId: true } } } },
        },
      });
      // Re-checked under the lock: it may have been pulled back or rescheduled since the query above.
      if (!post || post.stage !== BlogPostStage.SCHEDULED || !post.publishAt || post.publishAt > now) return null;

      await tx.blogPost.update({
        where: { id },
        data: {
          stage: BlogPostStage.PUBLISHED,
          // The intended time, not the sweep's tick, so ordering on the
          // public list matches what the Admin scheduled.
          publishedAt: post.publishedAt ?? post.publishAt,
          stageChangedAt: now,
          stageReminderSentAt: null,
        },
      });
      await tx.blogPostEvent.create({
        data: {
          postId: id,
          action: BlogPostEventAction.PUBLISHED,
          fromStage: BlogPostStage.SCHEDULED,
          toStage: BlogPostStage.PUBLISHED,
          actorUserId: null,
          createdAt: now,
        },
      });
      return { id, slug: post.slug, title: post.title, writerUserIds: post.commission?.writers.map((w) => w.userId) ?? [] };
    });
  }

  /** Same audience as the API's BlogNotificationService.published: writers, editors, everyone who acted. */
  private async notifyPublished(post: PublishedPost) {
    const actors = await this.prisma.blogPostEvent.findMany({
      where: { postId: post.id, actorUserId: { not: null } },
      select: { actorUserId: true },
      distinct: ["actorUserId"],
    });
    const recipients = [...post.writerUserIds, ...(await editorIds(this.prisma)), ...actors.map((a) => a.actorUserId as string)];
    await this.send(recipients, NotificationType.BLOG_PUBLISHED, { postTitle: post.title });
  }

  // ---------------------------------------------------------------------
  // 2. Writing window closing (FR10.16: 24 hours before the deadline)
  // ---------------------------------------------------------------------

  async sendWindowClosingReminders(now: Date): Promise<number> {
    const commissions = await this.prisma.blogCommission.findMany({
      where: {
        status: BlogCommissionStatus.OPEN,
        windowClosingNotifiedAt: null,
        writingClosesAt: { gt: now, lte: new Date(now.getTime() + WINDOW_CLOSING_NOTICE_MS) },
        // Only while the writers still have something to do.
        post: { stage: { in: [BlogPostStage.DRAFT, BlogPostStage.CHANGES_REQUESTED] } },
      },
      select: {
        id: true,
        writingClosesAt: true,
        post: { select: { title: true } },
        writers: { select: { userId: true, user: { select: { studentProfile: { select: { status: true } } } } } },
      },
    });

    let sent = 0;
    for (const c of commissions) {
      // Claim first: whichever sweep flips the column owns the reminder.
      const claimed = await this.prisma.blogCommission.updateMany({
        where: { id: c.id, windowClosingNotifiedAt: null },
        data: { windowClosingNotifiedAt: now },
      });
      if (claimed.count !== 1) continue;
      // A student who has left ACTIVE has lost write access, so isn't reminded.
      const writers = c.writers
        .filter((w) => !w.user.studentProfile || w.user.studentProfile.status === StudentStatus.ACTIVE)
        .map((w) => w.userId);
      await this.send(writers, NotificationType.BLOG_WINDOW_CLOSING, {
        postTitle: c.post?.title ?? "your blog post",
        deadline: formatBlogDeadline(c.writingClosesAt),
      });
      sent++;
    }
    return sent;
  }

  // ---------------------------------------------------------------------
  // 3. Stalled at a review stage (FR10.16)
  // ---------------------------------------------------------------------

  private reminderDays(): number {
    const raw = Number(this.config.get<string>("BLOG_STAGE_REMINDER_DAYS"));
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_BLOG_STAGE_REMINDER_DAYS;
  }

  async sendStageReminders(now: Date): Promise<number> {
    const days = this.reminderDays();
    const posts = await this.prisma.blogPost.findMany({
      where: {
        stage: { in: [...REMINDER_STAGES] },
        stageReminderSentAt: null,
        stageChangedAt: { lte: new Date(now.getTime() - days * DAY_MS) },
      },
      select: {
        id: true,
        title: true,
        stage: true,
        stageChangedAt: true,
        commission: { select: { leadEditorUserId: true, writers: { select: { userId: true } } } },
      },
    });

    let sent = 0;
    for (const post of posts) {
      // Claimed for this exact stage: a stage change in between resets the
      // column and moves the post out of this stage, so this fails cleanly.
      const claimed = await this.prisma.blogPost.updateMany({
        where: { id: post.id, stage: post.stage, stageReminderSentAt: null },
        data: { stageReminderSentAt: now },
      });
      if (claimed.count !== 1) continue;
      const stage = post.stage as ReminderStage;
      const recipients = await this.whoActsAt(post.id, stage, post.commission);
      await this.send(recipients, NotificationType.BLOG_STAGE_REMINDER, {
        postTitle: post.title,
        stageLabel: BLOG_STAGE_REMINDER_LABELS[stage],
        // How long it has actually waited (a sweep that was down can be late).
        days: String(Math.max(days, Math.floor((now.getTime() - post.stageChangedAt.getTime()) / DAY_MS))),
      });
      sent++;
    }
    return sent;
  }

  /** The people who can move the post on from this stage; never its own writers. */
  private async whoActsAt(
    postId: string,
    stage: ReminderStage,
    commission: { leadEditorUserId: string; writers: { userId: string }[] } | null,
  ): Promise<string[]> {
    const writers = commission?.writers.map((w) => w.userId) ?? [];
    let candidates: string[];
    if (stage === BlogPostStage.IN_EDITORIAL_REVIEW) {
      // The lead editor signs off; if they've left the team, any editor can act.
      const editors = await editorIds(this.prisma);
      candidates = commission && editors.includes(commission.leadEditorUserId) ? [commission.leadEditorUserId] : editors;
    } else if (stage === BlogPostStage.AWAITING_PRINCIPAL) {
      const signOff = await this.prisma.blogPostEvent.findFirst({
        where: { postId, action: BlogPostEventAction.SIGNED_OFF },
        orderBy: { createdAt: "desc" },
        select: { actorUserId: true },
      });
      candidates = (await principalTierIds(this.prisma)).filter((id) => id !== signOff?.actorUserId);
    } else {
      candidates = await adminIds(this.prisma, writers);
    }
    return candidates.filter((id) => !writers.includes(id));
  }

  private async send(recipients: string[], type: NotificationType, vars: Record<string, string>) {
    for (const userId of [...new Set(recipients)]) {
      try {
        await this.notifications.notify(userId, type, vars);
      } catch (error) {
        this.logger.warn(`Failed to send ${type} notification to ${userId}: ${String(error)}`);
      }
    }
  }
}
