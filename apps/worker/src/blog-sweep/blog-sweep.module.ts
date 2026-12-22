import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { QUEUE_NAMES } from "@school/types";
import { BlogSweepProcessor } from "./blog-sweep.processor";

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.BLOG_SWEEP })],
  providers: [BlogSweepProcessor],
})
export class BlogSweepModule {}
