import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDate,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
  MaxLength,
} from "class-validator";

export class AssignBlogEditorDto {
  @IsUUID()
  userId!: string;
}

export class CreateBlogCommissionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  topic!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  brief?: string;

  @IsUUID()
  leadEditorUserId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  writerUserIds!: string[];

  // A timestamp (deadlines have a time of day), so @Type + @IsDate per
  // CLAUDE.md, never @IsDateString.
  @Type(() => Date)
  @IsDate()
  writingClosesAt!: Date;
}

export class SetBlogCommissionWritersDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID("all", { each: true })
  writerUserIds!: string[];
}

export class ExtendBlogWindowDto {
  @Type(() => Date)
  @IsDate()
  writingClosesAt!: Date;
}

export class SetBlogLeadEditorDto {
  @IsUUID()
  userId!: string;
}

export class CancelBlogCommissionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

/** Super-Admin writing a post directly, outside any commission (FR10.8). */
export class CreateBlogPostDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;
}

export class UpdateBlogPostDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  excerpt?: string | null;

  // The rich-text editor's JSON document. Only "is an object" here; the
  // service validates it against @school/types' blogBodySchema (FR10.13)
  // and stores the parsed result.
  @IsOptional()
  @IsObject()
  body?: Record<string, unknown> | null;

  // A BlogMedia id of this post to use as the cover; null removes the cover.
  @IsOptional()
  @ValidateIf((_o, value) => value !== null)
  @IsUUID()
  coverMediaId?: string | null;

  // Admin-only, and only until first publish (frozen afterwards).
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "slug must be lower-case words joined by hyphens" })
  slug?: string;
}

export class SignOffBlogPostDto {
  // Required to be true when the post contains any image (FR10.12);
  // checked in the service, since only it knows whether there are images.
  @IsOptional()
  @IsBoolean()
  photoConsentConfirmed?: boolean;
}

export class PublishBlogPostDto {
  // Omitted or in the past = publish now; in the future = schedule.
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  publishAt?: Date;
}

export class BlogReviewNoteDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  note!: string;
}

export class CreateBlogReviewCommentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  body!: string;
}
