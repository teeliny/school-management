import { BadRequestException, Controller, Get, Injectable, Param, Post, UseGuards } from "@nestjs/common";
import {
  AssessmentComponentStatus,
  AssignmentType,
  ClassLevelCategory,
  Prisma,
  StaffStatus,
  StudentStatus,
  SubjectType,
  TimetableApprovalStatus,
  type Term,
} from "@prisma/client";
import {
  formatPersonName,
  isStructureComplete,
  toDateKey,
  type TermPreparationChecklist,
  type TermPreparationItem,
  type TermPreparationResult,
  type TermPreparationSkippedRow,
  type TermPreparationTermSummary,
} from "@school/types";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { Audited } from "../audit/audited.decorator";
import { StudentSubjectEnrollmentService } from "../subjects/student-subject-enrollment";
import { componentDateProblems, eventDateProblems, reportWindowDateProblems } from "../common/term-date-rules";

type Tx = Prisma.TransactionClient | PrismaService;

/** Students enrolled at once by carryForwardElectives. */
const ELECTIVE_CONCURRENCY = 4;

/** Generated slots still waiting on approval: they'd clash with a copied timetable. */
const PENDING_SLOT_STATUSES = [TimetableApprovalStatus.DRAFT, TimetableApprovalStatus.PENDING_REVIEW];

const DAY_LABEL: Record<string, string> = {
  MONDAY: "Mon",
  TUESDAY: "Tue",
  WEDNESDAY: "Wed",
  THURSDAY: "Thu",
  FRIDAY: "Fri",
};

const CATEGORY_LABEL: Record<ClassLevelCategory, string> = {
  CRECHE: "Crèche",
  RECEPTION: "Reception",
  NURSERY: "Nursery",
  PRIMARY: "Primary",
  JSS: "JSS",
  SSS: "SSS",
};

/**
 * The chronologically preceding term (any session) — the same resolution
 * TermService.create uses for its assessment-structure carry-forward and
 * AcademicSessionService.create uses for ClassSubject carry-forward.
 */
export function findPreviousTerm(tx: Tx, term: Pick<Term, "id" | "startDate">) {
  return tx.term.findFirst({
    where: { id: { not: term.id }, startDate: { lt: term.startDate } },
    orderBy: { startDate: "desc" },
  });
}

/**
 * Copies the source term's AssessmentComponent rows into the target for
 * every class group the target has *no* components for yet (a group the
 * target already has, even partly, is left alone — mixing two structures
 * would not sum to 100). Copies start DRAFT with no dates: dates belong to
 * a term and are never carried (copying them is how 2nd term's JSS/SSS
 * components got published in 1st term — see term-date-rules.ts).
 * `createdByUserId` defaults to each source row's author, as TermService.create
 * always did.
 */
export async function copyAssessmentStructure(
  tx: Tx,
  params: { fromTermId: string; toTermId: string; createdByUserId?: string },
): Promise<{ created: number; categories: ClassLevelCategory[]; alreadyPresent: ClassLevelCategory[] }> {
  const [source, target] = await Promise.all([
    tx.assessmentComponent.findMany({ where: { termId: params.fromTermId }, orderBy: { sequence: "asc" } }),
    tx.assessmentComponent.findMany({ where: { termId: params.toTermId }, select: { classLevelCategory: true } }),
  ]);
  const targetCategories = new Set(target.map((c) => c.classLevelCategory));
  const toCopy = source.filter((c) => !targetCategories.has(c.classLevelCategory));
  if (toCopy.length > 0) {
    await tx.assessmentComponent.createMany({
      data: toCopy.map((component) => ({
        termId: params.toTermId,
        classLevelCategory: component.classLevelCategory,
        type: component.type,
        name: component.name,
        sequence: component.sequence,
        maxScore: component.maxScore,
        status: AssessmentComponentStatus.DRAFT,
        createdByUserId: params.createdByUserId ?? component.createdByUserId,
      })),
      skipDuplicates: true,
    });
  }
  const sourceCategories = [...new Set(source.map((c) => c.classLevelCategory))];
  return {
    created: toCopy.length,
    categories: [...new Set(toCopy.map((c) => c.classLevelCategory))],
    alreadyPresent: sourceCategories.filter((c) => targetCategories.has(c)),
  };
}

