import {
  BadRequestException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { randomUUID } from "node:crypto";
import { blogBodyImageIds, parseBlogBody } from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CurrentUser } from "../auth/current-user.decorator";
import type { RequestUser } from "../auth/jwt.strategy";
import { Audited } from "../audit/audited.decorator";
import { STORAGE_ADAPTER, type StorageAdapter } from "../storage/storage-adapter";
import { BlogAccessService } from "./blog-access";
import { contentEditMode } from "./blog-workflow";
import { livePostWhere } from "./blog-public";

export const MAX_BLOG_MEDIA_BYTES = 5 * 1024 * 1024;
export const MAX_BLOG_MEDIA_PER_POST = 30;
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
// Signed per response, so this only needs to outlive one editing session.
export const BLOG_MEDIA_SIGNED_URL_TTL_SECONDS = 60 * 60;

/**
 * The file's real type from its first bytes. The browser-supplied mimetype is
 * just a claim; this stops, say, an HTML file labelled image/png from being
 * stored (and later served) as an "image".
 */
export function sniffImageType(buf: Buffer): (typeof ALLOWED_MIME_TYPES)[number] | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

function safeFileName(name: string) {
  return name.replace(/[^\w.-]+/g, "_").slice(0, 120) || "image";
}

const blogMediaInterceptor = () =>
  FileInterceptor("file", {
    storage: memoryStorage(),
    limits: { fileSize: MAX_BLOG_MEDIA_BYTES },
    fileFilter: (_req, file, callback) => {
      if (!(ALLOWED_MIME_TYPES as readonly string[]).includes(file.mimetype)) {
        callback(new BadRequestException("Images must be JPEG, PNG or WebP"), false);
        return;
      }
      callback(null, true);
    },
  });

/**
 * PRD FR10.14: images in a post body or as its cover. Stored as object keys;
 * in-app reads get per-request signed URLs, and the public site gets bytes
 * only through BlogPublicMediaController below.
 */
