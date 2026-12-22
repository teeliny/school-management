import { BlogCommissionStatus, BlogPostEventAction, BlogPostStage } from "@prisma/client";

/**
 * PRD §3.12 / §6.10: the blog's editorial workflow as pure functions, with no
 * Prisma access, so every rule can be unit-tested directly. Services load a
 * `BlogActor` and a `BlogPostContext` from the database and ask this module
 * what's allowed; this is the one place stage rules live.
 *
 *   DRAFT → IN_EDITORIAL_REVIEW → AWAITING_PRINCIPAL → AWAITING_ADMIN → SCHEDULED → PUBLISHED → ARCHIVED
 *        ↑______ CHANGES_REQUESTED (any review stage, note required) ______|
 *   REJECTED (any review stage, note required; final)
 *   Super-Admin: any stage → SCHEDULED/PUBLISHED (BYPASS_PUBLISHED)
 */

/** Who is acting, resolved fresh from the database for every write. */
export interface BlogActor {
  userId: string;
  isSuperAdmin: boolean;
  /** ADMIN role. The Super-Admin is not counted here; check isSuperAdmin too. */
  isAdmin: boolean;
  /** Active PRINCIPAL, HEADTEACHER or VICE_PRINCIPAL assignment (§5 footnote 9). */
  isPrincipalTier: boolean;
  /** Active PRINCIPAL or HEADTEACHER assignment (VP excluded), or Super-Admin. */
  canManageEditorialTeam: boolean;
  /** Holds an active BlogEditorAssignment. */
  isEditor: boolean;
}

export interface BlogPostContext {
  stage: BlogPostStage;
  /** Null for a post the Super-Admin wrote directly (FR10.8). */
  commission: {
    status: BlogCommissionStatus;
    leadEditorUserId: string;
    writingClosesAt: Date;
    writerUserIds: string[];
    /** Writer user ids that are students who are no longer ACTIVE. */
    inactiveStudentWriterUserIds: string[];
  } | null;
  /** Actor of the SIGNED_OFF event for the current pass through the stages. */
  signedOffByUserId: string | null;
  /** Set once the post has ever been published (slug and byline freeze then). */
  firstPublishedAt: Date | null;
}

export type BlogWorkflowAction =
  | "submit"
  | "signOff"
  | "approvePrincipal"
  | "publish"
  | "publishDirectly"
  | "requestChanges"
  | "reject"
  | "archive";

const REVIEW_STAGES: readonly BlogPostStage[] = [
  BlogPostStage.IN_EDITORIAL_REVIEW,
  BlogPostStage.AWAITING_PRINCIPAL,
  BlogPostStage.AWAITING_ADMIN,
  BlogPostStage.SCHEDULED,
];

/** Content stays editable by editors up to sign-off, then locks (FR10.4). */
const PRE_SIGN_OFF_STAGES: readonly BlogPostStage[] = [
  BlogPostStage.DRAFT,
  BlogPostStage.CHANGES_REQUESTED,
  BlogPostStage.IN_EDITORIAL_REVIEW,
];

const WRITER_EDITABLE_STAGES: readonly BlogPostStage[] = [BlogPostStage.DRAFT, BlogPostStage.CHANGES_REQUESTED];

export function isWriter(actor: BlogActor, ctx: BlogPostContext): boolean {
  return ctx.commission?.writerUserIds.includes(actor.userId) ?? false;
}

/** A writer who may write right now: listed, window open, commission open, not an ex-student. */
function isWriterWithOpenWindow(actor: BlogActor, ctx: BlogPostContext, now: Date): boolean {
  const c = ctx.commission;
  if (!c || c.status !== BlogCommissionStatus.OPEN) return false;
  if (!c.writerUserIds.includes(actor.userId)) return false;
  if (c.inactiveStudentWriterUserIds.includes(actor.userId)) return false;
  return now < c.writingClosesAt;
}

export function isAdminTier(actor: BlogActor): boolean {
  return actor.isAdmin || actor.isSuperAdmin;
}

