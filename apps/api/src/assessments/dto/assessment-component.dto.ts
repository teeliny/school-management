import { PartialType } from "@nestjs/mapped-types";
import { Type } from "class-transformer";
import { IsDate, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUUID, Min } from "class-validator";
import { AssessmentComponentType, ClassLevelCategory } from "@prisma/client";

// The three dates are optional: a component copied into another term
// (Prepare new term, or the Assessments page's "Copy structure") starts
// DRAFT with no dates until Admin sets them — the sweep never moves a
// dateless component (assessment-sweep.util.ts).
export class CreateAssessmentComponentDto {
  @IsUUID()
  termId!: string;

  @IsEnum(ClassLevelCategory)
  classLevelCategory!: ClassLevelCategory;

  @IsEnum(AssessmentComponentType)
  type!: AssessmentComponentType;

  @IsString()
  name!: string;

  @IsInt()
  @Min(1)
  sequence!: number;

  @IsNumber()
  maxScore!: number;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  inputOpensAt?: Date | null;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  inputClosesAt?: Date | null;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  publishAt?: Date | null;
}

export class UpdateAssessmentComponentDto extends PartialType(CreateAssessmentComponentDto) {}
