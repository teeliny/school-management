-- PRD FR10.16: blog notifications. Templates are seeded by the next
-- migration, since Postgres can't use a newly added enum value in the same
-- transaction that adds it.
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_COMMISSIONED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_WINDOW_CLOSING';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_SIGNED_OFF';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_PRINCIPAL_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_CHANGES_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_PUBLISHED';
ALTER TYPE "NotificationType" ADD VALUE 'BLOG_STAGE_REMINDER';
