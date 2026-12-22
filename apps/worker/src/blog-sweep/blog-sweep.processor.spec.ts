import { AssignmentType, BlogCommissionStatus, BlogPostEventAction, BlogPostStage, Role, StudentStatus } from "@prisma/client";
import { BlogSweepProcessor } from "./blog-sweep.processor";

const NOW = new Date("2026-12-22T09:00:00Z");
const SCHEDULED_FOR = new Date("2026-12-22T08:59:00Z");

function buildPrismaMock() {
  const mock = {
    blogPost: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    blogPostEvent: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
    blogCommission: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    blogEditorAssignment: { findMany: jest.fn().mockResolvedValue([]) },
    staffAssignment: { findMany: jest.fn().mockResolvedValue([]) },
    userRole: { findMany: jest.fn().mockResolvedValue([]) },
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
  const notifications = { notify: jest.fn() };
  const processor = new BlogSweepProcessor(prisma as never, queue as never, config as never, notifications as never);
  return { prisma, queue, processor, notifications };
}

const scheduledRow = (overrides: Record<string, unknown> = {}) => ({
  stage: BlogPostStage.SCHEDULED,
  publishAt: SCHEDULED_FOR,
  publishedAt: null,
  slug: "sports-day",
  title: "Sports Day",
  commission: { writers: [{ userId: "writer" }] },
  ...overrides,
});

const notified = (n: { notify: jest.Mock }) => n.notify.mock.calls.map(([userId, type]) => `${type}:${userId}`).sort();

describe("BlogSweepProcessor", () => {
  it("registers itself as a repeatable job once per boot", async () => {
    const { processor, queue } = build();
    await processor.onModuleInit();
    expect(queue.add).toHaveBeenCalledWith("sweep", {}, expect.objectContaining({ jobId: "blog-sweep-repeatable" }));
  });

  describe("scheduled publishing (FR10.6)", () => {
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
      prisma.blogPost.findUnique.mockResolvedValue(scheduledRow());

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

    it("keeps the original publishedAt for a post that was live before", async () => {
      const { processor, prisma } = build();
      const firstLive = new Date("2026-11-01T10:00:00Z");
      prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
      prisma.blogPost.findUnique.mockResolvedValue(scheduledRow({ publishedAt: firstLive }));
      await processor.publishDueScheduledPosts(NOW);
      expect(prisma.blogPost.update.mock.calls[0][0].data.publishedAt).toBe(firstLive);
    });

    it.each([
      ["pulled back since the query", { stage: BlogPostStage.CHANGES_REQUESTED, publishAt: null }],
      ["rescheduled to later", { publishAt: new Date("2026-12-23T09:00:00Z") }],
      ["already published", { stage: BlogPostStage.PUBLISHED, publishedAt: SCHEDULED_FOR }],
    ])("re-checks under the lock and skips a post %s", async (_label, overrides) => {
      const { processor, prisma, notifications } = build();
      prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
      prisma.blogPost.findUnique.mockResolvedValue(scheduledRow(overrides));
      await expect(processor.publishDueScheduledPosts(NOW)).resolves.toEqual([]);
      expect(prisma.blogPost.update).not.toHaveBeenCalled();
      expect(prisma.blogPostEvent.create).not.toHaveBeenCalled();
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it("carries on past a post that fails", async () => {
      const { processor, prisma } = build();
      prisma.blogPost.findMany.mockResolvedValue([{ id: "bad" }, { id: "good" }]);
      prisma.blogPost.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
        if (where.id === "bad") throw new Error("boom");
        return scheduledRow();
      });
      await expect(processor.publishDueScheduledPosts(NOW)).resolves.toEqual(["good"]);
    });

    it("tells the writers, the editors and everyone who acted, once each (FR10.16)", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
      prisma.blogPost.findUnique.mockResolvedValue(scheduledRow());
      prisma.blogEditorAssignment.findMany.mockResolvedValue([{ userId: "lead" }, { userId: "editor2" }]);
      prisma.blogPostEvent.findMany.mockResolvedValue([{ actorUserId: "lead" }, { actorUserId: "vp" }, { actorUserId: "admin" }]);
      await processor.publishDueScheduledPosts(NOW);
      expect(notified(notifications)).toEqual(
        ["admin", "editor2", "lead", "vp", "writer"].map((u) => `BLOG_PUBLISHED:${u}`),
      );
      expect(notifications.notify.mock.calls[0][2]).toEqual({ postTitle: "Sports Day" });
    });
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
      prisma.blogPost.findUnique.mockResolvedValueOnce(scheduledRow()).mockResolvedValueOnce(scheduledRow({ slug: "open-day" }));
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
      unconfigured.prisma.blogPost.findUnique.mockResolvedValue(scheduledRow());
      await expect(unconfigured.processor.publishDueScheduledPosts(NOW)).resolves.toEqual(["p1"]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("still reports the post as published when the web app is down", async () => {
      fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
      const { processor, prisma } = build({ WEB_BASE_URL: "https://school.example", BLOG_REVALIDATE_SECRET: "s3cret" });
      prisma.blogPost.findMany.mockResolvedValue([{ id: "p1" }]);
      prisma.blogPost.findUnique.mockResolvedValue(scheduledRow());
      await expect(processor.publishDueScheduledPosts(NOW)).resolves.toEqual(["p1"]);
    });
  });

  describe("writing window closing (FR10.16)", () => {
    const commission = {
      id: "c1",
      writingClosesAt: new Date("2026-12-22T20:00:00Z"),
      post: { title: "Sports Day" },
      writers: [
        { userId: "teacher", user: { studentProfile: null } },
        { userId: "student", user: { studentProfile: { status: StudentStatus.ACTIVE } } },
        { userId: "left", user: { studentProfile: { status: StudentStatus.WITHDRAWN } } },
      ],
    };

    it("looks for open commissions closing within 24 hours whose post is still with the writers", async () => {
      const { processor, prisma } = build();
      await processor.sendWindowClosingReminders(NOW);
      expect(prisma.blogCommission.findMany.mock.calls[0][0].where).toEqual({
        status: BlogCommissionStatus.OPEN,
        windowClosingNotifiedAt: null,
        writingClosesAt: { gt: NOW, lte: new Date("2026-12-23T09:00:00Z") },
        post: { stage: { in: [BlogPostStage.DRAFT, BlogPostStage.CHANGES_REQUESTED] } },
      });
    });

    it("claims the reminder, then tells the writers who can still write", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogCommission.findMany.mockResolvedValue([commission]);
      prisma.blogCommission.updateMany.mockResolvedValue({ count: 1 });
      await expect(processor.sendWindowClosingReminders(NOW)).resolves.toBe(1);
      expect(prisma.blogCommission.updateMany).toHaveBeenCalledWith({
        where: { id: "c1", windowClosingNotifiedAt: null },
        data: { windowClosingNotifiedAt: NOW },
      });
      expect(notified(notifications)).toEqual(["BLOG_WINDOW_CLOSING:student", "BLOG_WINDOW_CLOSING:teacher"]);
      expect(notifications.notify.mock.calls[0][2]).toEqual({ postTitle: "Sports Day", deadline: expect.stringContaining("21:00") });
    });

    it("sends nothing if another sweep already claimed it", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogCommission.findMany.mockResolvedValue([commission]);
      prisma.blogCommission.updateMany.mockResolvedValue({ count: 0 });
      await expect(processor.sendWindowClosingReminders(NOW)).resolves.toBe(0);
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe("stage reminders (FR10.16)", () => {
    const post = (stage: BlogPostStage) => ({
      id: "p1",
      title: "Sports Day",
      stage,
      stageChangedAt: new Date("2026-12-17T08:00:00Z"),
      commission: { leadEditorUserId: "lead", writers: [{ userId: "writer" }] },
    });

    it("waits BLOG_STAGE_REMINDER_DAYS (default 3) at one of the three review stages", async () => {
      const { processor, prisma } = build();
      await processor.sendStageReminders(NOW);
      expect(prisma.blogPost.findMany.mock.calls[0][0].where).toEqual({
        stage: { in: [BlogPostStage.IN_EDITORIAL_REVIEW, BlogPostStage.AWAITING_PRINCIPAL, BlogPostStage.AWAITING_ADMIN] },
        stageReminderSentAt: null,
        stageChangedAt: { lte: new Date("2026-12-19T09:00:00Z") },
      });
      const custom = build({ BLOG_STAGE_REMINDER_DAYS: "5" });
      await custom.processor.sendStageReminders(NOW);
      expect(custom.prisma.blogPost.findMany.mock.calls[0][0].where.stageChangedAt).toEqual({ lte: new Date("2026-12-17T09:00:00Z") });
    });

    it("reminds the lead editor at editorial review", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogPost.findMany.mockResolvedValue([post(BlogPostStage.IN_EDITORIAL_REVIEW)]);
      prisma.blogPost.updateMany.mockResolvedValue({ count: 1 });
      prisma.blogEditorAssignment.findMany.mockResolvedValue([{ userId: "lead" }, { userId: "editor2" }]);
      await processor.sendStageReminders(NOW);
      expect(notified(notifications)).toEqual(["BLOG_STAGE_REMINDER:lead"]);
      expect(notifications.notify.mock.calls[0][2]).toEqual({ postTitle: "Sports Day", stageLabel: "editorial review", days: "5" });
    });

    it("falls back to every editor if the lead has left the team", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogPost.findMany.mockResolvedValue([post(BlogPostStage.IN_EDITORIAL_REVIEW)]);
      prisma.blogPost.updateMany.mockResolvedValue({ count: 1 });
      prisma.blogEditorAssignment.findMany.mockResolvedValue([{ userId: "editor2" }, { userId: "editor3" }]);
      await processor.sendStageReminders(NOW);
      expect(notified(notifications)).toEqual(["BLOG_STAGE_REMINDER:editor2", "BLOG_STAGE_REMINDER:editor3"]);
    });

    it("reminds the Principal tier, except the signing editor and the writers", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogPost.findMany.mockResolvedValue([post(BlogPostStage.AWAITING_PRINCIPAL)]);
      prisma.blogPost.updateMany.mockResolvedValue({ count: 1 });
      prisma.staffAssignment.findMany.mockResolvedValue(
        ["principal", "vp", "writer", "signer"].map((userId) => ({ staff: { userId } })),
      );
      prisma.blogPostEvent.findFirst.mockResolvedValue({ actorUserId: "signer" });
      await processor.sendStageReminders(NOW);
      expect(prisma.staffAssignment.findMany.mock.calls[0][0].where.assignmentType).toEqual({
        in: [AssignmentType.PRINCIPAL, AssignmentType.HEADTEACHER, AssignmentType.VICE_PRINCIPAL],
      });
      expect(notified(notifications)).toEqual(["BLOG_STAGE_REMINDER:principal", "BLOG_STAGE_REMINDER:vp"]);
    });

    it("reminds the Admins at final approval, and the Super-Admin only if there is no Admin", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogPost.findMany.mockResolvedValue([post(BlogPostStage.AWAITING_ADMIN)]);
      prisma.blogPost.updateMany.mockResolvedValue({ count: 1 });
      prisma.userRole.findMany.mockImplementation(async ({ where }: { where: { role: Role } }) =>
        where.role === Role.ADMIN ? [] : [{ userId: "owner" }],
      );
      await processor.sendStageReminders(NOW);
      expect(notified(notifications)).toEqual(["BLOG_STAGE_REMINDER:owner"]);
    });

    it("claims per stage, and skips a post that moved on or was already reminded", async () => {
      const { processor, prisma, notifications } = build();
      prisma.blogPost.findMany.mockResolvedValue([post(BlogPostStage.AWAITING_ADMIN)]);
      prisma.blogPost.updateMany.mockResolvedValue({ count: 0 });
      await expect(processor.sendStageReminders(NOW)).resolves.toBe(0);
      expect(prisma.blogPost.updateMany).toHaveBeenCalledWith({
        where: { id: "p1", stage: BlogPostStage.AWAITING_ADMIN, stageReminderSentAt: null },
        data: { stageReminderSentAt: NOW },
      });
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });
});
