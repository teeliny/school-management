/**
 * Mirrors the Prisma `NotificationType`/`NotificationChannel` enums
 * (prisma/schema.prisma) — plain string unions so apps/web can use these
 * without depending on @prisma/client, same pattern as fees-rules.ts's
 * `InvoiceStatus`.
 */
export type NotificationType =
  | "REPORT_CARD_PUBLISHED"
  | "INVOICE_OVERDUE"
  | "PASSWORD_RESET"
  | "INVITATION_RECEIVED"
  | "PAYMENT_RECEIVED"
  | "DISCOUNT_REQUEST_APPROVED"
  | "DISCOUNT_REQUEST_REJECTED"
  | "DISCOUNT_REQUEST_REVERSED"
  | "MANUAL_PAYMENT_APPROVED"
  | "MANUAL_PAYMENT_REJECTED"
  | "PAYMENT_REVERSED"
  | "SCHEDULE_GENERATION_COMPLETED"
  | "SCHEDULE_GENERATION_TIMED_OUT"
  | "SCHEDULE_GENERATION_FAILED"
  | "ADMISSION_INQUIRY_RECEIVED"
  | "CAREER_CONTACT_INQUIRY_RECEIVED"
  | "HOMEWORK_ASSIGNED"
  | "HOMEWORK_SUBMITTED"
  | "HOMEWORK_MARKED"
  | "BLOG_COMMISSIONED"
  | "BLOG_WINDOW_CLOSING"
  | "BLOG_SUBMITTED"
  | "BLOG_SIGNED_OFF"
  | "BLOG_PRINCIPAL_APPROVED"
  | "BLOG_CHANGES_REQUESTED"
  | "BLOG_REJECTED"
  | "BLOG_PUBLISHED"
  | "BLOG_STAGE_REMINDER";

export type NotificationChannel = "IN_APP" | "EMAIL" | "BOTH";

export interface DefaultNotificationTemplate {
  key: NotificationType;
  channel: NotificationChannel;
  subject: string;
  bodyTemplate: string;
  isCritical: boolean;
}

/**
 * Shipped default copy, seeded into `NotificationTemplate` by
 * `pnpm setup:school` (apps/api/src/setup-school.ts) — an Admin can
 * customize a school's copy afterward via `PATCH /notification-templates/:key`.
 * `{{variable}}` markers are interpolated by `NotificationService.notify`.
 *
 * REPORT_CARD_PUBLISHED/INVOICE_OVERDUE/PASSWORD_RESET are `isCritical` —
 * FR8.6's own named examples of notification types that can't be muted via
 * NotificationPreference. PASSWORD_RESET is EMAIL-only — there's no
 * logged-in session to push an in-app notification to before a reset.
 */
