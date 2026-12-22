import { AssignmentType, Role, UserStatus } from "@prisma/client";
import type { PrismaService } from "../prisma/prisma.service";

// Who a worker-sent blog notification goes to. Duplicated from apps/api's
// BlogNotificationService on purpose: the worker can't import across the
// process boundary (same precedent as WorkerNotificationService). Keep the
// two in sync.

const PRINCIPAL_TIER: AssignmentType[] = [
  AssignmentType.PRINCIPAL,
  AssignmentType.HEADTEACHER,
  AssignmentType.VICE_PRINCIPAL,
];
const activeUser = { status: UserStatus.active, deletedAt: null };

export async function editorIds(prisma: PrismaService): Promise<string[]> {
  const rows = await prisma.blogEditorAssignment.findMany({
    where: { isActive: true, user: activeUser },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}

export async function principalTierIds(prisma: PrismaService): Promise<string[]> {
  const rows = await prisma.staffAssignment.findMany({
    where: { isActive: true, assignmentType: { in: PRINCIPAL_TIER }, staff: { user: activeUser } },
    select: { staff: { select: { userId: true } } },
  });
  return rows.map((r) => r.staff.userId);
}

/** Admins give final approval; the Super-Admin is asked only if there's no Admin. */
export async function adminIds(prisma: PrismaService, exclude: string[]): Promise<string[]> {
  const usersWith = async (role: Role) =>
    (await prisma.userRole.findMany({ where: { role, isActive: true, user: activeUser }, select: { userId: true } }))
      .map((r) => r.userId)
      .filter((id) => !exclude.includes(id));
  const admins = await usersWith(Role.ADMIN);
  return admins.length > 0 ? admins : usersWith(Role.SUPER_ADMIN);
}
