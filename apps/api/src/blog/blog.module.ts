import { Module } from "@nestjs/common";
import { BlogAccessService } from "./blog-access";
import { BlogEditorialTeamController, BlogEditorialTeamService } from "./blog-editorial-team";
import { BlogCommissionController, BlogCommissionService } from "./blog-commission";
import { BlogPostController, BlogPostService } from "./blog-post";
import { BlogPublicController, BlogPublicService } from "./blog-public";
import { BlogMediaController, BlogMediaService, BlogPublicMediaController } from "./blog-media";
import { BlogRevalidationService } from "./blog-revalidation";

// PRD §3.12/§6.10, BUILD_PLAN Phase 9. Self-contained: nothing outside this
// module reads blog tables.
@Module({
  controllers: [
    BlogEditorialTeamController,
    BlogCommissionController,
    BlogPostController,
    BlogMediaController,
    BlogPublicController,
    BlogPublicMediaController,
  ],
  providers: [
    BlogAccessService,
    BlogEditorialTeamService,
    BlogCommissionService,
    BlogPostService,
    BlogMediaService,
    BlogPublicService,
    BlogRevalidationService,
  ],
})
export class BlogModule {}
