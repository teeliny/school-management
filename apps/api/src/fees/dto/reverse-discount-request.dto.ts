import { IsNotEmpty, IsString } from "class-validator";

export class ReverseDiscountRequestDto {
  @IsString()
  @IsNotEmpty()
  reason!: string;
}
