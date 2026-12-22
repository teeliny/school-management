import { Logger, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import type { Job, Queue } from "bullmq";
import { BlogPostEventAction, BlogPostStage } from "@prisma/client";
import { QUEUE_NAMES, requestBlogRevalidation } from "@school/types";
import { PrismaService } from "../prisma/prisma.service";

// A post goes live at most this long after its publishAt. One sweep instead
// of a delayed job per post: nothing to cancel or move when a scheduled post
// is pulled back, rescheduled or bypass-published, and nothing lost if a
// job is dropped from Redis.
const SWEEP_INTERVAL_MS = 60 * 1000;
const REPEATABLE_JOB_ID = "blog-sweep-repeatable";

/**
 * PRD FR10.6: flips SCHEDULED blog posts to PUBLISHED once publishAt passes.
 * The worker is the actor (BlogPostEvent.actorUserId = null). Mirrors the
 * API's BlogAccessService.changeStage: same row lock, same reset of the
 * reminder clock, same timeline event.
 */
@Processor(QUEUE_NAMES.BLOG_SWEEP)
export class BlogSweepProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(BlogSweepProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.BLOG_SWEEP) private readonly sweepQueue: Queue,
    private readonly config: ConfigService,
  ) {
    super();
  }

  // Idempotent across worker restarts (BullMQ dedupes the repeatable by jobId).
  async onModuleInit() {
    await this.sweepQueue.add("sweep", {}, { repeat: { every: SWEEP_INTERVAL_MS }, jobId: REPEATABLE_JOB_ID });
  }

  async process(_job: Job): Promise<void> {
    const published = await this.publishDueScheduledPosts(new Date());
    if (published.length > 0) this.logger.log(`Published ${published.length} scheduled blog post(s)`);
  }

  /** Returns the ids it published. Each post is its own transaction, so one failure doesn't block the rest. */
  async publishDueScheduledPosts(now: Date): Promise<string[]> {
    const due = await this.prisma.blogPost.findMany({
      where: { stage: BlogPostStage.SCHEDULED, publishAt: { lte: now } },
      select: { id: true },
      orderBy: { publishAt: "asc" },
    });

    const published: string[] = [];
    const slugs: string[] = [];
    for (const { id } of due) {
      try {
        const slug = await this.publishOne(id, now);
        if (slug !== false) {
          published.push(id);
          if (slug) slugs.push(slug);
        }
      } catch (error) {
        this.logger.error(`Failed to publish scheduled blog post ${id}: ${String(error)}`);
      }
    }
    await this.revalidate(slugs);
    return published;
  }

  /** FR10.9: after the commits, so the web app re-reads the now-live posts. Never throws. */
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

  /** The post's slug if it was published by this call (null if it has none), false if skipped. */
  private publishOne(id: string, now: Date): Promise<string | null | false> {
    return this.prisma.$transaction(async (tx) => {
      // Same lock the API takes for every stage change, so an Admin pulling
      // the post back at this exact moment can't interleave with us.
      await tx.$queryRaw`SELECT id FROM blog_posts WHERE id = ${id} FOR UPDATE`;
      const post = await tx.blogPost.findUnique({
        where: { id },
        select: { stage: true, publishAt: true, publishedAt: true, slug: true },
      });
      // Re-checked under the lock: it may have been pulled back or rescheduled since the query above.
      if (!post || post.stage !== BlogPostStage.SCHEDULED || !post.publishAt || post.publishAt > now) return false;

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
      return post.slug;
    });
  }
}
