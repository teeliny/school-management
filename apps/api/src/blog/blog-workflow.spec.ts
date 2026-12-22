import { BlogCommissionStatus, BlogPostEventAction, BlogPostStage } from "@prisma/client";
import {
  type BlogActor,
  type BlogPostContext,
  type BlogWorkflowAction,
  FROM_STAGES,
  allowedActions,
  bylineFor,
  canCancelCommissionAt,
  contentEditMode,
  eventAction,
  isWaitingOn,
  postHasContent,
  postHasImages,
  slugify,
  stageAllows,
  targetStage,
  whyNot,
} from "./blog-workflow";

const NOW = new Date("2026-12-21T10:00:00Z");
const LATER = new Date("2026-12-23T10:00:00Z");
const EARLIER = new Date("2026-12-20T10:00:00Z");

function actor(userId: string, overrides: Partial<BlogActor> = {}): BlogActor {
  return {
    userId,
    isSuperAdmin: false,
    isAdmin: false,
    isPrincipalTier: false,
    canManageEditorialTeam: false,
    isEditor: false,
    ...overrides,
  };
}

const WRITER = actor("writer");
const STUDENT_WRITER = actor("student");
const LEAD = actor("lead", { isEditor: true });
const OTHER_EDITOR = actor("editor2", { isEditor: true });
const PRINCIPAL = actor("principal", { isPrincipalTier: true, canManageEditorialTeam: true });
const VP = actor("vp", { isPrincipalTier: true });
const ADMIN = actor("admin", { isAdmin: true });
const SUPER = actor("super", { isSuperAdmin: true, canManageEditorialTeam: true });
const OUTSIDER = actor("outsider");

function ctx(overrides: Partial<BlogPostContext> = {}, commission: Partial<NonNullable<BlogPostContext["commission"]>> = {}): BlogPostContext {
  return {
    stage: BlogPostStage.DRAFT,
    commission: {
      status: BlogCommissionStatus.OPEN,
      leadEditorUserId: "lead",
      writingClosesAt: LATER,
      writerUserIds: ["writer", "student"],
      inactiveStudentWriterUserIds: [],
      ...commission,
    },
    signedOffByUserId: null,
    firstPublishedAt: null,
    ...overrides,
  };
}

const allows = (action: BlogWorkflowAction, a: BlogActor, c: BlogPostContext, now = NOW) =>
  stageAllows(action, c.stage) && whyNot(action, a, c, now) === null;

