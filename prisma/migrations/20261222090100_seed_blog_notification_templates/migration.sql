-- Seed the blog NotificationTemplate rows for deployments that already ran
-- `pnpm setup:school` before these NotificationType values existed
-- (setup-school's own upsert covers fresh installs; ON CONFLICT keeps this a
-- no-op there). Copy mirrors DEFAULT_NOTIFICATION_TEMPLATES in
-- packages/types/src/notifications.ts — keep the two in sync.
INSERT INTO "notification_templates" ("id", "key", "channel", "subject", "bodyTemplate", "isCritical", "isCustomized", "createdAt", "updatedAt")
VALUES
  (gen_random_uuid()::text, 'BLOG_COMMISSIONED', 'IN_APP', 'You''ve been asked to write for the school blog', 'You''ve been commissioned to write "{{topic}}". Your writing window closes {{deadline}}.', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_WINDOW_CLOSING', 'IN_APP', 'Blog post due soon', 'Your writing window for "{{postTitle}}" closes {{deadline}}. Submit it before then.', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_SUBMITTED', 'IN_APP', 'Blog post ready for review', '"{{postTitle}}" was submitted by {{actorName}} and is ready for editorial review.', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_SIGNED_OFF', 'IN_APP', 'Blog post waiting for your approval', '"{{postTitle}}" was signed off by {{actorName}} and needs Principal, Headteacher or Vice Principal approval.', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_PRINCIPAL_APPROVED', 'IN_APP', 'Blog post ready to publish', '"{{postTitle}}" was approved by {{actorName}} and is waiting for final approval.', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_CHANGES_REQUESTED', 'IN_APP', 'Changes requested on a blog post', '{{actorName}} asked for changes to "{{postTitle}}": {{note}}', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_REJECTED', 'IN_APP', 'Blog post not going ahead', '"{{postTitle}}" won''t be published ({{actorName}}): {{note}}', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_PUBLISHED', 'IN_APP', 'Blog post published', '"{{postTitle}}" is now live on the school website.', false, false, NOW(), NOW()),
  (gen_random_uuid()::text, 'BLOG_STAGE_REMINDER', 'IN_APP', 'A blog post is waiting for you', '"{{postTitle}}" has been waiting for {{stageLabel}} for {{days}} days.', false, false, NOW(), NOW())
ON CONFLICT ("key") DO NOTHING;
