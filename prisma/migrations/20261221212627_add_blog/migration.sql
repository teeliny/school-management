-- CreateEnum
CREATE TYPE "BlogPostStage" AS ENUM ('DRAFT', 'IN_EDITORIAL_REVIEW', 'CHANGES_REQUESTED', 'AWAITING_PRINCIPAL', 'AWAITING_ADMIN', 'SCHEDULED', 'PUBLISHED', 'REJECTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "BlogCommissionStatus" AS ENUM ('OPEN', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BlogPostEventAction" AS ENUM ('SUBMITTED', 'SIGNED_OFF', 'PRINCIPAL_APPROVED', 'CHANGES_REQUESTED', 'REJECTED', 'SCHEDULED', 'PUBLISHED', 'BYPASS_PUBLISHED', 'WINDOW_EXTENDED', 'EDITED_AFTER_PUBLISH', 'ARCHIVED', 'COMMISSION_CANCELLED');

-- CreateTable
CREATE TABLE "blog_editor_assignments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assignedByUserId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "blog_editor_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blog_commissions" (
    "id" TEXT NOT NULL,
    "academicSessionId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "brief" TEXT,
    "leadEditorUserId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "writingClosesAt" TIMESTAMP(3) NOT NULL,
    "windowClosingNotifiedAt" TIMESTAMP(3),
    "status" "BlogCommissionStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "blog_commissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blog_commission_writers" (
    "id" TEXT NOT NULL,
    "commissionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blog_commission_writers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blog_posts" (
    "id" TEXT NOT NULL,
    "commissionId" TEXT,
    "slug" TEXT,
    "title" TEXT NOT NULL,
    "excerpt" TEXT,
    "body" JSONB,
    "coverImageKey" TEXT,
    "stage" "BlogPostStage" NOT NULL DEFAULT 'DRAFT',
    "stageChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stageReminderSentAt" TIMESTAMP(3),
    "bylineSnapshot" JSONB,
    "photoConsentConfirmedAt" TIMESTAMP(3),
    "photoConsentConfirmedByUserId" TEXT,
    "publishAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "publishedByUserId" TEXT,
    "bypassedByUserId" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "blog_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blog_post_revisions" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "excerpt" TEXT,
    "body" JSONB,
    "coverImageKey" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blog_post_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blog_post_events" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "action" "BlogPostEventAction" NOT NULL,
    "fromStage" "BlogPostStage",
    "toStage" "BlogPostStage",
    "actorUserId" TEXT,
    "revisionId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blog_post_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blog_review_comments" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "revisionId" TEXT,
    "authorUserId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blog_review_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blog_media" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blog_media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "blog_editor_assignments_isActive_idx" ON "blog_editor_assignments"("isActive");

-- CreateIndex
CREATE INDEX "blog_commissions_status_idx" ON "blog_commissions"("status");

-- CreateIndex
CREATE INDEX "blog_commission_writers_userId_idx" ON "blog_commission_writers"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "blog_commission_writers_commissionId_userId_key" ON "blog_commission_writers"("commissionId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "blog_posts_commissionId_key" ON "blog_posts"("commissionId");

-- CreateIndex
CREATE UNIQUE INDEX "blog_posts_slug_key" ON "blog_posts"("slug");

-- CreateIndex
CREATE INDEX "blog_posts_stage_publishedAt_idx" ON "blog_posts"("stage", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "blog_post_revisions_postId_revisionNumber_key" ON "blog_post_revisions"("postId", "revisionNumber");

-- CreateIndex
CREATE INDEX "blog_post_events_postId_createdAt_idx" ON "blog_post_events"("postId", "createdAt");

-- CreateIndex
CREATE INDEX "blog_review_comments_postId_createdAt_idx" ON "blog_review_comments"("postId", "createdAt");

-- CreateIndex
CREATE INDEX "blog_media_postId_idx" ON "blog_media"("postId");

-- AddForeignKey
ALTER TABLE "blog_editor_assignments" ADD CONSTRAINT "blog_editor_assignments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_editor_assignments" ADD CONSTRAINT "blog_editor_assignments_assignedByUserId_fkey" FOREIGN KEY ("assignedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_commissions" ADD CONSTRAINT "blog_commissions_academicSessionId_fkey" FOREIGN KEY ("academicSessionId") REFERENCES "academic_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_commissions" ADD CONSTRAINT "blog_commissions_leadEditorUserId_fkey" FOREIGN KEY ("leadEditorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_commissions" ADD CONSTRAINT "blog_commissions_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_commission_writers" ADD CONSTRAINT "blog_commission_writers_commissionId_fkey" FOREIGN KEY ("commissionId") REFERENCES "blog_commissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_commission_writers" ADD CONSTRAINT "blog_commission_writers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_commissionId_fkey" FOREIGN KEY ("commissionId") REFERENCES "blog_commissions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_photoConsentConfirmedByUserId_fkey" FOREIGN KEY ("photoConsentConfirmedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_publishedByUserId_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_bypassedByUserId_fkey" FOREIGN KEY ("bypassedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_post_revisions" ADD CONSTRAINT "blog_post_revisions_postId_fkey" FOREIGN KEY ("postId") REFERENCES "blog_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_post_revisions" ADD CONSTRAINT "blog_post_revisions_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_post_events" ADD CONSTRAINT "blog_post_events_postId_fkey" FOREIGN KEY ("postId") REFERENCES "blog_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_post_events" ADD CONSTRAINT "blog_post_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_post_events" ADD CONSTRAINT "blog_post_events_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "blog_post_revisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_review_comments" ADD CONSTRAINT "blog_review_comments_postId_fkey" FOREIGN KEY ("postId") REFERENCES "blog_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_review_comments" ADD CONSTRAINT "blog_review_comments_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "blog_post_revisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_review_comments" ADD CONSTRAINT "blog_review_comments_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_media" ADD CONSTRAINT "blog_media_postId_fkey" FOREIGN KEY ("postId") REFERENCES "blog_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blog_media" ADD CONSTRAINT "blog_media_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-added (Prisma's @@unique can't express a WHERE clause): at most one
-- *active* editorial-team row per user. Revoked rows stay as history, so a
-- plain unique would block re-appointing someone. The 3-active-editor cap is
-- a count, which no index can express — it's enforced in the assigning
-- transaction under pg_advisory_xact_lock (PRD §3.12, BUILD_PLAN Phase 9).
CREATE UNIQUE INDEX "blog_editor_assignments_active_user_unique"
  ON "blog_editor_assignments" ("userId")
  WHERE "isActive" = true;
