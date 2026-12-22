import { Controller, Get, Injectable, NotFoundException, Param, Query } from "@nestjs/common";
import { BlogPostStage, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

const PAGE_SIZE = 12;

// Exactly what the public site may see: never stage history, reviewers,
// writer user ids or anything internal. The byline is the frozen snapshot
// (FR10.11), never a live join to User.
const publicSelect = {
  id: true,
  slug: true,
  title: true,
  excerpt: true,
  coverImageKey: true,
  bylineSnapshot: true,
  publishedAt: true,
  updatedAt: true,
} satisfies Prisma.BlogPostSelect;

/** FR10.9: what counts as live. A SCHEDULED post isn't, until the worker flips it. */
export function livePostWhere(now: Date = new Date()): Prisma.BlogPostWhereInput {
  return { stage: BlogPostStage.PUBLISHED, publishedAt: { lte: now }, archivedAt: null, slug: { not: null } };
}

@Injectable()
export class BlogPublicService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The public shape: the cover as a BlogMedia id (served by the web app's
   * /blog-media/[id] route), never a storage key, and no internal post id.
   */
  private async toPublic<T extends { id: string; coverImageKey: string | null }>(posts: T[]) {
    const keys = posts.map((p) => p.coverImageKey).filter((k): k is string => k !== null);
    const covers = keys.length
      ? await this.prisma.blogMedia.findMany({
          where: { storageKey: { in: keys }, postId: { in: posts.map((p) => p.id) } },
          select: { id: true, storageKey: true },
        })
      : [];
    const byKey = new Map(covers.map((c) => [c.storageKey, c.id]));
    return posts.map(({ id: _id, coverImageKey, ...rest }) => ({
      ...rest,
      coverMediaId: coverImageKey ? (byKey.get(coverImageKey) ?? null) : null,
    }));
  }

  async list(page: number) {
    const where = livePostWhere();
    const [total, posts] = await Promise.all([
      this.prisma.blogPost.count({ where }),
      this.prisma.blogPost.findMany({
        where,
        select: publicSelect,
        orderBy: { publishedAt: "desc" },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
    ]);
    return { posts: await this.toPublic(posts), page, pageSize: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
  }

  async bySlug(slug: string) {
    const post = await this.prisma.blogPost.findFirst({
      where: { ...livePostWhere(), slug },
      select: { ...publicSelect, body: true },
    });
    if (!post) throw new NotFoundException("Post not found");
    return (await this.toPublic([post]))[0];
  }

  /** For the sitemap and RSS feed. */
  slugs() {
    return this.prisma.blogPost.findMany({
      where: livePostWhere(),
      select: { slug: true, updatedAt: true, publishedAt: true },
      orderBy: { publishedAt: "desc" },
    });
  }
}

/**
 * Unauthenticated, like the public-inquiries endpoints: no guards at all.
 * Read-only, so no throttling beyond whatever the platform applies.
 */
@Controller("public/blog")
export class BlogPublicController {
  constructor(private readonly service: BlogPublicService) {}

  @Get("posts")
  list(@Query("page") page?: string) {
    const n = Number.parseInt(page ?? "1", 10);
    return this.service.list(Number.isFinite(n) && n > 0 ? n : 1);
  }

  @Get("slugs")
  slugs() {
    return this.service.slugs();
  }

  @Get("posts/:slug")
  bySlug(@Param("slug") slug: string) {
    return this.service.bySlug(slug);
  }
}