/** Anyone who may see the post in-app before it is public (FR10.15). */
export function isParticipant(actor: BlogActor, ctx: BlogPostContext): boolean {
  return actor.isSuperAdmin || actor.isAdmin || actor.isPrincipalTier || actor.isEditor || isWriter(actor, ctx);
}

/**
 * Who may act at a given review stage, for approve / request changes /
 * reject alike. Nobody may act on a post they're a writer of (self-approval),
 * and the editor who signed it off can't also approve it as Principal.
 */
function canReviewAtStage(actor: BlogActor, ctx: BlogPostContext): boolean {
  if (!ctx.commission) return false;
  if (isWriter(actor, ctx)) return false;
  switch (ctx.stage) {
    case BlogPostStage.IN_EDITORIAL_REVIEW:
      return actor.isEditor;
    case BlogPostStage.AWAITING_PRINCIPAL:
      return actor.isPrincipalTier && ctx.signedOffByUserId !== actor.userId;
    case BlogPostStage.AWAITING_ADMIN:
    case BlogPostStage.SCHEDULED:
      return isAdminTier(actor);
    default:
      return false;
  }
}

/**
 * The stages each action may start from. A request outside these is a
 * conflict with the post's state (409); one inside them but by the wrong
 * person is a permission failure (403, via `whyNot`).
 */
export const FROM_STAGES: Record<BlogWorkflowAction, readonly BlogPostStage[]> = {
  submit: WRITER_EDITABLE_STAGES,
  signOff: [BlogPostStage.IN_EDITORIAL_REVIEW],
  approvePrincipal: [BlogPostStage.AWAITING_PRINCIPAL],
  publish: [BlogPostStage.AWAITING_ADMIN],
  publishDirectly: [
    BlogPostStage.DRAFT,
    BlogPostStage.IN_EDITORIAL_REVIEW,
    BlogPostStage.CHANGES_REQUESTED,
    BlogPostStage.AWAITING_PRINCIPAL,
    BlogPostStage.AWAITING_ADMIN,
    BlogPostStage.SCHEDULED,
    BlogPostStage.REJECTED,
  ],
  requestChanges: REVIEW_STAGES,
  reject: REVIEW_STAGES,
  archive: [BlogPostStage.PUBLISHED],
};

export function stageAllows(action: BlogWorkflowAction, stage: BlogPostStage): boolean {
  return FROM_STAGES[action].includes(stage);
}

/** Returns null if allowed, otherwise the reason (used as the 409/403 message). */
export function whyNot(action: BlogWorkflowAction, actor: BlogActor, ctx: BlogPostContext, now: Date): string | null {
  const { stage } = ctx;
  switch (action) {
    case "submit": {
      if (!ctx.commission) return "Only commissioned posts go through review";
      if (ctx.commission.status !== BlogCommissionStatus.OPEN) return "This commission is no longer open";
      if (!WRITER_EDITABLE_STAGES.includes(stage)) return `A post can't be submitted while ${stage}`;
      // Editors may move a draft into review as it stands, e.g. after the
      // writing window closed (FR10.2); writers only inside their window.
      if (actor.isEditor && !isWriter(actor, ctx)) return null;
      if (isWriterWithOpenWindow(actor, ctx, now)) return null;
      if (isWriter(actor, ctx)) return "Your writing window for this post has closed";
      return "Only this post's writers or an editor can submit it";
    }
    case "signOff": {
      if (stage !== BlogPostStage.IN_EDITORIAL_REVIEW) return "Only a post in editorial review can be signed off";
      if (!ctx.commission || ctx.commission.leadEditorUserId !== actor.userId) {
        return "Only the commission's lead editor can sign off";
      }
      if (!actor.isEditor) return "You are no longer on the editorial team";
      if (isWriter(actor, ctx)) return "You can't sign off a post you wrote";
      return null;
    }
    case "approvePrincipal": {
      if (stage !== BlogPostStage.AWAITING_PRINCIPAL) return "This post isn't waiting for Principal/Headteacher approval";
      if (canReviewAtStage(actor, ctx)) return null;
      if (isWriter(actor, ctx)) return "You can't approve a post you wrote";
      if (actor.isPrincipalTier && ctx.signedOffByUserId === actor.userId) {
        return "You signed this post off as editor, so another Principal, Headteacher or Vice Principal must approve it";
      }
      return "Only a Principal, Headteacher or Vice Principal can approve at this stage";
    }
    case "publish": {
      if (stage !== BlogPostStage.AWAITING_ADMIN) return "This post isn't waiting for final approval";
      if (canReviewAtStage(actor, ctx)) return null;
      if (isWriter(actor, ctx)) return "You can't publish a post you wrote";
      return "Only an Admin can give final approval";
    }
    case "publishDirectly": {
      if (!actor.isSuperAdmin) return "Only the Super-Admin can publish without the approval stages";
      if (stage === BlogPostStage.PUBLISHED || stage === BlogPostStage.ARCHIVED) return `This post is already ${stage}`;
      return null;
    }
    case "requestChanges":
    case "reject": {
      if (!REVIEW_STAGES.includes(stage)) return `There's nothing to review while the post is ${stage}`;
      if (canReviewAtStage(actor, ctx)) return null;
      if (isWriter(actor, ctx)) return "You can't review a post you wrote";
      return "You can't review this post at its current stage";
    }
    case "archive": {
      if (stage !== BlogPostStage.PUBLISHED) return "Only a published post can be archived";
      if (!isAdminTier(actor)) return "Only an Admin can archive a post";
      return null;
    }
  }
}