export const DEFAULT_NOTIFICATION_TEMPLATES: DefaultNotificationTemplate[] = [
  {
    key: "REPORT_CARD_PUBLISHED",
    channel: "BOTH",
    subject: "Report card published",
    bodyTemplate: "{{studentName}}'s {{termName}} report card is now available.",
    isCritical: true,
  },
  {
    key: "INVOICE_OVERDUE",
    channel: "BOTH",
    subject: "Invoice overdue",
    bodyTemplate: "{{studentName}}'s invoice is overdue. Outstanding balance: {{outstandingAmount}}.",
    isCritical: true,
  },
  {
    key: "PASSWORD_RESET",
    channel: "EMAIL",
    subject: "Reset your password",
    bodyTemplate:
      "Use the link below to reset your password. This link expires shortly.\n{{resetUrl}}",
    isCritical: true,
  },
  {
    key: "INVITATION_RECEIVED",
    channel: "EMAIL",
    // Deliberately avoids "invited"/"invitation" wording — see
    // InvitationService.sendInviteEmail (apps/api) for why: that phrase
    // combined with an accept-link button is one of the most commonly
    // imitated phishing shapes, and spam classifiers are trained hard
    // against it regardless of sending-domain authentication. Kept in sync
    // with that copy even though nothing currently calls notify() with this
    // type (see that method's doc comment).
    subject: "Your {{schoolName}} account",
    bodyTemplate: "{{inviterName}} added you to {{schoolName}} as {{invitedRole}}.",
    isCritical: false,
  },
  {
    key: "PAYMENT_RECEIVED",
    channel: "BOTH",
    subject: "Payment received",
    bodyTemplate: "We received a payment of {{amount}} for {{studentName}}'s invoice.",
    isCritical: false,
  },
  {
    key: "DISCOUNT_REQUEST_APPROVED",
    channel: "IN_APP",
    subject: "Discount request approved",
    bodyTemplate: "The discount request for {{studentName}}'s invoice was approved.",
    isCritical: false,
  },
  {
    key: "DISCOUNT_REQUEST_REJECTED",
    channel: "IN_APP",
    subject: "Discount request rejected",
    bodyTemplate: "The discount request for {{studentName}}'s invoice was rejected: {{reason}}.",
    isCritical: false,
  },
  {
    key: "DISCOUNT_REQUEST_REVERSED",
    channel: "IN_APP",
    subject: "Discount reversed",
    bodyTemplate: "The discount approved for {{studentName}}'s invoice was reversed: {{reason}}.",
    isCritical: false,
  },
  {
    key: "MANUAL_PAYMENT_APPROVED",
    channel: "BOTH",
    subject: "Bank transfer payment approved",
    bodyTemplate: "The manual bank-transfer payment of {{amount}} for {{studentName}}'s invoice was approved.",
    isCritical: false,
  },
  {
    key: "MANUAL_PAYMENT_REJECTED",
    channel: "BOTH",
    subject: "Bank transfer payment rejected",
    bodyTemplate:
      "The manual bank-transfer payment of {{amount}} for {{studentName}}'s invoice was rejected: {{reason}}.",
    isCritical: false,
  },
  {
    key: "PAYMENT_REVERSED",
    channel: "IN_APP",
    subject: "Payment reversed",
    bodyTemplate: "The {{amount}} payment recorded for {{studentName}}'s invoice was reversed: {{reason}}.",
    isCritical: false,
  },
  {
    key: "SCHEDULE_GENERATION_COMPLETED",
    channel: "BOTH",
    subject: "Draft schedule ready to review",
    bodyTemplate: "A draft {{scope}} schedule has finished generating and is ready for your review.",
    isCritical: false,
  },
  {
    key: "SCHEDULE_GENERATION_TIMED_OUT",
    channel: "BOTH",
    subject: "Schedule generation failed",
    bodyTemplate: "The {{scope}} generation you requested did not complete in time and can be retried.",
    isCritical: false,
  },
  {
    key: "SCHEDULE_GENERATION_FAILED",
    channel: "BOTH",
    subject: "Schedule generation failed",
    bodyTemplate: "The {{scope}} generation you requested failed: {{errorMessage}}.",
    isCritical: false,
  },
  {
    key: "ADMISSION_INQUIRY_RECEIVED",
    channel: "BOTH",
    subject: "New admission inquiry",
    bodyTemplate:
      'New admission inquiry from {{parentFullName}} ({{parentEmail}}) for {{studentFullName}}, entry class {{desiredEntryClass}}: "{{message}}"',
    isCritical: false,
  },
  {
    key: "CAREER_CONTACT_INQUIRY_RECEIVED",
    channel: "BOTH",
    subject: "New careers/contact inquiry",
    bodyTemplate: 'New {{type}} inquiry from {{fullName}} ({{email}}): "{{message}}"',
    isCritical: false,
  },
  // Homework (PRD §3.6a). Also seeded by migration
  // 20260929120100_seed_homework_notification_templates for deployments set
  // up before these types existed — keep that SQL's copy in sync.
  {
    key: "HOMEWORK_ASSIGNED",
    channel: "IN_APP",
    subject: "New assignment: {{subjectName}}",
    bodyTemplate: '{{studentName}} has a new {{subjectName}} assignment, "{{homeworkTitle}}", due {{dueDate}}.',
    isCritical: false,
  },
  {
    key: "HOMEWORK_SUBMITTED",
    channel: "IN_APP",
    subject: "Assignment submitted",
    bodyTemplate: '{{studentName}} submitted "{{homeworkTitle}}" ({{subjectName}}, {{classArmName}}).',
    isCritical: false,
  },
  {
    key: "HOMEWORK_MARKED",
    channel: "IN_APP",
    subject: "Assignment marked: {{subjectName}}",
    bodyTemplate: '{{studentName}}\'s {{subjectName}} assignment "{{homeworkTitle}}" has been marked{{scoreText}}.',
    isCritical: false,
  },
  // Public blog (PRD FR10.16). Also seeded by migration
  // 20261222090100_seed_blog_notification_templates for deployments set up
  // before these types existed — keep that SQL's copy in sync.
  {
    key: "BLOG_COMMISSIONED",
    channel: "IN_APP",
    subject: "You've been asked to write for the school blog",
    bodyTemplate: 'You\'ve been commissioned to write "{{topic}}". Your writing window closes {{deadline}}.',
    isCritical: false,
  },
  {
    key: "BLOG_WINDOW_CLOSING",
    channel: "IN_APP",
    subject: "Blog post due soon",
    bodyTemplate: 'Your writing window for "{{postTitle}}" closes {{deadline}}. Submit it before then.',
    isCritical: false,
  },
  {
    key: "BLOG_SUBMITTED",
    channel: "IN_APP",
    subject: "Blog post ready for review",
    bodyTemplate: '"{{postTitle}}" was submitted by {{actorName}} and is ready for editorial review.',
    isCritical: false,
  },
  {
    key: "BLOG_SIGNED_OFF",
    channel: "IN_APP",
    subject: "Blog post waiting for your approval",
    bodyTemplate: '"{{postTitle}}" was signed off by {{actorName}} and needs Principal, Headteacher or Vice Principal approval.',
    isCritical: false,
  },
  {
    key: "BLOG_PRINCIPAL_APPROVED",
    channel: "IN_APP",
    subject: "Blog post ready to publish",
    bodyTemplate: '"{{postTitle}}" was approved by {{actorName}} and is waiting for final approval.',
    isCritical: false,
  },
  {
    key: "BLOG_CHANGES_REQUESTED",
    channel: "IN_APP",
    subject: "Changes requested on a blog post",
    bodyTemplate: '{{actorName}} asked for changes to "{{postTitle}}": {{note}}',
    isCritical: false,
  },
  {
    key: "BLOG_REJECTED",
    channel: "IN_APP",
    subject: "Blog post not going ahead",
    bodyTemplate: '"{{postTitle}}" won\'t be published ({{actorName}}): {{note}}',
    isCritical: false,
  },
  {
    key: "BLOG_PUBLISHED",
    channel: "IN_APP",
    subject: "Blog post published",
    bodyTemplate: '"{{postTitle}}" is now live on the school website.',
    isCritical: false,
  },
  {
    key: "BLOG_STAGE_REMINDER",
    channel: "IN_APP",
    subject: "A blog post is waiting for you",
    bodyTemplate: '"{{postTitle}}" has been waiting for {{stageLabel}} for {{days}} days.',
    isCritical: false,
  },
];

/**
 * Shared between apps/api's NotificationService and apps/worker's
 * WorkerNotificationService (the invoice-overdue sweep needs its own notify
 * path — NotificationService lives in apps/api, which worker can't inject
 * across the process boundary) — pure and framework-free, safe for this
 * barrel unlike ./payment-gateways.
 */
export function interpolate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => String(vars[key] ?? ""));
}