describe("blog workflow (PRD §6.10)", () => {
  describe("writing window and submission (FR10.2, FR10.3)", () => {
    it("lets a writer edit and submit while the window is open", () => {
      expect(contentEditMode(WRITER, ctx(), NOW)).toEqual({ mode: "edit" });
      expect(allows("submit", WRITER, ctx())).toBe(true);
    });

    it("locks a writer out once the deadline passes", () => {
      const closed = ctx({}, { writingClosesAt: EARLIER });
      expect(contentEditMode(WRITER, closed, NOW)).toEqual({ denied: "Your writing window for this post has closed" });
      expect(whyNot("submit", WRITER, closed, NOW)).toBe("Your writing window for this post has closed");
    });

    it("locks a writer out once they've submitted", () => {
      const inReview = ctx({ stage: BlogPostStage.IN_EDITORIAL_REVIEW });
      expect(contentEditMode(WRITER, inReview, NOW)).toEqual({ denied: "This post is with the editors now" });
    });

    it("revokes a student writer who is no longer ACTIVE", () => {
      const c = ctx({}, { inactiveStudentWriterUserIds: ["student"] });
      expect("denied" in contentEditMode(STUDENT_WRITER, c, NOW)).toBe(true);
      expect(allows("submit", STUDENT_WRITER, c)).toBe(false);
      // The other writer is unaffected.
      expect(allows("submit", WRITER, c)).toBe(true);
    });

    it("lets an editor move a draft into review after the window closed", () => {
      const closed = ctx({}, { writingClosesAt: EARLIER });
      expect(allows("submit", OTHER_EDITOR, closed)).toBe(true);
      expect(contentEditMode(OTHER_EDITOR, closed, NOW)).toEqual({ mode: "edit" });
    });

    it("refuses everything on a cancelled/closed commission", () => {
      const cancelled = ctx({}, { status: BlogCommissionStatus.CANCELLED });
      expect(allows("submit", WRITER, cancelled)).toBe(false);
      expect("denied" in contentEditMode(LEAD, cancelled, NOW)).toBe(true);
    });

    it("refuses outsiders", () => {
      expect(allows("submit", OUTSIDER, ctx())).toBe(false);
      expect("denied" in contentEditMode(OUTSIDER, ctx(), NOW)).toBe(true);
    });
  });

  describe("editor sign-off (FR10.4)", () => {
    const review = ctx({ stage: BlogPostStage.IN_EDITORIAL_REVIEW });

    it("is the lead editor's alone", () => {
      expect(allows("signOff", LEAD, review)).toBe(true);
      expect(allows("signOff", OTHER_EDITOR, review)).toBe(false);
      expect(allows("signOff", PRINCIPAL, review)).toBe(false);
    });

    it("refuses a lead editor who has been removed from the team", () => {
      expect(whyNot("signOff", { ...LEAD, isEditor: false }, review, NOW)).toBe("You are no longer on the editorial team");
    });

    it("refuses a lead editor who is also a writer (self-approval)", () => {
      const c = ctx({ stage: BlogPostStage.IN_EDITORIAL_REVIEW }, { writerUserIds: ["writer", "lead"] });
      expect(allows("signOff", LEAD, c)).toBe(false);
    });
  });

  describe("content lock after sign-off", () => {
    it.each([BlogPostStage.AWAITING_PRINCIPAL, BlogPostStage.AWAITING_ADMIN, BlogPostStage.SCHEDULED, BlogPostStage.REJECTED, BlogPostStage.ARCHIVED])(
      "nobody edits content while %s — not writers, editors, principals, admins or the Super-Admin",
      (stage) => {
        for (const a of [WRITER, LEAD, OTHER_EDITOR, PRINCIPAL, VP, ADMIN, SUPER]) {
          expect("denied" in contentEditMode(a, ctx({ stage }), NOW)).toBe(true);
        }
      },
    );

    it("only an Admin edits a published post, as an editPublished revision", () => {
      const live = ctx({ stage: BlogPostStage.PUBLISHED, firstPublishedAt: EARLIER });
      expect(contentEditMode(ADMIN, live, NOW)).toEqual({ mode: "editPublished" });
      expect(contentEditMode(SUPER, live, NOW)).toEqual({ mode: "editPublished" });
      expect("denied" in contentEditMode(LEAD, live, NOW)).toBe(true);
      expect("denied" in contentEditMode(WRITER, live, NOW)).toBe(true);
    });
  });

  describe("Principal/Headteacher/Vice Principal stage (FR10.5)", () => {
    const awaiting = ctx({ stage: BlogPostStage.AWAITING_PRINCIPAL, signedOffByUserId: "lead" });

    it("accepts a Principal/Headteacher and a Vice Principal", () => {
      expect(allows("approvePrincipal", PRINCIPAL, awaiting)).toBe(true);
      expect(allows("approvePrincipal", VP, awaiting)).toBe(true);
    });

    it("refuses Admins and editors at this stage", () => {
      expect(allows("approvePrincipal", ADMIN, awaiting)).toBe(false);
      expect(allows("approvePrincipal", OTHER_EDITOR, awaiting)).toBe(false);
    });

    it("refuses a Principal who wrote the post", () => {
      const c = ctx({ stage: BlogPostStage.AWAITING_PRINCIPAL, signedOffByUserId: "lead" }, { writerUserIds: ["principal"] });
      expect(whyNot("approvePrincipal", PRINCIPAL, c, NOW)).toBe("You can't approve a post you wrote");
    });

    it("refuses a Principal who is also the signing editor", () => {
      const principalEditor = { ...PRINCIPAL, isEditor: true };
      const c = ctx({ stage: BlogPostStage.AWAITING_PRINCIPAL, signedOffByUserId: "principal" });
      expect(allows("approvePrincipal", principalEditor, c)).toBe(false);
      expect(allows("approvePrincipal", VP, c)).toBe(true);
    });
  });

  describe("Admin final approval (FR10.6)", () => {
    const awaiting = ctx({ stage: BlogPostStage.AWAITING_ADMIN, signedOffByUserId: "lead" });

    it("is Admin or Super-Admin", () => {
      expect(allows("publish", ADMIN, awaiting)).toBe(true);
      expect(allows("publish", SUPER, awaiting)).toBe(true);
      expect(allows("publish", PRINCIPAL, awaiting)).toBe(false);
    });

    it("refuses an Admin who wrote the post", () => {
      const c = ctx({ stage: BlogPostStage.AWAITING_ADMIN }, { writerUserIds: ["admin"] });
      expect(allows("publish", ADMIN, c)).toBe(false);
    });

    it("schedules when publishAt is in the future, publishes otherwise", () => {
      expect(targetStage("publish", { publishAt: LATER, now: NOW })).toBe(BlogPostStage.SCHEDULED);
      expect(targetStage("publish", { publishAt: EARLIER, now: NOW })).toBe(BlogPostStage.PUBLISHED);
      expect(targetStage("publish", { now: NOW })).toBe(BlogPostStage.PUBLISHED);
      expect(eventAction("publish", BlogPostStage.SCHEDULED)).toBe(BlogPostEventAction.SCHEDULED);
      expect(eventAction("publish", BlogPostStage.PUBLISHED)).toBe(BlogPostEventAction.PUBLISHED);
    });
  });

  describe("nobody approves their own post, at any stage", () => {
    it.each([
      [BlogPostStage.IN_EDITORIAL_REVIEW, { ...OTHER_EDITOR }],
      [BlogPostStage.AWAITING_PRINCIPAL, { ...PRINCIPAL }],
      [BlogPostStage.AWAITING_ADMIN, { ...ADMIN }],
    ])("at %s", (stage, reviewer) => {
      const c = ctx({ stage, signedOffByUserId: "lead" }, { writerUserIds: [reviewer.userId] });
      for (const action of ["approvePrincipal", "publish", "requestChanges", "reject"] as const) {
        expect(allows(action, reviewer, c)).toBe(false);
      }
    });
  });

  describe("changes requested (FR10.7)", () => {
    it("is open to whoever reviews at the current stage, and needs that stage", () => {
      expect(allows("requestChanges", OTHER_EDITOR, ctx({ stage: BlogPostStage.IN_EDITORIAL_REVIEW }))).toBe(true);
      expect(allows("requestChanges", VP, ctx({ stage: BlogPostStage.AWAITING_PRINCIPAL }))).toBe(true);
      expect(allows("requestChanges", ADMIN, ctx({ stage: BlogPostStage.AWAITING_ADMIN }))).toBe(true);
      expect(allows("requestChanges", ADMIN, ctx({ stage: BlogPostStage.SCHEDULED }))).toBe(true);
      expect(allows("requestChanges", ADMIN, ctx({ stage: BlogPostStage.IN_EDITORIAL_REVIEW }))).toBe(false);
      expect(stageAllows("requestChanges", BlogPostStage.DRAFT)).toBe(false);
      expect(stageAllows("requestChanges", BlogPostStage.PUBLISHED)).toBe(false);
    });

    it("restarts at IN_EDITORIAL_REVIEW: resubmission is the only way out, and sign-off can't be skipped", () => {
      const sentBack = ctx({ stage: BlogPostStage.CHANGES_REQUESTED });
      expect(targetStage("requestChanges", { now: NOW })).toBe(BlogPostStage.CHANGES_REQUESTED);
      expect(allows("submit", WRITER, sentBack)).toBe(true);
      expect(targetStage("submit", { now: NOW })).toBe(BlogPostStage.IN_EDITORIAL_REVIEW);
      for (const action of ["signOff", "approvePrincipal", "publish"] as const) {
        expect(stageAllows(action, BlogPostStage.CHANGES_REQUESTED)).toBe(false);
      }
    });

    it("returns to the writers while their window is open, otherwise to the editors", () => {
      expect(contentEditMode(WRITER, ctx({ stage: BlogPostStage.CHANGES_REQUESTED }), NOW)).toEqual({ mode: "edit" });
      const closed = ctx({ stage: BlogPostStage.CHANGES_REQUESTED }, { writingClosesAt: EARLIER });
      expect("denied" in contentEditMode(WRITER, closed, NOW)).toBe(true);
      expect(contentEditMode(LEAD, closed, NOW)).toEqual({ mode: "edit" });
    });
  });

  describe("Super-Admin bypass (FR10.8)", () => {
    it.each([
      BlogPostStage.DRAFT,
      BlogPostStage.IN_EDITORIAL_REVIEW,
      BlogPostStage.CHANGES_REQUESTED,
      BlogPostStage.AWAITING_PRINCIPAL,
      BlogPostStage.AWAITING_ADMIN,
      BlogPostStage.SCHEDULED,
      BlogPostStage.REJECTED,
    ])("works from %s and is recorded as BYPASS_PUBLISHED", (stage) => {
      expect(allows("publishDirectly", SUPER, ctx({ stage }))).toBe(true);
      expect(eventAction("publishDirectly", BlogPostStage.PUBLISHED)).toBe(BlogPostEventAction.BYPASS_PUBLISHED);
    });

    it("works for a post written directly with no commission", () => {
      expect(allows("publishDirectly", SUPER, ctx({ commission: null }))).toBe(true);
      expect(contentEditMode(SUPER, ctx({ commission: null }), NOW)).toEqual({ mode: "edit" });
      expect("denied" in contentEditMode(ADMIN, ctx({ commission: null }), NOW)).toBe(true);
    });

    it("is the Super-Admin's alone", () => {
      for (const a of [ADMIN, PRINCIPAL, LEAD]) expect(allows("publishDirectly", a, ctx())).toBe(false);
    });

    it("doesn't apply to a post that is already live or archived", () => {
      expect(stageAllows("publishDirectly", BlogPostStage.PUBLISHED)).toBe(false);
      expect(stageAllows("publishDirectly", BlogPostStage.ARCHIVED)).toBe(false);
    });
  });

  describe("archive", () => {
    it("is Admin-only and only from PUBLISHED", () => {
      const live = ctx({ stage: BlogPostStage.PUBLISHED });
      expect(allows("archive", ADMIN, live)).toBe(true);
      expect(allows("archive", PRINCIPAL, live)).toBe(false);
      expect(stageAllows("archive", BlogPostStage.SCHEDULED)).toBe(false);
    });
  });

  it("allowedActions offers each reviewer exactly their next step", () => {
    expect(allowedActions(LEAD, ctx({ stage: BlogPostStage.IN_EDITORIAL_REVIEW }), NOW)).toEqual([
      "signOff",
      "requestChanges",
      "reject",
    ]);
    expect(allowedActions(VP, ctx({ stage: BlogPostStage.AWAITING_PRINCIPAL, signedOffByUserId: "lead" }), NOW)).toEqual([
      "approvePrincipal",
      "requestChanges",
      "reject",
    ]);
    expect(allowedActions(SUPER, ctx({ stage: BlogPostStage.AWAITING_ADMIN }), NOW)).toEqual([
      "publish",
      "publishDirectly",
      "requestChanges",
      "reject",
    ]);
    expect(allowedActions(OUTSIDER, ctx({ stage: BlogPostStage.AWAITING_ADMIN }), NOW)).toEqual([]);
  });

  it("every action's whyNot agrees with FROM_STAGES about the stage", () => {
    // A stage outside FROM_STAGES must never be allowed for anyone.
    for (const action of Object.keys(FROM_STAGES) as BlogWorkflowAction[]) {
      for (const stage of Object.values(BlogPostStage)) {
        if (stageAllows(action, stage)) continue;
        for (const a of [WRITER, LEAD, PRINCIPAL, VP, ADMIN, SUPER]) {
          expect(whyNot(action, a, ctx({ stage, signedOffByUserId: "lead" }), NOW)).not.toBeNull();
        }
      }
    }
  });

  it("commissions can be cancelled only before sign-off", () => {
    expect(canCancelCommissionAt(BlogPostStage.DRAFT)).toBe(true);
    expect(canCancelCommissionAt(BlogPostStage.IN_EDITORIAL_REVIEW)).toBe(true);
    expect(canCancelCommissionAt(BlogPostStage.AWAITING_PRINCIPAL)).toBe(false);
  });

  describe('"waiting for you" (FR10.15)', () => {
    const waiting = (c: BlogPostContext, now = NOW) =>
      [WRITER, STUDENT_WRITER, LEAD, OTHER_EDITOR, PRINCIPAL, VP, ADMIN, SUPER, OUTSIDER]
        .filter((a) => isWaitingOn(a, c, now))
        .map((a) => a.userId);

    it("a draft waits on its writers while the window is open, and on no one after", () => {
      expect(waiting(ctx())).toEqual(["writer", "student"]);
      expect(waiting(ctx({ stage: BlogPostStage.CHANGES_REQUESTED }))).toEqual(["writer", "student"]);
      expect(waiting(ctx(), new Date("2026-12-24T10:00:00Z"))).toEqual([]);
      expect(waiting(ctx({}, { inactiveStudentWriterUserIds: ["student"] }))).toEqual(["writer"]);
      expect(waiting(ctx({}, { status: BlogCommissionStatus.CANCELLED }))).toEqual([]);
    });

    it("editorial review waits on the lead editor only", () => {
      expect(waiting(ctx({ stage: BlogPostStage.IN_EDITORIAL_REVIEW }))).toEqual(["lead"]);
    });

    it("the Principal stage waits on the Principal tier, except the editor who signed it off", () => {
      expect(waiting(ctx({ stage: BlogPostStage.AWAITING_PRINCIPAL }))).toEqual(["principal", "vp"]);
      expect(waiting(ctx({ stage: BlogPostStage.AWAITING_PRINCIPAL, signedOffByUserId: "vp" }))).toEqual(["principal"]);
    });

    it("the Admin stage waits on the Admins and the Super-Admin", () => {
      expect(waiting(ctx({ stage: BlogPostStage.AWAITING_ADMIN }))).toEqual(["admin", "super"]);
    });

    it("scheduled, published, rejected and archived posts wait on no one", () => {
      for (const stage of [BlogPostStage.SCHEDULED, BlogPostStage.PUBLISHED, BlogPostStage.REJECTED, BlogPostStage.ARCHIVED]) {
        expect(waiting(ctx({ stage }))).toEqual([]);
      }
    });

    it("a direct Super-Admin draft waits on no one", () => {
      expect(waiting({ ...ctx(), commission: null })).toEqual([]);
    });
  });

  describe("helpers", () => {
    it("slugify folds accents, drops punctuation and is never empty", () => {
      expect(slugify("Inter-House Sports Day 2026!")).toBe("inter-house-sports-day-2026");
      expect(slugify("Café & Crèche: Open Day")).toBe("cafe-creche-open-day");
      expect(slugify("!!!")).toBe("post");
      expect(slugify("a".repeat(120)).length).toBeLessThanOrEqual(80);
    });

    it("detects images in the body or a cover", () => {
      const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] };
      expect(postHasImages(doc, null)).toBe(false);
      expect(postHasImages(doc, "blog/cover.jpg")).toBe(true);
      expect(postHasImages({ type: "doc", content: [{ type: "image", attrs: { mediaId: "m1" } }] }, null)).toBe(true);
    });

    it("detects an empty document", () => {
      expect(postHasContent(null)).toBe(false);
      expect(postHasContent({ type: "doc", content: [{ type: "paragraph" }] })).toBe(false);
      expect(postHasContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "  " }] }] })).toBe(false);
      expect(postHasContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] })).toBe(true);
    });

    it("bylines show students by first name and class level only (FR10.11)", () => {
      expect(bylineFor({ firstName: "Amara", lastName: "Okafor", student: { classLevelName: "JSS 2" } })).toEqual({
        name: "Amara, JSS 2",
        kind: "STUDENT",
      });
      expect(bylineFor({ firstName: "Amara", lastName: "Okafor", student: { classLevelName: null } }).name).toBe("Amara");
      expect(bylineFor({ firstName: "Tunde", lastName: "Bello", student: null })).toEqual({ name: "Tunde Bello", kind: "STAFF" });
    });
  });
});