export function allowedActions(actor: BlogActor, ctx: BlogPostContext, now: Date): BlogWorkflowAction[] {
  const all: BlogWorkflowAction[] = [
    "submit",
    "signOff",
    "approvePrincipal",
    "publish",
    "publishDirectly",
    "requestChanges",
    "reject",
    "archive",
  ];
  return all.filter((a) => whyNot(a, actor, ctx, now) === null);
}

/**
 * Whether the post is waiting on this viewer (the "waiting for you" queue,
 * FR10.15): the same people the stage reminder goes to (FR10.16). A writer
 * while their window is open; the lead editor at editorial review; the
 * Principal tier, then the Admins, at their stages. Editors who aren't the
 * lead may still act, and the Super-Admin may bypass anything, but neither
 * counts as "waiting on you".
 */
export function isWaitingOn(actor: BlogActor, ctx: BlogPostContext, now: Date): boolean {
  if (WRITER_EDITABLE_STAGES.includes(ctx.stage)) {
    return ctx.commission?.status === BlogCommissionStatus.OPEN && isWriterWithOpenWindow(actor, ctx, now);
  }
  if (ctx.stage === BlogPostStage.IN_EDITORIAL_REVIEW) return whyNot("signOff", actor, ctx, now) === null;
  if (ctx.stage === BlogPostStage.AWAITING_PRINCIPAL) return whyNot("approvePrincipal", actor, ctx, now) === null;
  if (ctx.stage === BlogPostStage.AWAITING_ADMIN) return whyNot("publish", actor, ctx, now) === null;
  return false;
}

/**
 * Who may change title/excerpt/body/cover right now (FR10.2–FR10.4, FR10.10).
 * Returns "edit" for a normal edit, "editPublished" for an Admin edit to a live
 * post (recorded as a new revision + EDITED_AFTER_PUBLISH), or a reason string.
 */
export function contentEditMode(
  actor: BlogActor,
  ctx: BlogPostContext,
  now: Date,
): { mode: "edit" | "editPublished" } | { denied: string } {
  const { stage } = ctx;
  if (stage === BlogPostStage.PUBLISHED) {
    return isAdminTier(actor) ? { mode: "editPublished" } : { denied: "Only an Admin can edit a published post" };
  }
  if (!PRE_SIGN_OFF_STAGES.includes(stage)) {
    return {
      denied:
        "This post's content is locked after editor sign-off. Request changes to send it back for editing",
    };
  }
  if (!ctx.commission) {
    return actor.isSuperAdmin ? { mode: "edit" } : { denied: "Only the Super-Admin can edit this post" };
  }
  if (ctx.commission.status !== BlogCommissionStatus.OPEN) return { denied: "This commission is no longer open" };
  if (actor.isEditor && !isWriter(actor, ctx)) return { mode: "edit" };
  if (WRITER_EDITABLE_STAGES.includes(stage) && isWriterWithOpenWindow(actor, ctx, now)) return { mode: "edit" };
  if (isWriter(actor, ctx)) {
    return WRITER_EDITABLE_STAGES.includes(stage)
      ? { denied: "Your writing window for this post has closed" }
      : { denied: "This post is with the editors now" };
  }
  return { denied: "You can't edit this post" };
}

