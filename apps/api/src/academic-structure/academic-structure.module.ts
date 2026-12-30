import { Module } from "@nestjs/common";
import { SchoolLogoController, SchoolProfileController, SchoolProfileService } from "./school-profile";
import { AcademicSessionController, AcademicSessionService } from "./academic-session";
import { TermController, TermService } from "./term";
import { TermPreparationController, TermPreparationService } from "./term-preparation";
import { ClassLevelController, ClassLevelService } from "./class-level";
import { ClassArmController, ClassArmService } from "./class-arm";
import { DepartmentController, DepartmentService } from "./department";
import { StudentDepartmentController, StudentDepartmentService } from "./student-department";
import { SchoolEventController, SchoolEventService } from "./school-event";
import { SubjectModule } from "../subjects/subject.module";

@Module({
  imports: [SubjectModule],
  controllers: [
    SchoolProfileController,
    SchoolLogoController,
    AcademicSessionController,
    TermController,
    TermPreparationController,
    ClassLevelController,
    ClassArmController,
    DepartmentController,
    StudentDepartmentController,
    SchoolEventController,
  ],
  providers: [
    SchoolProfileService,
    AcademicSessionService,
    TermService,
    TermPreparationService,
    ClassLevelService,
    ClassArmService,
    DepartmentService,
    StudentDepartmentService,
    SchoolEventService,
  ],
  exports: [SchoolProfileService, AcademicSessionService],
})
export class AcademicStructureModule {}
