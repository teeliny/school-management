import type { ClassLevelCategory, Prisma } from "@prisma/client";

/**
 * The skill items a student in `category` must be rated on: active items in
 * the session whose group is either unrestricted (no
 * SkillGroupClassLevelCategory rows = applies everywhere) or restricted to
 * include this category. Same rule SkillRatingService.assertApplicable
 * enforces on writes and SkillAssessmentItemService.findAllForSession uses
 * for the rating form. Used by the FULL_TERM publish gate/classReadiness
 * (term-report-card.ts) and by ReportCommentAutoGenerator's "fully rated"
 * check — without it, a Reception-only group would be "required" for a JSS
 * student who can never be rated on it.
 */
export function requiredSkillItemsWhere(academicSessionId: string, category: ClassLevelCategory): Prisma.SkillAssessmentItemWhereInput {
  return {
    academicSessionId,
    isActive: true,
    group: { OR: [{ classLevelCategories: { none: {} } }, { classLevelCategories: { some: { classLevelCategory: category } } }] },
  };
}
