import { Module } from "@nestjs/common";
import { NotificationsModule } from "../notifications/notifications.module";
import { BlogAccessService } from "./blog-access";
import { BlogEditorialTeamController, BlogEditorialTeamService } from "./blog-editorial-team";
import { BlogCommissionController, BlogCommissionService } from "./blog-commission";
import { BlogPostController, BlogPostService } from "./blog-post";
import { BlogPublicController, BlogPublicService } from "./blog-public";
import { BlogMediaController, BlogMediaService, BlogPublicMediaController } from "./blog-media";
import { BlogRevalidationService } from "./blog-revalidation";
import { BlogNotificationService } from "./blog-notifications";
import { BlogPeopleService, BlogViewerController } from "./blog-viewer";

// PRD §3.12/§6.10, BUILD_PLAN Phase 9. Self-contained: nothing outside this
// module reads blog tables.
@Module({
  imports: [NotificationsModule],
  controllers: [
    BlogEditorialTeamController,
    BlogCommissionController,
    BlogPostController,
    BlogMediaController,
    BlogPublicController,
    BlogPublicMediaController,
    BlogViewerController,
  ],
  providers: [
    BlogAccessService,
    BlogEditorialTeamService,
    BlogCommissionService,
    BlogPostService,
    BlogMediaService,
    BlogPublicService,
    BlogRevalidationService,
    BlogNotificationService,
    BlogPeopleService,
  ],
})
export class BlogModule {}
