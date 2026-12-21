import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { AssignmentType, UserStatus } from "@prisma/client";
import { AbilityFactory } from "../casl/ability.factory";
import type { RequestUser } from "../auth/jwt.strategy";
import type { PrismaService } from "../prisma/prisma.service";
import { BlogAccessService } from "./blog-access";
import { BlogEditorialTeamService, MAX_BLOG_EDITORS } from "./blog-editorial-team";

function buildPrismaMock() {
  const mock = {
    staffAssignment: { findMany: jest.fn() },
    blogEditorAssignment: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    blogCommission: { count: jest.fn() },
    user: { findUnique: jest.fn() },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  mock.$transaction.mockImplementation((fn: (tx: typeof mock) => unknown) => fn(mock));
  return mock;
}

const user = (id: string, roles: string[] = ["STAFF"]): RequestUser => ({ id, roles, assignmentTypes: [] });

describe("BlogEditorialTeamService (PRD FR10.1)", () => {
  let prisma: ReturnType<typeof buildPrismaMock>;
  let access: BlogAccessService;
  let service: BlogEditorialTeamService;

  /** Fresh StaffAssignment rows the actor holds — deliberately not the JWT's assignmentTypes. */
  function holds(...types: AssignmentType[]) {
    prisma.staffAssignment.findMany.mockResolvedValue(types.map((assignmentType) => ({ assignmentType })));
  }

  beforeEach(() => {
    prisma = buildPrismaMock();
    access = new BlogAccessService(prisma as unknown as PrismaService, new AbilityFactory());
    service = new BlogEditorialTeamService(prisma as unknown as PrismaService, access);
    prisma.blogEditorAssignment.findFirst.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue({ status: UserStatus.active, deletedAt: null, staffProfile: { id: "sp" } });
    prisma.blogEditorAssignment.create.mockResolvedValue({ id: "new" });
  });

  describe("actor resolution", () => {
    it("treats a Vice Principal as an approver but not a team manager", async () => {
      holds(AssignmentType.VICE_PRINCIPAL);
      const actor = await access.resolveActor(user("vp"));
      expect(actor.isPrincipalTier).toBe(true);
      expect(actor.canManageEditorialTeam).toBe(false);
    });

    it.each([AssignmentType.PRINCIPAL, AssignmentType.HEADTEACHER])("lets a %s manage the team", async (type) => {
      holds(type);
      const actor = await access.resolveActor(user("p"));
      expect(actor.isPrincipalTier).toBe(true);
      expect(actor.canManageEditorialTeam).toBe(true);
    });

    it("reads assignments from the database, ignoring a stale JWT claim", async () => {
      holds(); // assignment revoked since the token was issued
      const actor = await access.resolveActor({ id: "p", roles: ["STAFF"], assignmentTypes: ["PRINCIPAL"] });
      expect(actor.isPrincipalTier).toBe(false);
      expect(actor.canManageEditorialTeam).toBe(false);
    });

    it("derives Admin and Super-Admin from CASL", async () => {
      holds();
      const admin = await access.resolveActor(user("a", ["ADMIN"]));
      expect(admin).toMatchObject({ isAdmin: true, isSuperAdmin: false, canManageEditorialTeam: false });
      const owner = await access.resolveActor(user("s", ["SUPER_ADMIN"]));
      expect(owner).toMatchObject({ isAdmin: false, isSuperAdmin: true, canManageEditorialTeam: true });
    });

    it("looks up editor membership with no academic-session filter (the team carries over)", async () => {
      holds();
      prisma.blogEditorAssignment.findFirst.mockResolvedValue({ id: "e1" });
      const actor = await access.resolveActor(user("ed"));
      expect(actor.isEditor).toBe(true);
      expect(prisma.blogEditorAssignment.findFirst).toHaveBeenCalledWith({
        where: { userId: "ed", isActive: true },
        select: { id: true },
      });
    });
  });

  describe("assign", () => {
    it("refuses a Vice Principal", async () => {
      holds(AssignmentType.VICE_PRINCIPAL);
      await expect(service.assign({ userId: "t1" }, user("vp"))).rejects.toThrow(ForbiddenException);
      expect(prisma.blogEditorAssignment.create).not.toHaveBeenCalled();
    });

    it("refuses a plain Admin", async () => {
      holds();
      await expect(service.assign({ userId: "t1" }, user("a", ["ADMIN"]))).rejects.toThrow(ForbiddenException);
    });

    it("adds an editor under the advisory lock", async () => {
      holds(AssignmentType.PRINCIPAL);
      prisma.blogEditorAssignment.findMany.mockResolvedValue([{ userId: "e1" }]);
      await service.assign({ userId: "t1" }, user("p"));
      expect(prisma.$executeRaw).toHaveBeenCalled();
      expect(prisma.blogEditorAssignment.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: { userId: "t1", assignedByUserId: "p" } }),
      );
    });

    it(`refuses a ${MAX_BLOG_EDITORS + 1}th editor`, async () => {
      holds(AssignmentType.HEADTEACHER);
      prisma.blogEditorAssignment.findMany.mockResolvedValue([{ userId: "e1" }, { userId: "e2" }, { userId: "e3" }]);
      await expect(service.assign({ userId: "t4" }, user("h"))).rejects.toThrow(ConflictException);
      expect(prisma.blogEditorAssignment.create).not.toHaveBeenCalled();
    });

    it("refuses someone already on the team", async () => {
      holds(AssignmentType.PRINCIPAL);
      prisma.blogEditorAssignment.findMany.mockResolvedValue([{ userId: "t1" }]);
      await expect(service.assign({ userId: "t1" }, user("p"))).rejects.toThrow("already on the editorial team");
    });

    it("refuses someone who isn't staff", async () => {
      holds(AssignmentType.PRINCIPAL);
      prisma.user.findUnique.mockResolvedValue({ status: UserStatus.active, deletedAt: null, staffProfile: null });
      await expect(service.assign({ userId: "student" }, user("p"))).rejects.toThrow(BadRequestException);
    });
  });

  describe("revoke", () => {
    beforeEach(() => holds(AssignmentType.PRINCIPAL));

    it("is refused while the editor leads an open commission", async () => {
      prisma.blogEditorAssignment.findUnique.mockResolvedValue({ id: "e1", userId: "ed", isActive: true });
      prisma.blogCommission.count.mockResolvedValue(2);
      await expect(service.revoke("e1", user("p"))).rejects.toThrow("leads 2 open commissions");
      expect(prisma.blogEditorAssignment.update).not.toHaveBeenCalled();
    });

    it("keeps the row as history (isActive=false), so the person can be re-appointed later", async () => {
      prisma.blogEditorAssignment.findUnique.mockResolvedValue({ id: "e1", userId: "ed", isActive: true });
      prisma.blogCommission.count.mockResolvedValue(0);
      await service.revoke("e1", user("p"));
      expect(prisma.blogEditorAssignment.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "e1" }, data: { isActive: false, revokedAt: expect.any(Date) } }),
      );
    });
  });
});
