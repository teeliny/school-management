import { Injectable, Logger } from "@nestjs/common";
import { AssignmentType, NotificationType, Role, UserStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationService } from "../notifications/notification";
import { formatBlogDeadline } from "@school/types";

const PRINCIPAL_TIER: AssignmentType[] = [
  AssignmentType.PRINCIPAL,
  AssignmentType.HEADTEACHER,
  AssignmentType.VICE_PRINCIPAL,
];

export interface BlogStageNotice {
  postId: string;
  postTitle: string;
  actorUserId: string;
  /** Writer user ids of the post's commission (empty for a direct post). */
  writerUserIds: string[];
  note?: string | null;
}

/**
 * PRD FR10.16: who hears about each blog step. Always after the database
 * change has committed, and never allowed to fail the request (same contract
 * as HomeworkService.notifySafely). The person who acted is never notified
 * about their own action, and writers are never asked to review their own post.
 */
@Injectable()
export class BlogNotificationService {
  private readonly logger = new Logger(BlogNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  async commissioned(commission: { topic: string; writingClosesAt: Date; writerUserIds: string[] }, actorUserId: string) {
    await this.send(commission.writerUserIds, NotificationType.BLOG_COMMISSIONED, {
      topic: commission.topic,
      deadline: formatBlogDeadline(commission.writingClosesAt),
    }, [actorUserId]);
  }

  /** Writer (or an editor) submitted: the editorial team reviews it. */
  async submitted(n: BlogStageNotice) {
    await this.send(await this.editorIds(), NotificationType.BLOG_SUBMITTED, await this.vars(n), [n.actorUserId, ...n.writerUserIds]);
  }

  /** Lead editor signed off: any Principal, Headteacher or Vice Principal may approve. */
  async signedOff(n: BlogStageNotice) {
    await this.send(await this.principalTierIds(), NotificationType.BLOG_SIGNED_OFF, await this.vars(n), [
      n.actorUserId,
      ...n.writerUserIds,
    ]);
  }

  /** Principal tier approved: Admins give final approval (the Super-Admin only if there's no Admin). */
  async principalApproved(n: BlogStageNotice) {
    await this.send(await this.adminIds(n.writerUserIds), NotificationType.BLOG_PRINCIPAL_APPROVED, await this.vars(n), [
      n.actorUserId,
      ...n.writerUserIds,
    ]);
  }

  /** Changes requested or rejected (or the commission cancelled): the writers and the editors. */
  async sentBack(n: BlogStageNotice, type: "BLOG_CHANGES_REQUESTED" | "BLOG_REJECTED") {
    const recipients = [...n.writerUserIds, ...(await this.editorIds())];
    await this.send(recipients, NotificationType[type], await this.vars(n), [n.actorUserId]);
  }

  /**
   * Live on the site: the writers, the editorial team, and everyone who acted
   * on the post along the way. Not every Admin/Principal in the school, only
   * those who took part.
   */
  async published(postId: string, postTitle: string, writerUserIds: string[], actorUserId: string | null) {
    const actors = await this.prisma.blogPostEvent.findMany({
      where: { postId, actorUserId: { not: null } },
      select: { actorUserId: true },
      distinct: ["actorUserId"],
    });
    const recipients = [...writerUserIds, ...(await this.editorIds()), ...actors.map((a) => a.actorUserId as string)];
    await this.send(recipients, NotificationType.BLOG_PUBLISHED, { postTitle }, actorUserId ? [actorUserId] : []);
  }

  // ---------------------------------------------------------------------

  private async vars(n: BlogStageNotice): Promise<Record<string, string>> {
    const actor = await this.prisma.user.findUnique({ where: { id: n.actorUserId }, select: { firstName: true, lastName: true } });
    return {
      postTitle: n.postTitle,
      actorName: actor ? `${actor.firstName} ${actor.lastName}` : "Someone",
      note: n.note?.trim() || "No note given",
    };
  }

  private async editorIds(): Promise<string[]> {
    const rows = await this.prisma.blogEditorAssignment.findMany({
      where: { isActive: true, user: { status: UserStatus.active, deletedAt: null } },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  private async principalTierIds(): Promise<string[]> {
    const rows = await this.prisma.staffAssignment.findMany({
      where: {
        isActive: true,
        assignmentType: { in: PRINCIPAL_TIER },
        staff: { user: { status: UserStatus.active, deletedAt: null } },
      },
      select: { staff: { select: { userId: true } } },
    });
    return rows.map((r) => r.staff.userId);
  }

  private async adminIds(exclude: string[]): Promise<string[]> {
    const usersWith = async (role: Role) =>
      (
        await this.prisma.userRole.findMany({
          where: { role, isActive: true, user: { status: UserStatus.active, deletedAt: null } },
          select: { userId: true },
        })
      )
        .map((r) => r.userId)
        .filter((id) => !exclude.includes(id));
    const admins = await usersWith(Role.ADMIN);
    return admins.length > 0 ? admins : usersWith(Role.SUPER_ADMIN);
  }

  private async send(recipients: string[], type: NotificationType, vars: Record<string, string>, exclude: string[] = []) {
    const unique = [...new Set(recipients)].filter((id) => !exclude.includes(id));
    for (const userId of unique) {
      try {
        await this.notifications.notify(userId, type, vars);
      } catch (error) {
        this.logger.warn(`Failed to send ${type} notification to ${userId}: ${String(error)}`);
      }
    }
  }
}
