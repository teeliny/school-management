import { TermReportCardType } from "@prisma/client";
import { IsEnum, IsUUID } from "class-validator";

/** Scope for TermReportCardService.bulkDownload: one class level (every arm), one term, one report type. */
export class BulkReportCardDownloadDto {
  @IsUUID()
  termId!: string;

  @IsUUID()
  classLevelId!: string;

  @IsEnum(TermReportCardType)
  reportType!: TermReportCardType;
}
