import { Injectable } from "@nestjs/common";
import { AbilityBuilder, createMongoAbility, MongoAbility } from "@casl/ability";
import type { RequestUser } from "../auth/jwt.strategy";

/**
 * PRD §5 permission matrix, ARCHITECTURE.md §7: this is the mechanism that
 * makes role-scoped rules enforceable in one place instead of re-implemented
 * per-endpoint — the boundary that actually matters in a single-tenant app,
 * since the tenant boundary is handled for free by deployment isolation.
 *
 * Phase 1 keeps the rule set intentionally small (only what Identity &
 * Academic Structure need); every later phase adds rules here rather than
 * inventing its own ad-hoc auth pattern.
 */
// "updateEmail" is deliberately its own Action rather than folded into
// "manage" — Registrar gets this one narrow ParentProfile capability
// (correcting/confirming a guardian's email, one-time) without the broader
// "manage ParentProfile" grant Admin/Super-Admin have (which would also let
// them edit occupation/address/relationship via PATCH /parent-profiles/:id).
export type Action = "manage" | "invite" | "read" | "updateEmail";
export type Subject =
  | "all"
  | "AcademicStructure"
  | "SchoolProfile"
  | "Invitation"
  | "AdminProfile"
  | "StaffProfile"
  | "ParentProfile"
  | "StudentProfile"
  | "StaffAssignment"
  | "Subject"
  | "ClassSubject"
  | "SubjectGroupWeight"
  | "StudentSubjectEnrollment"
  | "StudentDepartment"
  | "TimetableSlot"
  | "AssessmentComponent"
  | "ScoreEntry"
  | "TermReportCard"
  | "SkillAssessmentItem"
  | "ReportWindow"
  | "SkillRating"
  | "ReportComment"
  | "Broadsheet"
  | "AttendanceSession"
  | "AttendanceRecord"
  | "SchoolHoliday"
  | "FeeStructure"
  | "FeeStructureStudentAssignment"
  | "Invoice"
  | "InvoiceLineItem"
  | "Payment"
  | "Receipt"
  | "PaymentGatewayConfig"
  | "DiscountRequest"
  | "OutstandingBalanceSummary"
  | "NotificationTemplate"
  | "SchedulingConstraint"
  | "ScheduleGenerationRequest"
  | "AdmissionInquiry"
  | "CareerContactInquiry"
  // PRD §3.6a. "manage" = Admin/Super-Admin override on any homework; a
  // subject teacher's own write access and every parent/student/class-
  // teacher read is row-level, checked in HomeworkService, not here.
  | "Homework"
  // PRD §3.12/§6.10. "manage BlogPost" = the Admin stage: final approval,
  // publishing, editing/archiving live posts, and seeing every post.
  // Everything participation-based (editors, writers, Principal/
  // Headteacher/Vice Principal approval, managing the editorial team) is
  // checked in BlogAccessService against fresh rows, not here, so a revoked
  // assignment takes effect immediately rather than at token refresh.
  | "BlogPost"
  // No branch grants this: only SUPER_ADMIN's "manage all" reaches it (same
  // trick as AuditLog). Publishing a post without the approval stages.
  | "BlogPostBypass"
  // The public website's scrolling announcement banner: Admin/Super-Admin.
  | "Announcement"
  // No branch below grants this explicitly — only reachable via
  // SUPER_ADMIN's "manage all" above, same as SchoolProfile. Backs the
  // AuditLogController read endpoint (audit/audit-log.ts).
  | "AuditLog";
export type AppAbility = MongoAbility<
  [Action, Subject | { invitedRole: string } | { assignmentType: string } | { type: string }]
>;

