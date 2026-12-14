import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Injectable,
  NotFoundException,
  Patch,
  Post,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { memoryStorage } from "multer";
import { storedImageKey } from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { STORAGE_ADAPTER, type StorageAdapter } from "../storage/storage-adapter";
import { Audited } from "../audit/audited.decorator";
import { StoredImageUrlInterceptor } from "../common/stored-image-url.interceptor";
import { UpdateSchoolProfileDto } from "./dto/school-profile.dto";

const MAX_LOGO_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_LOGO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

@Injectable()
export class SchoolProfileService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  async get() {
    const profile = await this.prisma.schoolProfile.findFirst();
    if (!profile) throw new NotFoundException("School has not been set up yet — run `pnpm setup:school`");
    return profile;
  }

  async update(dto: UpdateSchoolProfileDto) {
    const profile = await this.get();
    return this.prisma.schoolProfile.update({ where: { id: profile.id }, data: dto });
  }

  async uploadLogo(file: Express.Multer.File) {
    const profile = await this.get();

    const key = `school-logo/${Date.now()}-${file.originalname}`;
    await this.storage.put(key, file.buffer, file.mimetype);
    // The key, not a URL — signed on read by StoredImageUrlInterceptor.
    await this.prisma.schoolProfile.update({ where: { id: profile.id }, data: { logoUrl: key } });
    return { logoUrl: key };
  }

  /** The logo's bytes for the public route below. */
  async logoFile(): Promise<{ body: Buffer; type: string }> {
    const key = storedImageKey((await this.get()).logoUrl);
    if (!key?.startsWith("school-logo/")) throw new NotFoundException("No school logo");
    const extension = key.split(".").pop()!.toLowerCase();
    const type = extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : "image/jpeg";
    return { body: await this.storage.get(key), type };
  }
}

@Controller("school-profile")
@UseGuards(JwtAuthGuard, PoliciesGuard)
@UseInterceptors(StoredImageUrlInterceptor)
export class SchoolProfileController {
  constructor(private readonly service: SchoolProfileService) {}

  @Get()
  get() {
    return this.service.get();
  }

  @Patch()
  @CheckPolicies((ability) => ability.can("manage", "SchoolProfile"))
  @Audited("SchoolProfile")
  update(@Body() dto: UpdateSchoolProfileDto) {
    return this.service.update(dto);
  }

  @Post("logo")
  @CheckPolicies((ability) => ability.can("manage", "SchoolProfile"))
  @Audited("SchoolProfile")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: memoryStorage(),
      limits: { fileSize: MAX_LOGO_FILE_SIZE_BYTES },
      fileFilter: (_req, file, callback) => {
        if (!ALLOWED_LOGO_MIME_TYPES.includes(file.mimetype)) {
          callback(new BadRequestException("Logo must be a JPEG, PNG, or WebP image"), false);
          return;
        }
        callback(null, true);
      },
    }),
  )
  uploadLogo(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException("Logo file is required");
    }
    return this.service.uploadLogo(file);
  }
}

/**
 * The school logo with no login, for emails (via the web app's /school-logo
 * route; see emailLogoUrl). Its own controller because the guarded one above
 * applies to every route in it, same reason as ReportCardVerificationController.
 */
@Controller("school-profile/logo")
export class SchoolLogoController {
  constructor(private readonly service: SchoolProfileService) {}

  @Get()
  @Header("Cache-Control", "public, max-age=86400")
  @Header("X-Content-Type-Options", "nosniff")
  async get() {
    const { body, type } = await this.service.logoFile();
    return new StreamableFile(body, { type });
  }
}