@Injectable()
export class BlogMediaService {
  private readonly logger = new Logger(BlogMediaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: BlogAccessService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  /** Uploading is allowed exactly when editing the post's content is. */
  private async assertCanEdit(postId: string, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    const post = await this.access.loadPost(postId);
    const ctx = await this.access.buildContext(post);
    this.access.assertParticipant(actor, ctx);
    const mode = contentEditMode(actor, ctx, new Date());
    if ("denied" in mode) throw new ForbiddenException(mode.denied);
    return post;
  }

  async list(postId: string, user: RequestUser) {
    const actor = await this.access.resolveActor(user);
    const post = await this.access.loadPost(postId);
    this.access.assertParticipant(actor, await this.access.buildContext(post));
    return this.withUrls(await this.prisma.blogMedia.findMany({ where: { postId }, orderBy: { createdAt: "asc" } }));
  }

  async upload(postId: string, file: Express.Multer.File, user: RequestUser) {
    await this.assertCanEdit(postId, user);
    const sniffed = sniffImageType(file.buffer);
    if (!sniffed || sniffed !== file.mimetype) {
      throw new BadRequestException("This file isn't a valid JPEG, PNG or WebP image");
    }
    const count = await this.prisma.blogMedia.count({ where: { postId } });
    if (count >= MAX_BLOG_MEDIA_PER_POST) {
      throw new BadRequestException(`A post can have at most ${MAX_BLOG_MEDIA_PER_POST} images`);
    }

    const key = `blog/${postId}/${randomUUID()}-${safeFileName(file.originalname)}`;
    await this.storage.put(key, file.buffer, sniffed);
    const media = await this.prisma.blogMedia.create({
      data: {
        postId,
        storageKey: key,
        fileName: file.originalname.slice(0, 200),
        mimeType: sniffed,
        sizeBytes: file.size,
        uploadedByUserId: user.id,
      },
    });
    return (await this.withUrls([media]))[0];
  }

  /** Refused while the image is still in the post, so the body never points at nothing. */
  async remove(postId: string, mediaId: string, user: RequestUser) {
    const post = await this.assertCanEdit(postId, user);
    const media = await this.prisma.blogMedia.findFirst({ where: { id: mediaId, postId } });
    if (!media) throw new NotFoundException("Image not found");
    if (post.coverImageKey === media.storageKey) {
      throw new BadRequestException("This image is the post's cover. Choose another cover or remove it first");
    }
    const parsed = parseBlogBody(post.body);
    if (parsed.ok && blogBodyImageIds(parsed.body).includes(mediaId)) {
      throw new BadRequestException("This image is still in the post. Remove it from the text first");
    }
    await this.prisma.blogMedia.delete({ where: { id: mediaId } });
    try {
      await this.storage.delete(media.storageKey);
    } catch (error) {
      this.logger.warn(`Failed to delete storage object ${media.storageKey}: ${String(error)}`);
    }
    return { id: mediaId };
  }

  async withUrls<T extends { storageKey: string }>(rows: T[]) {
    return Promise.all(
      rows.map(async ({ storageKey, ...rest }) => ({
        ...rest,
        url: await this.storage.getSignedUrl(storageKey, BLOG_MEDIA_SIGNED_URL_TTL_SECONDS),
      })),
    );
  }

  /**
   * FR10.14: bytes for the public site, only for an image that is actually
   * part of a live post right now (in its body or as its cover). An image
   * uploaded to a published post but not used, or belonging to a draft,
   * scheduled, archived or rejected post, is a 404.
   */
  async publicFile(mediaId: string): Promise<{ body: Buffer; type: string }> {
    const media = await this.prisma.blogMedia.findFirst({
      where: { id: mediaId, post: livePostWhere() },
      include: { post: { select: { body: true, coverImageKey: true } } },
    });
    if (!media) throw new NotFoundException("Image not found");
    const parsed = parseBlogBody(media.post.body);
    const inBody = parsed.ok && blogBodyImageIds(parsed.body).includes(media.id);
    if (!inBody && media.post.coverImageKey !== media.storageKey) throw new NotFoundException("Image not found");
    return { body: await this.storage.get(media.storageKey), type: media.mimeType };
  }
}

@Controller("blog/posts/:postId/media")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class BlogMediaController {
  constructor(private readonly service: BlogMediaService) {}

  // No @CheckPolicies: same participation/edit rules as the post itself.
  @Get()
  list(@Param("postId") postId: string, @CurrentUser() user: RequestUser) {
    return this.service.list(postId, user);
  }

  @Post()
  @UseInterceptors(blogMediaInterceptor())
  @Audited("BlogMedia")
  upload(@Param("postId") postId: string, @UploadedFile() file: Express.Multer.File, @CurrentUser() user: RequestUser) {
    if (!file) throw new BadRequestException("File is required");
    return this.service.upload(postId, file, user);
  }

  @Delete(":mediaId")
  @Audited("BlogMedia")
  remove(@Param("postId") postId: string, @Param("mediaId") mediaId: string, @CurrentUser() user: RequestUser) {
    return this.service.remove(postId, mediaId, user);
  }
}

/**
 * Unauthenticated: the web app's /blog-media/[id] route proxies this, so the
 * public site never sees a storage URL. Its own controller because the guarded
 * one above applies to every route in it (same reason as SchoolLogoController).
 */
@Controller("public/blog/media")
export class BlogPublicMediaController {
  constructor(private readonly service: BlogMediaService) {}

  @Get(":mediaId")
  @Header("Cache-Control", "public, max-age=3600")
  @Header("X-Content-Type-Options", "nosniff")
  async get(@Param("mediaId", new ParseUUIDPipe()) mediaId: string) {
    const { body, type } = await this.service.publicFile(mediaId);
    return new StreamableFile(body, { type });
  }
}