function summarize(term: Term): TermPreparationTermSummary {
  return {
    id: term.id,
    name: term.name,
    startDate: toDateKey(term.startDate),
    endDate: toDateKey(term.endDate),
    isCurrent: term.isCurrent,
    academicSessionId: term.academicSessionId,
  };
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
}

function item(fields: Partial<TermPreparationItem> & Pick<TermPreparationItem, "key" | "label" | "status" | "detail">): TermPreparationItem {
  return { issues: [], action: null, actionLabel: null, href: null, ...fields };
}

/**
 * "Prepare new term" (BUILD_PLAN.md §5): a readiness checklist for one term
 * measured against the term before it, and one-click copies of what is
 * normally the same from term to term. Every action is idempotent — it only
 * fills what the target term lacks — so re-running is always safe.
 *
 * The timetable and elective copies are same-session only: ClassArm,
 * StaffAssignment and StudentDepartment rows all belong to a session, so a
 * previous-session timetable or elective set points at the wrong arms.
 */
@Injectable()
export class TermPreparationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly enrollments: StudentSubjectEnrollmentService,
  ) {}

  private async loadTerms(termId: string) {
    const term = await this.prisma.term.findUniqueOrThrow({ where: { id: termId } });
    const previous = await findPreviousTerm(this.prisma, term);
    return { term, previous };
  }

  private requireSameSessionPrevious(term: Term, previous: Term | null, what: string): Term {
    if (!previous) throw new BadRequestException(`There is no earlier term to copy the ${what} from`);
    if (previous.academicSessionId !== term.academicSessionId) {
      throw new BadRequestException(
        `${previous.name} belongs to another academic session, whose class arms and teacher assignments don't carry over — set up the ${what} for ${term.name} directly instead`,
      );
    }
    return previous;
  }

  async checklist(termId: string): Promise<TermPreparationChecklist> {
    const { term, previous } = await this.loadTerms(termId);
    const sameSession = Boolean(previous && previous.academicSessionId === term.academicSessionId);

    const items: TermPreparationItem[] = [
      await this.assessmentStructureItem(term, previous),
      await this.reportWindowItem(term, previous),
      await this.subjectSwitchOffItem(term, previous),
      await this.calendarItem(term),
      await this.timetableItem(term, previous, sameSession),
      this.currentTermItem(term),
      await this.electivesItem(term, previous, sameSession),
      await this.feesItem(term, previous),
    ];

    return {
      term: summarize(term),
      previousTerm: previous ? { ...summarize(previous), sameSession } : null,
      items,
    };
  }

  private async assessmentStructureItem(term: Term, previous: Term | null): Promise<TermPreparationItem> {
    const [components, previousComponents] = await Promise.all([
      this.prisma.assessmentComponent.findMany({ where: { termId: term.id }, orderBy: { sequence: "asc" } }),
      previous ? this.prisma.assessmentComponent.findMany({ where: { termId: previous.id }, select: { classLevelCategory: true } }) : [],
    ]);
    const have = new Set(components.map((c) => c.classLevelCategory));
    const missing = [...new Set(previousComponents.map((c) => c.classLevelCategory))].filter((c) => !have.has(c));

    const issues: string[] = [];
    for (const category of have) {
      const group = components.filter((c) => c.classLevelCategory === category);
      const total = group.reduce((sum, c) => sum + Number(c.maxScore), 0);
      if (!isStructureComplete(group.map((c) => Number(c.maxScore)))) {
        issues.push(`${CATEGORY_LABEL[category]}: components add up to ${total}, not 100`);
      }
      for (const c of group) {
        if (!c.inputOpensAt || !c.inputClosesAt || !c.publishAt) {
          issues.push(`${CATEGORY_LABEL[category]} ${c.name}: dates not set yet, so it won't open on its own`);
          continue;
        }
        for (const problem of componentDateProblems(term, c)) {
          issues.push(`${CATEGORY_LABEL[category]} ${c.name} (${c.status}): ${problem}`);
        }
      }
    }

    const groups = [...have].map((c) => CATEGORY_LABEL[c]).join(", ");
    return item({
      key: "assessment-structure",
      label: "Assessment components",
      status: missing.length > 0 ? "todo" : issues.length > 0 ? "warning" : have.size > 0 ? "done" : "info",
      detail:
        missing.length > 0
          ? `No components yet for ${missing.map((c) => CATEGORY_LABEL[c]).join(", ")}${have.size ? ` (${groups} already set up)` : ""}`
          : have.size > 0
            ? `Set up for ${groups}`
            : "No class group had assessment components last term",
      issues,
      action: missing.length > 0 ? "assessment-structure" : null,
      actionLabel: missing.length > 0 && previous ? `Copy from ${previous.name}` : null,
      href: "/assessment-setup?tab=components",
    });
  }

  private async reportWindowItem(term: Term, previous: Term | null): Promise<TermPreparationItem> {
    const [windows, previousWindows] = await Promise.all([
      this.prisma.reportWindow.findMany({ where: { termId: term.id } }),
      previous ? this.prisma.reportWindow.findMany({ where: { termId: previous.id }, select: { classLevelCategory: true } }) : [],
    ]);
    const have = new Set(windows.map((w) => w.classLevelCategory));
    const missing = previousWindows.map((w) => w.classLevelCategory).filter((c) => !have.has(c));
    const issues = windows.flatMap((w) =>
      reportWindowDateProblems(term, w).map((problem) => `${CATEGORY_LABEL[w.classLevelCategory]}: ${problem}`),
    );
    return item({
      key: "report-windows",
      label: "Report windows (skills & class-teacher comments)",
      status: missing.length > 0 ? "todo" : issues.length > 0 ? "warning" : windows.length > 0 ? "done" : "info",
      detail:
        missing.length > 0
          ? `Missing for ${missing.map((c) => CATEGORY_LABEL[c]).join(", ")}`
          : windows.length > 0
            ? `Set for ${windows.map((w) => CATEGORY_LABEL[w.classLevelCategory]).join(", ")}`
            : "None last term either",
      issues,
      href: "/assessment-setup?tab=windows",
    });
  }

  private async subjectSwitchOffItem(term: Term, previous: Term | null): Promise<TermPreparationItem> {
    const include = { classSubject: true, subject: { select: { name: true } } } as const;
    const [current, prior] = await Promise.all([
      this.prisma.classSubjectTermStatus.findMany({ where: { termId: term.id, isActive: false }, include }),
      previous ? this.prisma.classSubjectTermStatus.findMany({ where: { termId: previous.id, isActive: false }, include }) : [],
    ]);
    const label = (s: (typeof current)[number]) => `${s.subject.name} (${CATEGORY_LABEL[s.classSubject.classLevelCategory]})`;
    const off = new Set(current.map((s) => `${s.classSubjectId}|${s.subjectId}`));
    const notRepeated = prior.filter((s) => !off.has(`${s.classSubjectId}|${s.subjectId}`));
    return item({
      key: "subject-switch-offs",
      label: "Subjects switched off for this term",
      status: notRepeated.length > 0 ? "warning" : "done",
      detail:
        current.length > 0
          ? `Off this term: ${current.map(label).join(", ")}`
          : "Every assigned subject is on for this term",
      issues: notRepeated.map((s) => `${label(s)} was switched off last term but is on this term — switch it off again if that still applies`),
      href: "/subjects",
    });
  }

  private async calendarItem(term: Term): Promise<TermPreparationItem> {
    const [holidays, events] = await Promise.all([
      // termId is optional on a holiday, so match by date as well, like the
      // dashboard and attendance readers do; a row linked to this term but
      // dated outside it is still listed so its problem gets flagged.
      this.prisma.schoolHoliday.findMany({
        where: { OR: [{ termId: term.id }, { date: { gte: term.startDate, lte: term.endDate } }] },
        orderBy: { date: "asc" },
      }),
      this.prisma.schoolEvent.findMany({ where: { termId: term.id }, orderBy: { date: "asc" } }),
    ]);
    const issues: string[] = [];
    for (const h of holidays) {
      const key = toDateKey(h.date);
      const day = new Date(`${key}T00:00:00Z`).getUTCDay();
      if (day === 0 || day === 6) issues.push(`Holiday "${h.name}" falls on a ${day === 0 ? "Sunday" : "Saturday"} (${key}) — school days around it won't count as holidays`);
      if (key < toDateKey(term.startDate) || key > toDateKey(term.endDate)) issues.push(`Holiday "${h.name}" (${key}) is outside ${term.name}`);
    }
    for (const e of events) {
      for (const problem of eventDateProblems(term, e)) issues.push(`Event "${e.name}" ${problem}`);
    }
    const hasMidTerm = holidays.some((h) => /mid[\s-]?term/i.test(h.name));
    if (holidays.length > 0 && !hasMidTerm) issues.push("No holiday named as a mid-term break yet");
    return item({
      key: "calendar",
      label: "Holidays & events",
      status: holidays.length === 0 ? "todo" : issues.length > 0 ? "warning" : "done",
      detail:
        holidays.length === 0
          ? "No holidays recorded for this term (mid-term break, public holidays)"
          : `${plural(holidays.length, "holiday day")} and ${plural(events.length, "event")} recorded`,
      issues,
      href: "/attendance?tab=holidays",
    });
  }

  private async timetableItem(term: Term, previous: Term | null, sameSession: boolean): Promise<TermPreparationItem> {
    const [count, pending] = await Promise.all([
      this.prisma.timetableSlot.count({ where: { termId: term.id, approvalStatus: TimetableApprovalStatus.APPROVED } }),
      this.prisma.timetableSlot.count({ where: { termId: term.id, approvalStatus: { in: PENDING_SLOT_STATUSES } } }),
    ]);
    if (count > 0) {
      return item({ key: "timetable", label: "Class timetable", status: "done", detail: `${plural(count, "slot")} on the timetable`, href: "/planner" });
    }
    if (pending > 0) {
      return item({
        key: "timetable",
        label: "Class timetable",
        status: "todo",
        detail: `${plural(pending, "generated slot")} awaiting review — approve or reject them on the Planner`,
        href: "/planner",
      });
    }
    if (!previous || !sameSession) {
      return item({
        key: "timetable",
        label: "Class timetable",
        status: "todo",
        detail: previous
          ? `${previous.name} is in another session, so its timetable can't be copied — generate or build this term's on the Planner`
          : "No timetable yet — generate or build one on the Planner",
        href: "/planner",
      });
    }
    const plan = await this.planTimetableCopy(term, previous);
    return item({
      key: "timetable",
      label: "Class timetable",
      status: "todo",
      detail:
        plan.rows.length > 0
          ? `No timetable yet — ${plural(plan.rows.length, "slot")} from ${previous.name} can be copied as they are`
          : `No timetable yet, and ${previous.name} has none to copy`,
      issues: plan.skipped.map((s) => `Won't copy ${s.label}: ${s.reason}`),
      action: plan.rows.length > 0 ? "timetable" : null,
      actionLabel: plan.rows.length > 0 ? `Copy ${previous.name}'s timetable` : null,
      href: "/planner",
    });
  }

  private currentTermItem(term: Term): TermPreparationItem {
    return item({
      key: "current-term",
      label: "Current term",
      status: term.isCurrent ? "done" : "todo",
      detail: term.isCurrent
        ? `${term.name} is the current term — compulsory subjects enroll automatically`
        : `Set ${term.name} as current (Terms tab) when it's ready: that's what enrolls every student in their compulsory subjects`,
      href: "/academic-structure?tab=terms",
    });
  }

  private async electivesItem(term: Term, previous: Term | null, sameSession: boolean): Promise<TermPreparationItem> {
    const base = { key: "electives", label: "Electives & departmental subjects", href: "/students" };
    if (!previous || !sameSession) {
      return item({
        ...base,
        status: "info",
        detail: previous
          ? `${previous.name} is in another session — enroll this session's electives on each student's profile`
          : "No earlier term to carry electives forward from",
      });
    }
    const plan = await this.planElectiveCarryForward(term, previous);
    const missing = plan.toEnroll.length;
    return item({
      ...base,
      status: missing > 0 ? "todo" : plan.alreadyPresent > 0 ? "done" : "info",
      detail:
        missing > 0
          ? `${plural(missing, "elective/departmental enrollment")} from ${previous.name} not yet carried into ${term.name}`
          : plan.alreadyPresent > 0
            ? `All ${plural(plan.alreadyPresent, "enrollment")} from ${previous.name} are in ${term.name}`
            : `No students took electives in ${previous.name}`,
      issues: plan.skipped.map((s) => `Won't carry ${s.label}: ${s.reason}`),
      action: missing > 0 ? "electives" : null,
      actionLabel: missing > 0 ? `Carry forward from ${previous.name}` : null,
    });
  }

  private async feesItem(term: Term, previous: Term | null): Promise<TermPreparationItem> {
    const [fees, previousFees, invoices] = await Promise.all([
      this.prisma.feeStructure.count({ where: { termId: term.id } }),
      previous ? this.prisma.feeStructure.count({ where: { termId: previous.id } }) : 0,
      this.prisma.invoice.count({ where: { termId: term.id } }),
    ]);
    return item({
      key: "fees",
      label: "Fees & invoices",
      status: fees === 0 && previousFees > 0 ? "todo" : "info",
      detail:
        fees === 0
          ? previousFees > 0
            ? `No fee structures yet (${previous?.name} had ${previousFees}) — copy them on the Fees page, leaving out yearly fees for terminal classes`
            : "No fee structures yet"
          : `${plural(fees, "fee structure")}, ${plural(invoices, "invoice")} generated`,
      href: "/fees?tab=structures",
    });
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  async copyAssessmentStructure(termId: string, userId: string): Promise<TermPreparationResult> {
    const { term, previous } = await this.loadTerms(termId);
    if (!previous) throw new BadRequestException("There is no earlier term to copy the assessment structure from");
    const result = await this.prisma.$transaction((tx) =>
      copyAssessmentStructure(tx, { fromTermId: previous.id, toTermId: term.id, createdByUserId: userId }),
    );
    return {
      action: "assessment-structure",
      created: result.created,
      alreadyPresent: result.alreadyPresent.length,
      skipped: [],
      summary:
        result.created > 0
          ? `Copied ${plural(result.created, "component")} for ${result.categories.map((c) => CATEGORY_LABEL[c]).join(", ")} as DRAFT with no dates — set each one's dates on the Assessments page`
          : "Every class group already has components for this term",
    };
  }

  /**
   * Which of the previous term's APPROVED slots can be copied as they are.
   * A slot is skipped (with its reason) when it would no longer be valid:
   * the teacher left or lost the assignment, or the subject was retired,
   * unassigned or switched off for this term or class level.
   */
  private async planTimetableCopy(term: Term, previous: Term) {
    const [slots, assignments, classSubjects, termOff, levelOff] = await Promise.all([
      this.prisma.timetableSlot.findMany({
        where: { termId: previous.id, approvalStatus: TimetableApprovalStatus.APPROVED },
        include: {
          classArm: { include: { classLevel: true } },
          subject: true,
          staff: { include: { user: { select: { firstName: true, lastName: true } } } },
        },
        orderBy: [{ classArmId: "asc" }, { dayOfWeek: "asc" }, { startTime: "asc" }],
      }),
      this.prisma.staffAssignment.findMany({
        where: { academicSessionId: term.academicSessionId, isActive: true, assignmentType: AssignmentType.SUBJECT_TEACHER },
        select: { staffId: true, classArmId: true, subjectId: true },
      }),
      this.prisma.classSubject.findMany({ select: { id: true, classLevelCategory: true, subjectId: true } }),
      this.prisma.classSubjectTermStatus.findMany({ where: { termId: term.id, isActive: false }, select: { classSubjectId: true, subjectId: true } }),
      this.prisma.classSubjectLevelStatus.findMany({ where: { isActive: false }, select: { classSubjectId: true, classLevelId: true } }),
    ]);

    const assigned = new Set(assignments.map((a) => `${a.staffId}|${a.classArmId}|${a.subjectId}`));
    const classSubjectId = new Map(classSubjects.map((cs) => [`${cs.classLevelCategory}|${cs.subjectId}`, cs.id]));
    const switchedOff = new Set(termOff.map((s) => `${s.classSubjectId}|${s.subjectId}`));
    const levelSwitchedOff = new Set(levelOff.map((s) => `${s.classSubjectId}|${s.classLevelId}`));

    const rows: typeof slots = [];
    const skipped: TermPreparationSkippedRow[] = [];
    for (const slot of slots) {
      const ownSubjectId = slot.subject.parentSubjectId ?? slot.subjectId;
      const csId = classSubjectId.get(`${slot.classArm.classLevel.category}|${ownSubjectId}`);
      const reason =
        slot.staff.status !== StaffStatus.ACTIVE
          ? `${formatPersonName(slot.staff.user)} is no longer active staff`
          : !assigned.has(`${slot.staffId}|${slot.classArmId}|${slot.subjectId}`) &&
              !(slot.subject.parentSubjectId && assigned.has(`${slot.staffId}|${slot.classArmId}|${slot.subject.parentSubjectId}`))
            ? `${formatPersonName(slot.staff.user)} no longer teaches it to this class`
            : !slot.subject.isActive || slot.subject.isGroup
              ? "the subject is retired"
              : !csId
                ? "the subject is no longer assigned to this class"
                : switchedOff.has(`${csId}|${slot.subjectId}`) || switchedOff.has(`${csId}|${ownSubjectId}`)
                  ? `the subject is switched off for ${term.name}`
                  : levelSwitchedOff.has(`${csId}|${slot.classArm.classLevelId}`)
                    ? `the subject is switched off for ${slot.classArm.classLevel.name}`
                    : null;
      if (reason) {
        skipped.push({
          label: `${slot.classArm.classLevel.name} ${slot.classArm.name} · ${slot.subject.name} · ${DAY_LABEL[slot.dayOfWeek] ?? slot.dayOfWeek} ${slot.startTime}`,
          reason,
        });
      } else {
        rows.push(slot);
      }
    }
    return { rows, skipped };
  }

  /**
   * Copies the previous term's approved timetable, slot for slot, into a
   * term that has none. Only into an empty term: merging into a partly
   * built timetable could create clashes, while a subset of a clash-free
   * timetable is always clash-free, so no conflict check is needed here.
   */
  async copyTimetable(termId: string, userId: string): Promise<TermPreparationResult> {
    const { term, previous: maybePrevious } = await this.loadTerms(termId);
    const previous = this.requireSameSessionPrevious(term, maybePrevious, "timetable");
    const plan = await this.planTimetableCopy(term, previous);
    const now = new Date();
    // The emptiness check and the insert share one transaction under a
    // per-term advisory lock, so two clicks at once can't both see an empty
    // term and copy the timetable twice. REJECTED slots don't count as a
    // timetable; DRAFT/PENDING_REVIEW ones do, since approving them later
    // would clash with the copy.
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`timetable-copy:${term.id}`}))`;
      const existing = await tx.timetableSlot.count({
        where: { termId: term.id, approvalStatus: { not: TimetableApprovalStatus.REJECTED } },
      });
      if (existing > 0) {
        throw new BadRequestException(
          `${term.name} already has ${plural(existing, "timetable slot")} — edit it on the Planner, or clear it first to copy ${previous.name}'s`,
        );
      }
      if (plan.rows.length === 0) return;
      await tx.timetableSlot.createMany({
        data: plan.rows.map((slot) => ({
          id: randomUUID(),
          classArmId: slot.classArmId,
          subjectId: slot.subjectId,
          staffId: slot.staffId,
          academicSessionId: term.academicSessionId,
          termId: term.id,
          dayOfWeek: slot.dayOfWeek,
          startTime: slot.startTime,
          endTime: slot.endTime,
          venue: slot.venue,
          excludeFromStaffAvailability: slot.excludeFromStaffAvailability,
          generatedBy: slot.generatedBy,
          approvalStatus: TimetableApprovalStatus.APPROVED,
          approvedByUserId: userId,
          approvedAt: now,
        })),
      });
    });
    return {
      action: "timetable",
      created: plan.rows.length,
      alreadyPresent: 0,
      skipped: plan.skipped,
      summary:
        `Copied ${plural(plan.rows.length, "slot")} from ${previous.name}` +
        (plan.skipped.length > 0 ? `; ${plural(plan.skipped.length, "slot")} left out (see below) — fill those gaps on the Planner` : ""),
    };
  }

  /**
   * Last term's ACTIVE GENERAL/DEPARTMENT enrollments for students who are
   * still ACTIVE, split into those to carry, those the term already has (in
   * any status — a DROPPED one was dropped on purpose, so it's never
   * revived), and those skipped because the student changed class.
   */
  private async planElectiveCarryForward(term: Term, previous: Term) {
    const [electiveClassSubjects, source, existing] = await Promise.all([
      this.prisma.classSubject.findMany({
        where: { type: { in: [SubjectType.GENERAL, SubjectType.DEPARTMENT] } },
        select: { classLevelCategory: true, subjectId: true },
      }),
      this.prisma.studentSubjectEnrollment.findMany({
        where: { termId: previous.id, status: "ACTIVE", student: { status: StudentStatus.ACTIVE } },
        include: {
          classArm: { include: { classLevel: true } },
          subject: { select: { name: true } },
          student: { select: { currentClassId: true, admissionNumber: true, user: { select: { firstName: true, lastName: true } } } },
        },
      }),
      this.prisma.studentSubjectEnrollment.findMany({ where: { termId: term.id }, select: { studentId: true, subjectId: true } }),
    ]);
    const isElective = new Set(electiveClassSubjects.map((cs) => `${cs.classLevelCategory}|${cs.subjectId}`));
    const present = new Set(existing.map((e) => `${e.studentId}|${e.subjectId}`));

    const toEnroll: (typeof source)[number][] = [];
    const skipped: TermPreparationSkippedRow[] = [];
    let alreadyPresent = 0;
    for (const enrollment of source) {
      if (!isElective.has(`${enrollment.classArm.classLevel.category}|${enrollment.subjectId}`)) continue;
      if (present.has(`${enrollment.studentId}|${enrollment.subjectId}`)) {
        alreadyPresent++;
        continue;
      }
      if (enrollment.student.currentClassId !== enrollment.classArmId) {
        skipped.push({
          label: `${formatPersonName(enrollment.student.user)} (${enrollment.student.admissionNumber}) · ${enrollment.subject.name}`,
          reason: "moved to another class since last term — enroll on the student's profile",
        });
        continue;
      }
      toEnroll.push(enrollment);
    }
    return { toEnroll, skipped, alreadyPresent };
  }

  /**
   * Re-enrolls students in last term's electives and departmental subjects
   * through StudentSubjectEnrollmentService.enrollMany, so every enrollment
   * rule (department match, per-term and per-level switch-offs) applies and
   * each enrollment's SubjectTermResult recompute is queued as usual. One
   * that the rules now refuse (e.g. the student's department changed) is
   * reported, not forced.
   */
  async carryForwardElectives(termId: string): Promise<TermPreparationResult> {
    const { term, previous: maybePrevious } = await this.loadTerms(termId);
    const previous = this.requireSameSessionPrevious(term, maybePrevious, "electives");
    const plan = await this.planElectiveCarryForward(term, previous);

    const byStudent = new Map<string, (typeof plan.toEnroll)[number][]>();
    for (const enrollment of plan.toEnroll) {
      const list = byStudent.get(enrollment.studentId) ?? [];
      list.push(enrollment);
      byStudent.set(enrollment.studentId, list);
    }

    let created = 0;
    const skipped = [...plan.skipped];
    // A few students at a time: one-by-one took ~10 s for 687 enrollments
    // locally and could outlast the request on a big school or a slow link,
    // while a small pool keeps well inside Prisma's connection limit. Each
    // student's subjects still go through enrollMany in order.
    const queue = [...byStudent.entries()];
    const enrollNext = async (): Promise<void> => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [studentId, list] = next;
        const first = list[0];
        if (!first) continue;
        const { student, classArmId } = first;
        const label = (subjectName: string) => `${formatPersonName(student.user)} (${student.admissionNumber}) · ${subjectName}`;
        try {
          const result = await this.enrollments.enrollMany({
            studentId,
            classArmId,
            academicSessionId: term.academicSessionId,
            termId: term.id,
            subjectIds: list.map((e) => e.subjectId),
          });
          created += result.enrolled.length;
          for (const failure of result.failed) {
            const subjectName = list.find((e) => e.subjectId === failure.subjectId)?.subject.name ?? "subject";
            skipped.push({ label: label(subjectName), reason: failure.error });
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : "Unknown error";
          for (const e of list) skipped.push({ label: label(e.subject.name), reason });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(ELECTIVE_CONCURRENCY, queue.length) }, enrollNext));

    return {
      action: "electives",
      created,
      alreadyPresent: plan.alreadyPresent,
      skipped,
      summary:
        `Enrolled ${plural(created, "elective/departmental subject")} from ${previous.name}` +
        (plan.alreadyPresent > 0 ? `; ${plural(plan.alreadyPresent, "was", "were")} already in ${term.name}` : "") +
        (skipped.length > 0 ? `; ${plural(skipped.length, "couldn't be carried", "couldn't be carried")} (see below)` : ""),
    };
  }
}

@Controller("terms/:id/preparation")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class TermPreparationController {
  constructor(private readonly service: TermPreparationService) {}

  @Get()
  @CheckPolicies((ability) => ability.can("manage", "AcademicStructure"))
  checklist(@Param("id") id: string) {
    return this.service.checklist(id);
  }

  @Post("assessment-structure")
  @CheckPolicies((ability) => ability.can("manage", "AcademicStructure"))
  @Audited("TermPreparation")
  copyAssessmentStructure(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.service.copyAssessmentStructure(id, user.id);
  }

  @Post("timetable")
  @CheckPolicies((ability) => ability.can("manage", "AcademicStructure"))
  @Audited("TermPreparation")
  copyTimetable(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.service.copyTimetable(id, user.id);
  }

  @Post("electives")
  @CheckPolicies((ability) => ability.can("manage", "AcademicStructure"))
  @Audited("TermPreparation")
  carryForwardElectives(@Param("id") id: string) {
    return this.service.carryForwardElectives(id);
  }
}
