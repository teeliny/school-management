import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { BlogCommissionStatus, BlogPostStage } from "@prisma/client";
import type { PrismaService } from "../prisma/prisma.service";
import type { StorageAdapter } from "../storage/storage-adapter";
import type { BlogAccessService } from "./blog-access";
import { BlogMediaService, MAX_BLOG_MEDIA_PER_POST, sniffImageType } from "./blog-media";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const HTML = Buffer.from("<html><script>alert(1)</script></html>");
const MEDIA_ID = "6f1c2a1e-7d6b-4a8e-9a43-0b9f2a7c1d11";

const file = (buffer: Buffer, mimetype: string) =>
  ({ buffer, mimetype, originalname: "relay photo.jpg", size: buffer.length }) as Express.Multer.File;

describe("sniffImageType", () => {
  it("recognises JPEG, PNG and WebP by their bytes", () => {
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(WEBP)).toBe("image/webp");
  });

  it("rejects anything else, whatever it claims to be", () => {
    expect(sniffImageType(HTML)).toBeNull();
    expect(sniffImageType(Buffer.from("GIF89a"))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("BlogMediaService (FR10.14)", () => {
  const writer = { id: "writer", roles: ["STUDENT"], assignmentTypes: [] };
  let prisma: {
    blogMedia: { count: jest.Mock; create: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock; delete: jest.Mock };
  };
  let storage: jest.Mocked<StorageAdapter>;
  let post: Record<string, unknown>;
  let service: BlogMediaService;

  const ctx = (stage: BlogPostStage) => ({
    stage,
    commission: {
      status: BlogCommissionStatus.OPEN,
      leadEditorUserId: "lead",
      writingClosesAt: new Date(Date.now() + 864e5),
      writerUserIds: ["writer"],
      inactiveStudentWriterUserIds: [],
    },
    signedOffByUserId: null,
    firstPublishedAt: null,
  });

  beforeEach(() => {
    prisma = {
      blogMedia: { count: jest.fn().mockResolvedValue(0), create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), delete: jest.fn() },
    };
    storage = { put: jest.fn(), get: jest.fn(), delete: jest.fn(), getSignedUrl: jest.fn().mockResolvedValue("https://signed") };
    post = { id: "post-1", stage: BlogPostStage.DRAFT, body: null, coverImageKey: null };
    const access = {
      resolveActor: jest.fn().mockResolvedValue({ userId: "writer", isSuperAdmin: false, isAdmin: false, isPrincipalTier: false, canManageEditorialTeam: false, isEditor: false }),
      loadPost: jest.fn(async () => post),
      buildContext: jest.fn(async () => ctx(post.stage as BlogPostStage)),
      assertParticipant: jest.fn(),
    };
    service = new BlogMediaService(prisma as unknown as PrismaService, access as unknown as BlogAccessService, storage);
    prisma.blogMedia.create.mockImplementation(async ({ data }) => ({ id: MEDIA_ID, ...data }));
  });

  describe("upload", () => {
    it("stores a real image under the post's prefix and returns a signed URL, never the key", async () => {
      const result = await service.upload("post-1", file(JPEG, "image/jpeg"), writer);
      const [key, , type] = storage.put.mock.calls[0];
      expect(key).toMatch(/^blog\/post-1\/[0-9a-f-]{36}-relay_photo\.jpg$/);
      expect(type).toBe("image/jpeg");
      expect(result).toEqual(expect.objectContaining({ id: MEDIA_ID, url: "https://signed" }));
      expect(result).not.toHaveProperty("storageKey");
    });

    it("rejects a file whose bytes don't match its claimed type", async () => {
      await expect(service.upload("post-1", file(HTML, "image/png"), writer)).rejects.toThrow(BadRequestException);
      await expect(service.upload("post-1", file(PNG, "image/jpeg"), writer)).rejects.toThrow(BadRequestException);
      expect(storage.put).not.toHaveBeenCalled();
    });

    it("is refused once the content is locked (after sign-off)", async () => {
      post.stage = BlogPostStage.AWAITING_PRINCIPAL;
      await expect(service.upload("post-1", file(JPEG, "image/jpeg"), writer)).rejects.toThrow(ForbiddenException);
    });

    it(`caps a post at ${MAX_BLOG_MEDIA_PER_POST} images`, async () => {
      prisma.blogMedia.count.mockResolvedValue(MAX_BLOG_MEDIA_PER_POST);
      await expect(service.upload("post-1", file(JPEG, "image/jpeg"), writer)).rejects.toThrow("at most");
    });
  });

  describe("remove", () => {
    const media = { id: MEDIA_ID, postId: "post-1", storageKey: "blog/post-1/x.jpg" };

    it("refuses while the image is the cover", async () => {
      post.coverImageKey = media.storageKey;
      prisma.blogMedia.findFirst.mockResolvedValue(media);
      await expect(service.remove("post-1", MEDIA_ID, writer)).rejects.toThrow("cover");
    });

    it("refuses while the image is in the body", async () => {
      post.body = { type: "doc", content: [{ type: "image", attrs: { mediaId: MEDIA_ID } }] };
      prisma.blogMedia.findFirst.mockResolvedValue(media);
      await expect(service.remove("post-1", MEDIA_ID, writer)).rejects.toThrow("still in the post");
      expect(prisma.blogMedia.delete).not.toHaveBeenCalled();
    });

    it("deletes the row and the stored object once unused", async () => {
      prisma.blogMedia.findFirst.mockResolvedValue(media);
      await service.remove("post-1", MEDIA_ID, writer);
      expect(prisma.blogMedia.delete).toHaveBeenCalledWith({ where: { id: MEDIA_ID } });
      expect(storage.delete).toHaveBeenCalledWith(media.storageKey);
    });
  });

  describe("publicFile", () => {
    it("only looks at live posts", async () => {
      prisma.blogMedia.findFirst.mockResolvedValue(null);
      await expect(service.publicFile(MEDIA_ID)).rejects.toThrow(NotFoundException);
      expect(prisma.blogMedia.findFirst.mock.calls[0][0].where.post).toEqual(
        expect.objectContaining({ stage: BlogPostStage.PUBLISHED, archivedAt: null }),
      );
    });

    it("refuses an image uploaded to a live post but not used in it", async () => {
      prisma.blogMedia.findFirst.mockResolvedValue({ id: MEDIA_ID, storageKey: "k", mimeType: "image/png", post: { body: { type: "doc", content: [] }, coverImageKey: null } });
      await expect(service.publicFile(MEDIA_ID)).rejects.toThrow(NotFoundException);
      expect(storage.get).not.toHaveBeenCalled();
    });

    it("serves an image in the body, or the cover, with its stored type", async () => {
      storage.get.mockResolvedValue(PNG);
      prisma.blogMedia.findFirst.mockResolvedValue({
        id: MEDIA_ID,
        storageKey: "k",
        mimeType: "image/png",
        post: { body: { type: "doc", content: [{ type: "image", attrs: { mediaId: MEDIA_ID } }] }, coverImageKey: null },
      });
      await expect(service.publicFile(MEDIA_ID)).resolves.toEqual({ body: PNG, type: "image/png" });
      prisma.blogMedia.findFirst.mockResolvedValue({ id: MEDIA_ID, storageKey: "k", mimeType: "image/png", post: { body: null, coverImageKey: "k" } });
      await expect(service.publicFile(MEDIA_ID)).resolves.toEqual({ body: PNG, type: "image/png" });
    });
  });
});
