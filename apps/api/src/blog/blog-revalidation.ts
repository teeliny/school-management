import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { requestBlogRevalidation } from "@school/types";

/**
 * PRD FR10.9: tells the web app to drop its cached blog pages after a post is
 * published, edited while live, or archived. Called only after the database
 * transaction has committed, and never awaited by the request: a slow or
 * failed revalidation must not slow down or undo the publish (the pages then
 * refresh on their normal ISR interval instead).
 */
@Injectable()
export class BlogRevalidationService {
  private readonly logger = new Logger(BlogRevalidationService.name);
  private warnedNotConfigured = false;

  constructor(private readonly config: ConfigService) {}

  revalidate(slugs: string[]): void {
    if (slugs.length === 0) return;
    void this.send(slugs);
  }

  /** Exposed for tests; production code calls `revalidate`. */
  async send(slugs: string[]) {
    const result = await requestBlogRevalidation({
      webBaseUrl: this.config.get<string>("WEB_BASE_URL"),
      secret: this.config.get<string>("BLOG_REVALIDATE_SECRET"),
      slugs,
    });
    if (result.ok) return result;
    if ("skipped" in result) {
      // Expected in local dev; say so once rather than on every publish.
      if (!this.warnedNotConfigured) {
        this.logger.warn("BLOG_REVALIDATE_SECRET or WEB_BASE_URL is unset; public blog pages will refresh on their ISR interval only");
        this.warnedNotConfigured = true;
      }
    } else {
      this.logger.warn(`Blog revalidation failed for ${slugs.join(", ")}: ${result.error}`);
    }
    return result;
  }
}
