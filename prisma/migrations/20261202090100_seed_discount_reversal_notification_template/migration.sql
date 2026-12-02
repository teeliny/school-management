-- Seed the DISCOUNT_REQUEST_REVERSED NotificationTemplate for deployments
-- that already ran `pnpm setup:school` (setup-school's own upsert covers
-- fresh installs; ON CONFLICT keeps this a no-op there). Separate from the
-- enum-adding migration since Postgres can't use a newly added enum value in
-- the same transaction — same split as the homework templates.
-- Copy mirrors DEFAULT_NOTIFICATION_TEMPLATES in packages/types/src/notifications.ts.
INSERT INTO "notification_templates" ("id", "key", "channel", "subject", "bodyTemplate", "isCritical", "isCustomized", "createdAt", "updatedAt")
VALUES
  (gen_random_uuid()::text, 'DISCOUNT_REQUEST_REVERSED', 'IN_APP', 'Discount reversed', 'The discount approved for {{studentName}}''s invoice was reversed: {{reason}}.', false, false, NOW(), NOW())
ON CONFLICT ("key") DO NOTHING;
