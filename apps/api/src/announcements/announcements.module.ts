import { Module } from "@nestjs/common";
import { AnnouncementController, AnnouncementPublicController, AnnouncementService } from "./announcement";

@Module({
  controllers: [AnnouncementController, AnnouncementPublicController],
  providers: [AnnouncementService],
})
export class AnnouncementsModule {}
