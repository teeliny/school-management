import { BlogPostEventAction, BlogPostStage } from "@prisma/client";
import { BlogSweepProcessor } from "./blog-sweep.processor";

const NOW = new Date("2026-12-22T09:00:00Z");
const SCHEDULED_FOR = new Date("2026-12-22T08:59:00Z");

function buildPrismaMock() {
  const mock = {
    blogPost: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn(), update: jest.fn() },
    blogPostEvent: { create: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  };
  mock.$transaction.mockImplementation((fn: (tx: typeof mock) => unknown) => fn(mock));
  return mock;
}

function build(env: Record<string, string> = {}) {
  const prisma = buildPrismaMock();
  const queue = { add: jest.fn() };
  const config = { get: (key: string) => env[key] };
  const processor = new BlogSweepProcessor(prisma as never, queue as never, config as never);
  return { prisma, queue, processor };
}

describe("BlogSweepProcessor (PRD FR10.6)", () => {
  it("registers itself as a repeatable job once per boot", async () => {
    const { processor, queue } = build();
    await processor.onModuleInit();
    expect(queue.add).toHaveBeenCalledWith("sweep", {}, expect.objectContaining({ jobId: "blog-sweep-repeatable" }));
  });

  it("looks only for SCHEDULED posts whose publishAt has passed", async () => {
    const { processor, prisma } = build();
    await processor.publishDueScheduledPosts(NOW);
    expect(prisma.blogPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { stage: BlogPostStage.SCHEDULED, publishAt: { lte: NOW } } }),
    );
  });

  it("publishes a due post at its scheduled time, under the row lock, with a worker-authored event", async () => {
    const { processor, prisma } = build();
    prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
    prisma.blogPost.findUnique.mockResolvedValue({ stage: BlogPostStage.SCHEDULED, publishAt: SCHEDULED_FOR, publishedAt: null });

    await expect(processor.publishDueScheduledPosts(NOW)).resolves.toEqual(["p1"]);

    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.blogPost.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { stage: BlogPostStage.PUBLISHED, publishedAt: SCHEDULED_FOR, stageChangedAt: NOW, stageReminderSentAt: null },
    });
    expect(prisma.blogPostEvent.create).toHaveBeenCalledWith({
      data: {
        postId: "p1",
        action: BlogPostEventAction.PUBLISHED,
        fromStage: BlogPostStage.SCHEDULED,
        toStage: BlogPostStage.PUBLISHED,
        actorUserId: null,
        createdAt: NOW,
      },
    });
  });

  it("keeps the original publishedAt for a post that was live before (rescheduled after changes)", async () => {
    const { processor, prisma } = build();
    const firstLive = new Date("2026-11-01T10:00:00Z");
    prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
    prisma.blogPost.findUnique.mockResolvedValue({ stage: BlogPostStage.SCHEDULED, publishAt: SCHEDULED_FOR, publishedAt: firstLive });
    await processor.publishDueScheduledPosts(NOW);
    expect(prisma.blogPost.update.mock.calls[0][0].data.publishedAt).toBe(firstLive);
  });

  it.each([
    ["pulled back since the query", { stage: BlogPostStage.CHANGES_REQUESTED, publishAt: null, publishedAt: null }],
    ["rescheduled to later", { stage: BlogPostStage.SCHEDULED, publishAt: new Date("2026-12-23T09:00:00Z"), publishedAt: null }],
    ["already published", { stage: BlogPostStage.PUBLISHED, publishAt: SCHEDULED_FOR, publishedAt: SCHEDULED_FOR }],
  ])("re-checks under the lock and skips a post %s", async (_label, row) => {
    const { processor, prisma } = build();
    prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
    prisma.blogPost.findUnique.mockResolvedValue(row);
    await expect(processor.publishDueScheduledPosts(NOW)).resolves.toEqual([]);
    expect(prisma.blogPost.update).not.toHaveBeenCalled();
    expect(prisma.blogPostEvent.create).not.toHaveBeenCalled();
  });

  it("carries on past a post that fails", async () => {
    const { processor, prisma } = build();
    prisma.blogPost.findMany.mockResolvedValue([{ id: "bad" }, { id: "good" }]);
    prisma.blogPost.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      if (where.id === "bad") throw new Error("boom");
      return { stage: BlogPostStage.SCHEDULED, publishAt: SCHEDULED_FOR, publishedAt: null };
    });
    await expect(processor.publishDueScheduledPosts(NOW)).resolves.toEqual(["good"]);
  });

  describe("revalidation (FR10.9)", () => {
    const fetchMock = jest.fn();
    beforeEach(() => {
      fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
      global.fetch = fetchMock as never;
    });

    it("asks the web app once, after publishing, for every post it published", async () => {
      const { processor, prisma } = build({ WEB_BASE_URL: "https://school.example/", BLOG_REVALIDATE_SECRET: "s3cret" });
      prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }, { id: "p2" }]);
      prisma.blogPost.findUnique
        .mockResolvedValueOnce({ stage: BlogPostStage.SCHEDULED, publishAt: SCHEDULED_FOR, publishedAt: null, slug: "sports-day" })
        .mockResolvedValueOnce({ stage: BlogPostStage.SCHEDULED, publishAt: SCHEDULED_FOR, publishedAt: null, slug: "open-day" });
      await processor.publishDueScheduledPosts(NOW);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://school.example/api/revalidate");
      expect(init.headers.Authorization).toBe("Bearer s3cret");
      expect(JSON.parse(init.body)).toEqual({ slugs: ["sports-day", "open-day"] });
    });

    it("doesn't call out when nothing was published, or when it isn't configured", async () => {
      const { processor } = build({ WEB_BASE_URL: "https://school.example", BLOG_REVALIDATE_SECRET: "s3cret" });
      await processor.publishDueScheduledPosts(NOW);
      const unconfigured = build();
      unconfigured.prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
      unconfigured.prisma.blogPost.findUnique.mockResolvedValue({ stage: BlogPostStage.SCHEDULED, publishAt: SCHEDULED_FOR, publishedAt: null, slug: "x" });
      await expect(unconfigured.processor.publishDueScheduledPosts(NOW)).resolves.toEqual(["p1"]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("still reports the post as published when the web app is down", async () => {
      fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
      const { processor, prisma } = build({ WEB_BASE_URL: "https://school.example", BLOG_REVALIDATE_SECRET: "s3cret" });
      prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
      prisma.blogPost.findUnique.mockResolvedValue({ stage: BlogPostStage.SCHEDULED, publishAt: SCHEDULED_FOR, publishedAt: null, slug: "x" });
      await expect(processor.publishDueScheduledPosts(NOW)).resolves.toEqual(["p1"]);
    });
  });
});