@Injectable()
export class AbilityFactory {
  createForUser(user: RequestUser): AppAbility {
    const { can, cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

    if (user.roles.includes("SUPER_ADMIN")) {
      can("manage", "all");
    } else if (user.roles.includes("ADMIN")) {
      can("manage", "AcademicStructure");
      // SchoolProfile (name/address/logo/contact info/attendance defaults)
      // is deliberately NOT granted here, nor in the PRINCIPAL/HEADTEACHER
      // near-parity branch below — unlike the rest of AcademicStructure,
      // it's Super-Admin-only (covered by the "manage all" grant above).
      can("invite", "Invitation");
      // PRD FR1.2: appointing an Admin is an owner-only action.
      cannot("invite", "Invitation", { invitedRole: "ADMIN" });

      // PRD §5: Admin can view/manage every user type and create/edit
      // students, but Bursar/Registrar assignments report to Super-Admin
      // only (FR3.1) — everything else about StaffAssignment is Admin's.
      can("manage", ["AdminProfile", "StaffProfile", "ParentProfile", "StudentProfile"]);
      can("manage", "StaffAssignment");
      cannot("manage", "StaffAssignment", { assignmentType: "BURSAR" });
      cannot("manage", "StaffAssignment", { assignmentType: "REGISTRAR" });

      // PRD §3.3/§5: subject catalogue + manual class timetable are both
      // Admin-manageable.
      can("manage", [
        "Subject",
        "ClassSubject",
        "SubjectGroupWeight",
        "StudentSubjectEnrollment",
        "StudentDepartment",
        "TimetableSlot",
      ]);

      // PRD §3.6/§5: Admin defines the assessment structure and can open/
      // close/publish components manually; Admin/Super-Admin can also enter
      // or correct a score outside the normal SUBJECT_TEACHER+OPEN path
      // (override), which the manual check in ScoreEntryService falls back
      // to when this flat capability is present.
      can("manage", ["AssessmentComponent", "ScoreEntry", "TermReportCard"]);

      // PRD §3.6a: same override shape for homework — Admin/Super-Admin can
      // create/mark/transfer any subject's homework. Deliberately NOT
      // mirrored into the Principal/Headteacher/Vice Principal branches:
      // they read their section's homework (service-scoped) but don't
      // manage it.
      can("manage", "Homework");

      // PRD §6.10 FR10.6/FR10.10: the blog's final approval stage.
      can("manage", "BlogPost");

      // The public website's announcement banner (resumption dates etc.).
      can("manage", "Announcement");

      // PRD §3.6/§5: Admin/Super-Admin configures the skills list and report
      // windows, and can rate skills / write any comment as override outside
      // the normal CLASS_TEACHER/SUBJECT_TEACHER/PRINCIPAL paths — same
      // override-detection shape as ScoreEntry above.
      can("manage", ["SkillAssessmentItem", "ReportWindow", "SkillRating", "ReportComment"]);

      // PRD §3.7/§5: Admin manages the whole attendance domain (holidays,
      // both STUDENT- and STAFF-type sessions/records) and can override the
      // back-dating window (FR5.2) — unconditioned, which is what makes a
      // plain `ability.can("manage", "AttendanceSession")` check (no subject
      // instance) evaluate true for Admin/Super-Admin only, not Registrar
      // (whose grant below is conditioned on session type).
      can("manage", ["AttendanceSession", "AttendanceRecord", "SchoolHoliday"]);

      // PRD §3.10: Admin can customize this school's default notification
      // copy. Notification/NotificationPreference need no Subject here —
      // every authenticated user manages only their own, scoped entirely at
      // the service layer (same reasoning as `/auth/me`), not via CASL.
      can("manage", "NotificationTemplate");

      // PRD §3.8: SchedulingConstraint is an Admin-config resource like
      // AssessmentComponent/GradeScale. ScheduleGenerationRequest is
      // deliberately NOT granted here — §5 footnote 5: a plain Admin holding
      // neither PRINCIPAL nor HEADTEACHER cannot trigger generation at all;
      // that grant lives only in the REGISTRAR/PRINCIPAL/HEADTEACHER
      // branches below, additive on top of this one for an Admin who also
      // holds one of those titles.
      can("manage", "SchedulingConstraint");

      // Marketing-site inquiries: Admin reviews and marks both kinds
      // reviewed. Registrar/Principal/Headteacher get their own narrower
      // read-only grant on AdmissionInquiry alone, below — matching exactly
      // who AdmissionInquiryService.notifyStaff notifies.
      can("manage", ["AdmissionInquiry", "CareerContactInquiry"]);

      // One narrow, deliberate exception to the "fee/finance domain is
      // invisible to Admin" rule below: read-only visibility into who's in
      // arrears (OutstandingBalanceController), so Admin can see the same
      // list Principal/Headteacher see for deciding who's still allowed in
      // class pending payment. No grant on Invoice/Payment/etc itself — this
      // is a purpose-built aggregate view, not general fees access.
      can("read", "OutstandingBalanceSummary");
    }

    // PRD §5: Registrar manages the class timetable even though it's not a
    // Role — it's a StaffAssignment.assignmentType, so this check is
    // additive on top of whatever the role branches above already granted,
    // not exclusive with them (a STAFF user who's also Registrar gets
    // exactly these extra permissions, nothing else).
    if (user.assignmentTypes?.includes("REGISTRAR")) {
      // Registrar enrolls/maintains students, same StudentProfile grant as
      // Admin — deliberately no matching "invite" grant on Invitation here,
      // so the standalone InvitationsController stays forbidden to them
      // while the inline invite-a-new-guardian sub-flow inside
      // StudentService.resolveGuardian (which never checks the "invite"
      // ability) keeps working exactly as it does for Admin.
      can("manage", "StudentProfile");
      // Narrow, purpose-built grant (not full "manage ParentProfile") —
      // lets Registrar correct/confirm a migrated guardian's email exactly
      // once from the student details page (ParentProfileController's
      // PATCH .../email), nothing else about ParentProfile.
      can("updateEmail", "ParentProfile");
      // View-only access to the /parents directory (GET /parent-profiles)
      // — editing parent details stays Admin/Super-Admin ("manage").
      can("read", "ParentProfile");
      can("manage", "TimetableSlot");
      // Needed to pick a staff member for a TimetableSlot and to build the
      // roster for a STAFF-type attendance register below — StaffProfile
      // otherwise only appears in the ADMIN branch above, which a plain
      // Registrar doesn't get.
      can("read", "StaffProfile");

      // PRD §3.7/§6.5 FR5.1/FR5.3: Registrar takes STAFF-type attendance
      // (session write scoped to type=STAFF via the condition below) and
      // views analytics across every session type (unconditioned read).
      can("read", "AttendanceSession");
      can("manage", "AttendanceSession", { type: "STAFF" });
      can("manage", "AttendanceRecord");

      // PRD §5 footnote 5: Registrar is unscoped for triggering AI
      // schedule generation, same as Super-Admin — the category-scoping
      // check itself (Principal→JSS/SSS, Headteacher→CRECHE/NURSERY/
      // PRIMARY) is a service-layer check in
      // ScheduleGenerationRequestService.assertCanTrigger, not a CASL
      // condition.
      can("manage", "ScheduleGenerationRequest");

      // Same notification-routing parity as the PRINCIPAL/HEADTEACHER
      // branch below: whoever gets notified of an admission inquiry can
      // also read it.
      can("read", "AdmissionInquiry");
    }

    // PRD §3.9/§5: the entire fee/finance domain is invisible to Admin —
    // deliberately no grant for any of these six Subjects anywhere in the
    // ADMIN branch above (its one exception, OutstandingBalanceSummary, is a
    // narrow read-only aggregate view, not access to Invoice/Payment/etc
    // itself). Bursar (StaffAssignment.assignmentType = BURSAR) gets an
    // unconditioned domain-wide grant; Super-Admin already has it for free
    // via "manage all". No CASL condition is used here at all — unlike
    // Attendance, per-row scoping (which parent can see which invoice) is
    // done entirely at the service layer, sidestepping the
    // bare-string-vs-conditioned-grant pitfall that pattern hit.
    if (user.assignmentTypes?.includes("BURSAR")) {
      can("manage", [
        "FeeStructure",
        "FeeStructureStudentAssignment",
        "Invoice",
        "InvoiceLineItem",
        "Payment",
        "Receipt",
        "DiscountRequest",
        "OutstandingBalanceSummary",
      ]);

      // PRD FR7.7, Phase 5 Slice 2b: gateway credentials configuration is
      // part of the same Bursar/Super-Admin-only fee/finance domain.
      can("manage", "PaymentGatewayConfig");

      // View-only access to the /parents directory (GET /parent-profiles),
      // e.g. to find who to contact about a ward's fees — same grant as
      // Registrar above; editing stays Admin/Super-Admin ("manage").
      can("read", "ParentProfile");
    }

    // PRD FR7.4: a parent may read (never write) invoices/payments/receipts
    // — scoped to her own wards at the service layer (StudentGuardian join,
    // same shape as TermReportCardService.findForUser). FeeStructure is
    // deliberately not granted here — PRD's parent-access line covers
    // invoices/receipts only, not the raw fee schedule.
    if (user.roles.includes("PARENT")) {
      can("read", ["Invoice", "Payment", "Receipt"]);
    }

    // Principal/Headteacher get near-Admin parity — everything the ADMIN
    // branch above grants *except* user/profile management (AdminProfile/
    // StaffProfile/ParentProfile/StudentProfile/StaffAssignment) and
    // inviting new accounts, both of which stay Admin/Super-Admin-only.
    // Mirrors the ADMIN branch's grants capability-for-capability rather
    // than a shared helper (the ADMIN branch isn't factored out elsewhere
    // in this file either) — keep the two in sync by hand if either
    // changes. Also carries the Broadsheet read grant this StaffAssignment
    // type already had on its own before this near-parity extension.
    if (user.assignmentTypes?.includes("PRINCIPAL") || user.assignmentTypes?.includes("HEADTEACHER")) {
      can("manage", "AcademicStructure");

      can("manage", [
        "Subject",
        "ClassSubject",
        "SubjectGroupWeight",
        "StudentSubjectEnrollment",
        "StudentDepartment",
        "TimetableSlot",
      ]);

      // Needed to pick a staff member for a TimetableSlot — same "manage
      // TimetableSlot needs the staff picker" reasoning as the REGISTRAR
      // branch's own identical grant below. Without this, Principal/
      // Headteacher could create/edit timetable slots (per the grant just
      // above) but never populate the Teacher select at all.
      can("read", "StaffProfile");

      // Read-only visibility into which teachers are assigned to which
      // classes/subjects, scoped to this title's own section at the service
      // layer via resolvePrincipalHeadteacherCategories (same helper
      // StaffProfileService.findAll already uses) — not the full "manage"
      // grant Admin/Super-Admin have, so create/revoke stay out of reach.
      can("read", "StaffAssignment");

      can("manage", ["AssessmentComponent", "ScoreEntry", "TermReportCard"]);

      can("manage", ["SkillAssessmentItem", "ReportWindow", "SkillRating", "ReportComment"]);

      can("manage", ["AttendanceSession", "AttendanceRecord", "SchoolHoliday"]);

      can("manage", "NotificationTemplate");

      can("read", "Broadsheet");

      // PRD §5 footnote 5: a Principal/Headteacher-held assignment is what
      // unlocks triggering AI schedule generation at all for a non-Super-
      // Admin/Registrar user — scoped to that title's class-level group
      // (JSS/SSS vs. CRECHE/NURSERY/PRIMARY) by
      // ScheduleGenerationRequestService.assertCanTrigger.
      can("manage", "ScheduleGenerationRequest");

      // Principal/Headteacher are notified of admission inquiries
      // (AdmissionInquiryService.notifyStaff) — this is the matching
      // read grant, kept narrower than Admin's "manage" on purpose (no
      // mark-reviewed action, and no CareerContactInquiry visibility).
      can("read", "AdmissionInquiry");

      // Read-only visibility into who's in arrears — scoped to this title's
      // own section (JSS/SSS for Principal, Creche/Reception/Nursery/Primary
      // for Headteacher) at the service layer via
      // resolvePrincipalHeadteacherCategories, same as every other row-level
      // restriction that function already backs. No excuse-toggle grant —
      // that stays Super-Admin/Bursar only.
      can("read", "OutstandingBalanceSummary");
    }

    // Vice Principal: by product decision, the same operational grants as
    // Principal (scoped to JSS/SSS, via resolvePrincipalHeadteacherCategories
    // treating VICE_PRINCIPAL the same as PRINCIPAL) EXCEPT the AI-scheduling
    // domain — no "manage ScheduleGenerationRequest" grant, so
    // ScheduleGenerationRequestService.assertCanTrigger's CASL check fails
    // for VP outright, and the exam-schedule/duty-assignment/invigilation-
    // assignment controllers' assertCanManage actor lists deliberately don't
    // include VICE_PRINCIPAL either (those are separate hand-checks, not
    // CASL-gated, so omission there is what keeps VP out). Duplicated rather
    // than merged into the branch above (same "keep in sync by hand" choice
    // that branch already made against the ADMIN branch) so the one grant
    // that's withheld is easy to see by diffing the two blocks.
    if (user.assignmentTypes?.includes("VICE_PRINCIPAL")) {
      can("manage", "AcademicStructure");

      can("manage", [
        "Subject",
        "ClassSubject",
        "SubjectGroupWeight",
        "StudentSubjectEnrollment",
        "StudentDepartment",
        "TimetableSlot",
      ]);

      can("read", "StaffProfile");

      // Same read-only, section-scoped assignment visibility as the
      // Principal/Headteacher branch above.
      can("read", "StaffAssignment");

      can("manage", ["AssessmentComponent", "ScoreEntry", "TermReportCard"]);

      can("manage", ["SkillAssessmentItem", "ReportWindow", "SkillRating", "ReportComment"]);

      can("manage", ["AttendanceSession", "AttendanceRecord", "SchoolHoliday"]);

      can("manage", "NotificationTemplate");

      can("read", "Broadsheet");

      can("read", "AdmissionInquiry");

      // Same JSS/SSS-scoped read-only arrears visibility as the Principal
      // branch above (VP shares Principal's section).
      can("read", "OutstandingBalanceSummary");
    }

    return build();
  }
}
