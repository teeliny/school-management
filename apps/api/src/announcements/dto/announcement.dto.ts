import { PartialType } from "@nestjs/mapped-types";
import { Type } from "class-transformer";
import { IsBoolean, IsDate, IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import {
  ANNOUNCEMENT_LABEL_MAX,
  ANNOUNCEMENT_LINK_LABEL_MAX,
  ANNOUNCEMENT_LINK_URL_MAX,
  ANNOUNCEMENT_MESSAGE_MAX,
} from "@school/types";

// Dates are plain school days ("2027-01-11"), stored as Postgres DATE, so
// @Type(() => Date) + @IsDate() per CLAUDE.md, never @IsDateString().
export class CreateAnnouncementDto {
  @IsString()
  @MinLength(1)
  @MaxLength(ANNOUNCEMENT_MESSAGE_MAX)
  message!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(ANNOUNCEMENT_LABEL_MAX)
  label!: string;

  /** null clears it (the chip then shows only the label). */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  eventDate?: Date | null;

  @IsOptional()
  @IsString()
  @MaxLength(ANNOUNCEMENT_LINK_URL_MAX)
  linkUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(ANNOUNCEMENT_LINK_LABEL_MAX)
  linkLabel?: string | null;

  @Type(() => Date)
  @IsDate()
  showFrom!: Date;

  @Type(() => Date)
  @IsDate()
  showUntil!: Date;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

export class UpdateAnnouncementDto extends PartialType(CreateAnnouncementDto) {}
