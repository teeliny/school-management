import { PartialType } from "@nestjs/mapped-types";
import { ArrayNotEmpty, IsArray, IsBoolean, IsNumber, IsOptional, IsString, IsUUID, Min } from "class-validator";

export class CreateFeeStructureDto {
  // Omitted or empty = school-wide; set = applies only to those class levels.
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  classLevelIds?: string[];

  @IsUUID()
  academicSessionId!: string;

  @IsUUID()
  termId!: string;

  @IsString()
  name!: string;

  @IsNumber()
  @Min(0.01)
  amount!: number;

  @IsOptional()
  @IsBoolean()
  isMandatory?: boolean;
}

export class UpdateFeeStructureDto extends PartialType(CreateFeeStructureDto) {}

export class CopyFeeStructuresDto {
  @IsUUID()
  sourceTermId!: string;

  @IsArray()
  @ArrayNotEmpty()
  @IsUUID(undefined, { each: true })
  targetTermIds!: string[];

  // The individual fees the user ticked — never "everything in the term",
  // since some (e.g. a terminal class's once-a-year bill) must not repeat.
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID(undefined, { each: true })
  feeStructureIds!: string[];
}
