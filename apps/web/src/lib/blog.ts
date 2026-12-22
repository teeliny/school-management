"use client";

import { useEffect, useState } from "react";
import type { BlogBody } from "@school/types";
import type { BadgeVariant } from "../components/atoms/badge";
import { apiFetch } from "./api";

// Client shapes for the blog API (apps/api/src/blog). PRD §6.10.

export type BlogStage =
  | "DRAFT"
  | "IN_EDITORIAL_REVIEW"
  | "CHANGES_REQUESTED"
  | "AWAITING_PRINCIPAL"
  | "AWAITING_ADMIN"
  | "SCHEDULED"
  | "PUBLISHED"
  | "REJECTED"
  | "ARCHIVED";

export type BlogAction =
  | "submit"
  | "signOff"
  | "approvePrincipal"
  | "publish"
  | "publishDirectly"
  | "requestChanges"
  | "reject"
  | "archive";

export interface BlogPersonRef {
  id: string;
  firstName: string;
  lastName: string;
}

export interface BlogViewer {
  isSuperAdmin: boolean;
  isAdmin: boolean;
  isPrincipalTier: boolean;
  canManageEditorialTeam: boolean;
  isEditor: boolean;
  isWriter: boolean;
  isParticipant: boolean;
  waitingCount: number;
}

export interface BlogPostListItem {
  id: string;
  title: string;
  slug: string | null;
  stage: BlogStage;
  stageChangedAt: string;
  publishAt: string | null;
  publishedAt: string | null;
  updatedAt: string;
  commission: {
    id: string;
    topic: string;
    writingClosesAt: string;
    leadEditorUser: BlogPersonRef;
    writers: { user: BlogPersonRef }[];
  } | null;
  viewer: { waitingOnYou: boolean };
}

export interface BlogMediaItem {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
}

export interface BlogPostEvent {
  id: string;
  action: string;
  fromStage: BlogStage | null;
  toStage: BlogStage | null;
  note: string | null;
  createdAt: string;
  actor: BlogPersonRef | null;
  revisionNumber: number | null;
}

export interface BlogPostDetail {
  id: string;
  title: string;
  excerpt: string | null;
  body: BlogBody;
  slug: string | null;
  cover: { mediaId: string; url: string } | null;
  media: BlogMediaItem[];
  stage: BlogStage;
  stageChangedAt: string;
  publishAt: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  bylineSnapshot: { authors: { name: string; kind: "STAFF" | "STUDENT" }[] } | null;
  photoConsentConfirmedAt: string | null;
  hasImages: boolean;
  commission: {
    id: string;
    topic: string;
    brief: string | null;
    status: "OPEN" | "CLOSED" | "CANCELLED";
    writingClosesAt: string;
    leadEditor: BlogPersonRef | null;
    writers: BlogPersonRef[];
  } | null;
  events: BlogPostEvent[];
  viewer: {
    allowedActions: BlogAction[];
    canEditContent: boolean;
    editBlockedReason: string | null;
    canEditSlug: boolean;
  };
}

export interface BlogCommission {
  id: string;
  topic: string;
  brief: string | null;
  status: "OPEN" | "CLOSED" | "CANCELLED";
  writingClosesAt: string;
  createdAt: string;
  leadEditorUser: BlogPersonRef;
  createdByUser: BlogPersonRef;
  academicSession: { id: string; name: string };
  writers: { id: string; userId: string; user: BlogPersonRef & { studentProfile: { status: string } | null } }[];
  post: { id: string; title: string; stage: BlogStage; stageChangedAt: string } | null;
}

export interface BlogEditorAssignment {
  id: string;
  userId: string;
  assignedAt: string;
  user: BlogPersonRef & { email: string };
  assignedByUser: BlogPersonRef | null;
}

export interface BlogReviewComment {
  id: string;
  body: string;
  createdAt: string;
  resolvedAt: string | null;
  authorUserId: string;
  authorUser: BlogPersonRef;
}

export interface BlogPerson {
  id: string;
  firstName: string;
  lastName: string;
  kind: "STAFF" | "STUDENT";
  detail: string | null;
}

export const BLOG_STAGE_LABEL: Record<BlogStage, string> = {
  DRAFT: "Writing",
  CHANGES_REQUESTED: "Changes requested",
  IN_EDITORIAL_REVIEW: "Editorial review",
  AWAITING_PRINCIPAL: "Principal approval",
  AWAITING_ADMIN: "Admin approval",
  SCHEDULED: "Scheduled",
  PUBLISHED: "Published",
  REJECTED: "Rejected",
  ARCHIVED: "Archived",
};

export const BLOG_STAGE_VARIANT: Record<BlogStage, BadgeVariant> = {
  DRAFT: "muted",
  CHANGES_REQUESTED: "warning",
  IN_EDITORIAL_REVIEW: "info",
  AWAITING_PRINCIPAL: "info",
  AWAITING_ADMIN: "info",
  SCHEDULED: "success",
  PUBLISHED: "success",
  REJECTED: "danger",
  ARCHIVED: "muted",
};

export const BLOG_EVENT_LABEL: Record<string, string> = {
  SUBMITTED: "Submitted for review",
  CHANGES_REQUESTED: "Changes requested",
  SIGNED_OFF: "Signed off by the editor",
  PRINCIPAL_APPROVED: "Approved by the Principal tier",
  SCHEDULED: "Scheduled",
  PUBLISHED: "Published",
  BYPASS_PUBLISHED: "Published directly by the Super-Admin",
  REJECTED: "Rejected",
  ARCHIVED: "Archived",
  EDITED_AFTER_PUBLISH: "Edited after publishing",
  WINDOW_EXTENDED: "Writing window extended",
  COMMISSION_CANCELLED: "Commission cancelled",
};

/** A timeline entry's label; a bypass that only scheduled the post says so. */
export function blogEventLabel(e: Pick<BlogPostEvent, "action" | "toStage">): string {
  if (e.action === "BYPASS_PUBLISHED" && e.toStage === "SCHEDULED") return "Scheduled directly by the Super-Admin";
  if (e.action === "SCHEDULED") return "Approved and scheduled";
  return BLOG_EVENT_LABEL[e.action] ?? e.action;
}

export function personName(p: BlogPersonRef | null | undefined): string {
  return p ? `${p.firstName} ${p.lastName}` : "The system";
}

export function formatBlogDate(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// One /blog/me per minute is plenty for the sidebar: every page renders its
// own AppShell, so without this each navigation would refetch it.
const VIEWER_TTL_MS = 60_000;
let viewerCache: { at: number; promise: Promise<BlogViewer | null> } | null = null;

export function loadBlogViewer(force = false): Promise<BlogViewer | null> {
  if (!force && viewerCache && Date.now() - viewerCache.at < VIEWER_TTL_MS) return viewerCache.promise;
  const promise = apiFetch<BlogViewer>("/blog/me").catch(() => null);
  viewerCache = { at: Date.now(), promise };
  return promise;
}

/** Call after any action that may change who is waiting on whom. */
export function invalidateBlogViewer() {
  viewerCache = null;
}

export function useBlogViewer(enabled = true) {
  const [viewer, setViewer] = useState<BlogViewer | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    loadBlogViewer().then((v) => {
      if (!live) return;
      setViewer(v);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [enabled]);
  return { viewer, loaded, refresh: () => loadBlogViewer(true).then(setViewer) };
}
