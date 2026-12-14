import { SkillGroupValueType, type ClassLevelCategory, type Prisma } from "@prisma/client";
import type { PrismaService } from "../prisma/prisma.service";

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

/**
 * A class group with no assessment components at all for the term is
 * assessed on skills only (Reception): its subject enrolments never get
 * scores, so FULL_TERM readiness/publishing ignores subjects, and the
 * PRINCIPAL comment is built from skill ratings instead of an average. The
 * worker applies the same rule to the PDF (ReportCardProcessor).
 */
export async function isSkillsOnly(prisma: PrismaService, termId: string, category: ClassLevelCategory): Promise<boolean> {
  return (await prisma.assessmentComponent.count({ where: { termId, classLevelCategory: category } })) === 0;
}

/** Every applicable skill item is filled in, and at least one is RATING-type (generated comments are built from ratings). */
export async function isFullyRated(
  prisma: PrismaService,
  studentId: string,
  termId: string,
  academicSessionId: string,
  category: ClassLevelCategory,
): Promise<boolean> {
  const [items, ratings] = await Promise.all([
    prisma.skillAssessmentItem.findMany({
      where: requiredSkillItemsWhere(academicSessionId, category),
      select: { id: true, group: { select: { valueType: true } } },
    }),
    prisma.skillRating.findMany({ where: { studentId, termId }, select: { skillAssessmentItemId: true, rating: true, rangeText: true } }),
  ]);
  if (items.length === 0 || !items.some((i) => i.group.valueType === SkillGroupValueType.RATING)) return false;
  return items.every((item) => {
    const rating = ratings.find((r) => r.skillAssessmentItemId === item.id);
    return item.group.valueType === SkillGroupValueType.RATING ? Boolean(rating?.rating) : Boolean(rating?.rangeText?.trim());
  });
}
