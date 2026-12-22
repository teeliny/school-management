import { BadRequestException, Controller, ForbiddenException, Get, Injectable, Query, UseGuards } from "@nestjs/common";
import { Prisma, StudentStatus, UserStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { BlogAccessService } from "./blog-access";
import { BlogPostService } from "./blog-post";

const PEOPLE_LIMIT = 20;

export type BlogPersonKind = "STAFF" | "STUDENT";

/**
 * Picking people for the blog (BUILD_PLAN Phase 9 step 8): staff for the
 * editorial team, staff and students as commission writers. Its own search
 * rather than the staff/students lists, which most editors (ordinary
 * teachers) can't read, and which would hand them far more than a name.
 * It returns only who the matching write would accept: active staff
 * accounts, and ACTIVE students with an active account.
 */
@Injectable()
export class BlogPeopleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BlogAccessService,
  ) {}

  async search(user: RequestUser, q: string, kind: BlogPersonKind | "ANY") {
    const actor = await this.access.resolveActor(user);
    // Team managers pick staff for the team; editors (and the Super-Admin) pick writers.
    const may = kind === "STAFF" ? actor.canManageEditorialTeam || actor.isEditor || actor.isSuperAdmin : actor.isEditor || actor.isSuperAdmin;
    if (!may) throw new ForbiddenException("You can't search people for the blog");

    const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 3);
    const nameMatch: Prisma.UserWhereInput[] = words.map((w) => ({
      OR: [
        { firstName: { contains: w, mode: "insensitive" } },
        { lastName: { contains: w, mode: "insensitive" } },
      ],
    }));
    const eligible: Prisma.UserWhereInput[] = [];
    if (kind !== "STUDENT") eligible.push({ staffProfile: { isNot: null } });
    if (kind !== "STAFF") eligible.push({ studentProfile: { status: StudentStatus.ACTIVE } });

    const users = await this.prisma.user.findMany({
      where: { status: UserStatus.active, deletedAt: null, AND: nameMatch, OR: eligible },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        staffProfile: { select: { id: true } },
        studentProfile: { select: { currentClass: { select: { name: true, classLevel: { select: { name: true } } } } } },
      },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      take: PEOPLE_LIMIT,
    });
    return users.map((u) => {
      const isStaff = u.staffProfile !== null && kind !== "STUDENT";
      const cls = u.studentProfile?.currentClass;
      return {
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        kind: (isStaff ? "STAFF" : "STUDENT") as BlogPersonKind,
        detail: isStaff ? null : cls ? `${cls.classLevel.name} ${cls.name}` : null,
      };
    });
  }
}

@Controller("blog")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class BlogViewerController {
  constructor(
    private readonly posts: BlogPostService,
    private readonly people: BlogPeopleService,
  ) {}

  // No @CheckPolicies: like the rest of the blog, access is decided in the
  // services from fresh assignment rows (BlogAccessService).
  @Get("me")
  me(@CurrentUser() user: RequestUser) {
    return this.posts.viewerSummary(user);
  }

  @Get("people")
  searchPeople(@CurrentUser() user: RequestUser, @Query("q") q = "", @Query("kind") kind = "ANY") {
    if (!["STAFF", "STUDENT", "ANY"].includes(kind)) throw new BadRequestException("kind must be STAFF, STUDENT or ANY");
    if (q.length > 100) throw new BadRequestException("Search is too long");
    return this.people.search(user, q, kind as BlogPersonKind | "ANY");
  }
}
