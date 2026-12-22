import { NotificationType, Role } from "@prisma/client";
import type { PrismaService } from "../prisma/prisma.service";
import type { NotificationService } from "../notifications/notification";
import { BlogNotificationService } from "./blog-notifications";

function build() {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ firstName: "Tunde", lastName: "Bello" }) },
    blogEditorAssignment: { findMany: jest.fn().mockResolvedValue([{ userId: "lead" }, { userId: "editor2" }]) },
    staffAssignment: {
      findMany: jest.fn().mockResolvedValue([{ staff: { userId: "principal" } }, { staff: { userId: "vp" } }]),
    },
    userRole: { findMany: jest.fn().mockResolvedValue([{ userId: "admin" }]) },
    blogPostEvent: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const notifications = { notify: jest.fn() };
  const service = new BlogNotificationService(prisma as unknown as PrismaService, notifications as unknown as NotificationService);
  const sent = () => notifications.notify.mock.calls.map(([userId, type]) => `${type}:${userId}`).sort();
  return { prisma, notifications, service, sent };
}

const notice = (overrides: Record<string, unknown> = {}) => ({
  postId: "p1",
  postTitle: "Sports Day",
  actorUserId: "lead",
  writerUserIds: ["writer", "student"],
  note: null,
  ...overrides,
});

describe("BlogNotificationService (PRD FR10.16)", () => {
  it("BLOG_COMMISSIONED goes to the writers, with the deadline in Lagos time", async () => {
    const { service, notifications, sent } = build();
    await service.commissioned({ topic: "Sports Day", writingClosesAt: new Date("2026-12-24T15:00:00Z"), writerUserIds: ["writer", "student"] }, "lead");
    expect(sent()).toEqual(["BLOG_COMMISSIONED:student", "BLOG_COMMISSIONED:writer"]);
    expect(notifications.notify.mock.calls[0][2]).toEqual({ topic: "Sports Day", deadline: expect.stringContaining("16:00") });
  });

  it("BLOG_SUBMITTED goes to the editorial team, never the person who submitted or the writers", async () => {
    const { service, sent, prisma } = build();
    prisma.blogEditorAssignment.findMany.mockResolvedValue([{ userId: "lead" }, { userId: "editor2" }, { userId: "writer" }]);
    await service.submitted(notice({ actorUserId: "editor2" }));
    expect(sent()).toEqual(["BLOG_SUBMITTED:lead"]);
  });

  it("BLOG_SIGNED_OFF goes to every Principal, Headteacher and Vice Principal except the signer and writers", async () => {
    const { service, sent, prisma } = build();
    prisma.staffAssignment.findMany.mockResolvedValue(["principal", "vp", "writer", "lead"].map((userId) => ({ staff: { userId } })));
    await service.signedOff(notice());
    expect(sent()).toEqual(["BLOG_SIGNED_OFF:principal", "BLOG_SIGNED_OFF:vp"]);
  });

  it("BLOG_PRINCIPAL_APPROVED goes to the Admins, or to the Super-Admin when there is no Admin", async () => {
    const withAdmin = build();
    await withAdmin.service.principalApproved(notice({ actorUserId: "vp" }));
    expect(withAdmin.sent()).toEqual(["BLOG_PRINCIPAL_APPROVED:admin"]);

    const noAdmin = build();
    noAdmin.prisma.userRole.findMany.mockImplementation(async ({ where }: { where: { role: Role } }) =>
      where.role === Role.ADMIN ? [] : [{ userId: "owner" }],
    );
    await noAdmin.service.principalApproved(notice({ actorUserId: "vp" }));
    expect(noAdmin.sent()).toEqual(["BLOG_PRINCIPAL_APPROVED:owner"]);
  });

  it("an Admin who wrote the post isn't asked to approve it", async () => {
    const { service, sent, prisma } = build();
    prisma.userRole.findMany.mockResolvedValue([{ userId: "admin" }, { userId: "writer" }]);
    await service.principalApproved(notice({ actorUserId: "vp" }));
    expect(sent()).toEqual(["BLOG_PRINCIPAL_APPROVED:admin"]);
  });

  it("changes requested / rejected go to the writers and editors, with the reviewer's name and note", async () => {
    const { service, notifications, sent } = build();
    await service.sentBack(notice({ actorUserId: "vp", note: "Add the final score" }), "BLOG_CHANGES_REQUESTED");
    expect(sent()).toEqual(
      ["editor2", "lead", "student", "writer"].map((u) => `${NotificationType.BLOG_CHANGES_REQUESTED}:${u}`),
    );
    expect(notifications.notify.mock.calls[0][2]).toEqual({ postTitle: "Sports Day", actorName: "Tunde Bello", note: "Add the final score" });
  });

  it("BLOG_PUBLISHED goes to writers, editors and everyone who acted, except whoever published", async () => {
    const { service, sent, prisma } = build();
    prisma.blogPostEvent.findMany.mockResolvedValue([{ actorUserId: "lead" }, { actorUserId: "vp" }, { actorUserId: "admin" }]);
    await service.published("p1", "Sports Day", ["writer"], "admin");
    expect(sent()).toEqual(["editor2", "lead", "vp", "writer"].map((u) => `BLOG_PUBLISHED:${u}`));
  });

  it("a failed notification never throws, and the others still go out", async () => {
    const { service, notifications } = build();
    notifications.notify.mockRejectedValueOnce(new Error("template missing"));
    await expect(service.sentBack(notice({ actorUserId: "vp" }), "BLOG_REJECTED")).resolves.toBeUndefined();
    expect(notifications.notify).toHaveBeenCalledTimes(4);
  });
});
