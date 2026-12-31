import {
  Body,
  Controller,
  Delete,
  Get,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ClassLevelCategory, ReportWindowStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { Audited } from "../audit/audited.decorator";
import { CreateReportWindowDto, UpdateReportWindowDto } from "./dto/report-window.dto";
import { assertNoDateProblems, changesAny, reportWindowDateProblems } from "../common/term-date-rules";

@Injectable()
export class ReportWindowService {
  constructor(private readonly prisma: PrismaService) {}

  /** Rejects dates that don't belong to the window's term — see term-date-rules.ts. */
  private async assertDatesFitTerm(termId: string, dates: { inputOpensAt: Date; inputClosesAt: Date }) {
    const term = await this.prisma.term.findUniqueOrThrow({ where: { id: termId } });
    assertNoDateProblems("This report window", reportWindowDateProblems(term, dates));
  }

  async create(dto: CreateReportWindowDto, userId: string) {
    await this.assertDatesFitTerm(dto.termId, dto);
    return this.prisma.reportWindow.create({ data: { ...dto, createdByUserId: userId } });
  }

  async update(id: string, dto: UpdateReportWindowDto) {
    const existing = await this.prisma.reportWindow.findUniqueOrThrow({ where: { id } });
    if (!changesAny(existing, dto, ["termId", "inputOpensAt", "inputClosesAt"])) {
      return this.prisma.reportWindow.update({ where: { id }, data: dto });
    }
    await this.assertDatesFitTerm(dto.termId ?? existing.termId, {
      inputOpensAt: dto.inputOpensAt ?? existing.inputOpensAt,
      inputClosesAt: dto.inputClosesAt ?? existing.inputClosesAt,
    });
    return this.prisma.reportWindow.update({ where: { id }, data: dto });
  }

  findAll(filters: { termId?: string; classLevelCategory?: ClassLevelCategory }) {
    return this.prisma.reportWindow.findMany({ where: filters });
  }

  findOne(id: string) {
    return this.prisma.reportWindow.findUniqueOrThrow({ where: { id } });
  }

  remove(id: string) {
    return this.prisma.reportWindow.delete({ where: { id } });
  }

  forceOpen(id: string) {
    return this.prisma.reportWindow.update({ where: { id }, data: { status: ReportWindowStatus.OPEN } });
  }

  forceClose(id: string) {
    return this.prisma.reportWindow.update({ where: { id }, data: { status: ReportWindowStatus.CLOSED } });
  }
}

@Controller("report-windows")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class ReportWindowController {
  constructor(private readonly service: ReportWindowService) {}

  @Post()
  @CheckPolicies((ability) => ability.can("manage", "ReportWindow"))
  @Audited("ReportWindow")
  create(@Body() dto: CreateReportWindowDto, @CurrentUser() user: RequestUser) {
    return this.service.create(dto, user.id);
  }

  @Get()
  findAll(@Query("termId") termId?: string, @Query("classLevelCategory") classLevelCategory?: ClassLevelCategory) {
    return this.service.findAll({ termId, classLevelCategory });
  }

  @Get(":id")
  findOne(@Param("id") id: string) {
    return this.service.findOne(id);
  }

  @Patch(":id")
  @CheckPolicies((ability) => ability.can("manage", "ReportWindow"))
  @Audited("ReportWindow", "reportWindow")
  update(@Param("id") id: string, @Body() dto: UpdateReportWindowDto) {
    return this.service.update(id, dto);
  }

  @Delete(":id")
  @CheckPolicies((ability) => ability.can("manage", "ReportWindow"))
  @Audited("ReportWindow", "reportWindow")
  remove(@Param("id") id: string) {
    return this.service.remove(id);
  }

  @Patch(":id/force-open")
  @CheckPolicies((ability) => ability.can("manage", "ReportWindow"))
  @Audited("ReportWindow", "reportWindow")
  forceOpen(@Param("id") id: string) {
    return this.service.forceOpen(id);
  }

  @Patch(":id/force-close")
  @CheckPolicies((ability) => ability.can("manage", "ReportWindow"))
  @Audited("ReportWindow", "reportWindow")
  forceClose(@Param("id") id: string) {
    return this.service.forceClose(id);
  }
}