/** Where each action moves the post. Publishing goes to SCHEDULED when publishAt is in the future. */
export function targetStage(
  action: BlogWorkflowAction,
  opts: { publishAt?: Date | null; now: Date },
): BlogPostStage {
  switch (action) {
    case "submit":
      return BlogPostStage.IN_EDITORIAL_REVIEW;
    case "signOff":
      return BlogPostStage.AWAITING_PRINCIPAL;
    case "approvePrincipal":
      return BlogPostStage.AWAITING_ADMIN;
    case "publish":
    case "publishDirectly":
      return opts.publishAt && opts.publishAt > opts.now ? BlogPostStage.SCHEDULED : BlogPostStage.PUBLISHED;
    case "requestChanges":
      return BlogPostStage.CHANGES_REQUESTED;
    case "reject":
      return BlogPostStage.REJECTED;
    case "archive":
      return BlogPostStage.ARCHIVED;
  }
}

export function eventAction(action: BlogWorkflowAction, to: BlogPostStage): BlogPostEventAction {
  switch (action) {
    case "submit":
      return BlogPostEventAction.SUBMITTED;
    case "signOff":
      return BlogPostEventAction.SIGNED_OFF;
    case "approvePrincipal":
      return BlogPostEventAction.PRINCIPAL_APPROVED;
    case "publish":
      return to === BlogPostStage.SCHEDULED ? BlogPostEventAction.SCHEDULED : BlogPostEventAction.PUBLISHED;
    case "publishDirectly":
      return BlogPostEventAction.BYPASS_PUBLISHED;
    case "requestChanges":
      return BlogPostEventAction.CHANGES_REQUESTED;
    case "reject":
      return BlogPostEventAction.REJECTED;
    case "archive":
      return BlogPostEventAction.ARCHIVED;
  }
}

/** Stages from which cancelling the commission is allowed (before sign-off). */
export function canCancelCommissionAt(stage: BlogPostStage): boolean {
  return PRE_SIGN_OFF_STAGES.includes(stage);
}

/**
 * URL slug from a title: lower-case ASCII words joined by hyphens. Accented
 * letters are folded (é → e); anything else is dropped. Never empty.
 */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return slug || "post";
}

/** True if a rich-text document (or the cover) includes any image (FR10.12). */
export function postHasImages(body: unknown, coverImageKey: string | null): boolean {
  if (coverImageKey) return true;
  const walk = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    const n = node as { type?: unknown; content?: unknown };
    if (n.type === "image") return true;
    return Array.isArray(n.content) && n.content.some(walk);
  };
  return walk(body);
}

/** True if a rich-text document has any text or image at all. */
export function postHasContent(body: unknown): boolean {
  const walk = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    const n = node as { type?: unknown; text?: unknown; content?: unknown };
    if (n.type === "image") return true;
    if (typeof n.text === "string" && n.text.trim() !== "") return true;
    return Array.isArray(n.content) && n.content.some(walk);
  };
  return walk(body);
}

// A type alias, not an interface, so it's assignable to Prisma's JSON input.
export type BylineAuthor = {
  name: string;
  kind: "STAFF" | "STUDENT";
};

/**
 * FR10.11: staff by full name; students by first name + class level only
 * ("Amara, JSS 2"), never surname or admission number.
 */
export function bylineFor(person: {
  firstName: string;
  lastName: string;
  student: { classLevelName: string | null } | null;
}): BylineAuthor {
  if (person.student) {
    const name = person.student.classLevelName
      ? `${person.firstName}, ${person.student.classLevelName}`
      : person.firstName;
    return { name, kind: "STUDENT" };
  }
  return { name: `${person.firstName} ${person.lastName}`, kind: "STAFF" };
}
