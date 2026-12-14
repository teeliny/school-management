import { randomUUID } from "node:crypto";
import { BadRequestException, Body, Controller, Delete, Get, Injectable, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { Audited } from "../audit/audited.decorator";
import { CopyFeeStructuresDto, CreateFeeStructureDto, UpdateFeeStructureDto } from "./dto/fee-structure.dto";

const FEE_STRUCTURE_INCLUDE = { classLevels: { include: { classLevel: true } } } satisfies Prisma.FeeStructureInclude;

// What makes a fee in the target term "the same fee" for copy(): name,
// mandatory/optional and the exact set of class levels. Amount is left out on
// purpose, so a fee already copied and then repriced isn't added again. Name
// alone isn't enough: one term legitimately has several TUITION rows, one per
// group of class levels.
function copyKey(fee: { name: string; isMandatory: boolean; classLevels: { classLevelId: string }[] }) {
  const levels = fee.classLevels.map((level) => level.classLevelId).sort();
  return JSON.stringify([fee.name.trim().toLowerCase(), fee.isMandatory, levels]);
}

@Injectable()
export class FeeStructureService {
  constructor(private readonly prisma: PrismaService) {}

  create(dto: CreateFeeStructureDto) {
    const { classLevelIds, ...rest } = dto;
    return this.prisma.feeStructure.create({
      data: {
        ...rest,
        classLevels: classLevelIds?.length ? { create: classLevelIds.map((classLevelId) => ({ classLevelId })) } : undefined,
      },
      include: FEE_STRUCTURE_INCLUDE,
    });
  }

  // classLevelId filters to fee structures that apply to that class level —
  // either scoped directly to it, or school-wide (zero classLevels rows).
  findAll(termId?: string, classLevelId?: string) {
    return this.prisma.feeStructure.findMany({
      where: {
        termId,
        ...(classLevelId
          ? { OR: [{ classLevels: { none: {} } }, { classLevels: { some: { classLevelId } } }] }
          : {}),
      },
      include: FEE_STRUCTURE_INCLUDE,
      orderBy: { name: "asc" },
    });
  }

  findOne(id: string) {
    return this.prisma.feeStructure.findUniqueOrThrow({ where: { id }, include: FEE_STRUCTURE_INCLUDE });
  }

  // classLevelIds, if present in the DTO, fully replaces the existing set
  // (delete-then-recreate — this join table has no other data on its rows to
  // preserve, same "just swap the set" shape as StaffAssignment's sync).
  async update(id: string, dto: UpdateFeeStructureDto) {
    const { classLevelIds, ...rest } = dto;
    return this.prisma.$transaction(async (tx) => {
      if (classLevelIds !== undefined) {
        await tx.feeStructureClassLevel.deleteMany({ where: { feeStructureId: id } });
        if (classLevelIds.length) {
          await tx.feeStructureClassLevel.createMany({ data: classLevelIds.map((classLevelId) => ({ feeStructureId: id, classLevelId })) });
        }
      }
      return tx.feeStructure.update({ where: { id }, data: rest, include: FEE_STRUCTURE_INCLUDE });
    });
  }

  /**
   * Copies the chosen fees (name, amount, mandatory flag, class levels) into
   * one or more other terms. Student opt-ins and waivers belong to the source
   * term and are not carried over, and no invoice is touched. A fee the target
   * term already has (see copyKey) is skipped, so re-running is safe.
   */
  async copy(dto: CopyFeeStructuresDto) {
    const targetTermIds = [...new Set(dto.targetTermIds)];
    const feeStructureIds = [...new Set(dto.feeStructureIds)];
    if (targetTermIds.includes(dto.sourceTermId)) {
      throw new BadRequestException("Choose a different term to copy to");
    }

    return this.prisma.$transaction(async (tx) => {
      const fees = await tx.feeStructure.findMany({
        where: { id: { in: feeStructureIds }, termId: dto.sourceTermId },
        include: { classLevels: true },
        orderBy: { createdAt: "asc" },
      });
      if (fees.length !== feeStructureIds.length) {
        throw new BadRequestException("Some of the selected fees are no longer in the term being copied from");
      }
      const terms = await tx.term.findMany({ where: { id: { in: targetTermIds } }, orderBy: { startDate: "asc" } });
      if (terms.length !== targetTermIds.length) {
        throw new BadRequestException("One of the terms to copy to does not exist");
      }
      const existing = await tx.feeStructure.findMany({
        where: { termId: { in: targetTermIds } },
        include: { classLevels: true },
      });

      // Ids are generated here so both tables can be filled with one
      // createMany each, rather than a nested create per fee per term.
      // createdAt is staggered because invoice lines are ordered by it.
      const now = Date.now();
      const rows: Prisma.FeeStructureCreateManyInput[] = [];
      const levelRows: Prisma.FeeStructureClassLevelCreateManyInput[] = [];
      const results = terms.map((term) => {
        const existingKeys = new Set(existing.filter((fee) => fee.termId === term.id).map(copyKey));
        const toCopy = fees.filter((fee) => !existingKeys.has(copyKey(fee)));
        const created = toCopy.map((fee) => {
          const id = randomUUID();
          rows.push({
            id,
            academicSessionId: term.academicSessionId,
            termId: term.id,
            name: fee.name,
            amount: fee.amount,
            isMandatory: fee.isMandatory,
            createdAt: new Date(now + rows.length),
          });
          levelRows.push(...fee.classLevels.map(({ classLevelId }) => ({ feeStructureId: id, classLevelId })));
          return { id, name: fee.name, copiedFromId: fee.id };
        });
        return { termId: term.id, termName: term.name, created, skippedCount: fees.length - toCopy.length };
      });

      if (rows.length) await tx.feeStructure.createMany({ data: rows });
      if (levelRows.length) await tx.feeStructureClassLevel.createMany({ data: levelRows });
      return { terms: results };
    });
  }

  remove(id: string) {
    return this.prisma.feeStructure.delete({ where: { id } });
  }
}

// PRD §3.9/§5: the whole fees domain (this controller included) is Bursar/
// Super-Admin only — not even a plain Admin can read it, so every method
// here (including the two GETs) is gated, unlike most other CRUD
// controllers in this codebase where reads are open to any authenticated
// user.
@Controller("fee-structures")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class FeeStructureController {
  constructor(private readonly service: FeeStructureService) {}

  @Post()
  @CheckPolicies((ability) => ability.can("manage", "FeeStructure"))
  @Audited("FeeStructure", "feeStructure")
  create(@Body() dto: CreateFeeStructureDto) {
    return this.service.create(dto);
  }

  @Post("copy")
  @CheckPolicies((ability) => ability.can("manage", "FeeStructure"))
  @Audited("FeeStructure", "feeStructure")
  copy(@Body() dto: CopyFeeStructuresDto) {
    return this.service.copy(dto);
  }

  @Get()
  @CheckPolicies((ability) => ability.can("manage", "FeeStructure"))
  findAll(@Query("termId") termId?: string, @Query("classLevelId") classLevelId?: string) {
    return this.service.findAll(termId, classLevelId);
  }

  @Get(":id")
  @CheckPolicies((ability) => ability.can("manage", "FeeStructure"))
  findOne(@Param("id") id: string) {
    return this.service.findOne(id);
  }

  @Patch(":id")
  @CheckPolicies((ability) => ability.can("manage", "FeeStructure"))
  @Audited("FeeStructure", "feeStructure")
  update(@Param("id") id: string, @Body() dto: UpdateFeeStructureDto) {
    return this.service.update(id, dto);
  }

  @Delete(":id")
  @CheckPolicies((ability) => ability.can("manage", "FeeStructure"))
  @Audited("FeeStructure", "feeStructure")
  remove(@Param("id") id: string) {
    return this.service.remove(id);
  }
}
