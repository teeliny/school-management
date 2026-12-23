import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Injectable,
  Logger,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Announcement } from "@prisma/client";
import {
  isSafeAnnouncementHref,
  requestAnnouncementsRevalidation,
  schoolDateKey,
  toDateKey,
  type PublicAnnouncement,
} from "@school/types";
import { PrismaService } from "../prisma/prisma.service";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { PoliciesGuard } from "../casl/policies.guard";
import { CheckPolicies } from "../casl/check-policies.decorator";
import { Audited } from "../audit/audited.decorator";
import { CreateAnnouncementDto, UpdateAnnouncementDto } from "./dto/announcement.dto";

/** Most the banner will ever be sent; it rotates through the ones live today. */
const PUBLIC_LIMIT = 20;

/** A whitespace-only optional field means "none". */
const blankToNull = (value: string | null | undefined) => {
  if (value === undefined) return undefined;
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

@Injectable()
export class AnnouncementService {
  private readonly logger = new Logger(AnnouncementService.name);
  private warnedNotConfigured = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  findAll() {
    return this.prisma.announcement.findMany({ orderBy: [{ showUntil: "desc" }, { createdAt: "desc" }] });
  }

  async create(dto: CreateAnnouncementDto) {
    const data = {
      ...dto,
      message: dto.message.trim(),
      label: dto.label.trim(),
      linkUrl: blankToNull(dto.linkUrl) ?? null,
      linkLabel: blankToNull(dto.linkLabel) ?? null,
    };
    this.assertValid(data);
    const created = await this.prisma.announcement.create({ data });
    this.revalidate();
    return created;
  }

  async update(id: string, dto: UpdateAnnouncementDto) {
    const existing = await this.prisma.announcement.findUniqueOrThrow({ where: { id } });
    const data = this.normalize(dto);
    this.assertValid({ ...existing, ...stripUndefined(data) });
    const updated = await this.prisma.announcement.update({ where: { id }, data });
    this.revalidate();
    return updated;
  }

  async remove(id: string) {
    const deleted = await this.prisma.announcement.delete({ where: { id } });
    this.revalidate();
    return deleted;
  }

  /**
   * The public banner's feed: enabled announcements that haven't ended yet,
   * including ones that start later. The web app filters to today's on every
   * render (`currentAnnouncements`), so a cached copy of this list still
   * starts and stops each one on the right day.
   */
  async findPublic(now: Date = new Date()): Promise<PublicAnnouncement[]> {
    const today = new Date(`${schoolDateKey(now)}T00:00:00.000Z`);
    const rows = await this.prisma.announcement.findMany({
      where: { isEnabled: true, showUntil: { gte: today } },
      orderBy: [{ showUntil: "asc" }, { showFrom: "asc" }],
      take: PUBLIC_LIMIT,
    });
    return rows.map((a) => ({
      id: a.id,
      message: a.message,
      label: a.label,
      eventDate: a.eventDate ? toDateKey(a.eventDate) : null,
      linkUrl: a.linkUrl,
      linkLabel: a.linkLabel,
      showFrom: toDateKey(a.showFrom),
      showUntil: toDateKey(a.showUntil),
    }));
  }

  private normalize(dto: UpdateAnnouncementDto) {
    return {
      ...dto,
      ...(dto.message !== undefined && { message: dto.message.trim() }),
      ...(dto.label !== undefined && { label: dto.label.trim() }),
      linkUrl: blankToNull(dto.linkUrl),
      linkLabel: blankToNull(dto.linkLabel),
    };
  }

  private assertValid(a: Merged) {
    if (!a.message) throw new BadRequestException("Write the message.");
    if (!a.label) throw new BadRequestException("Give the chip a label, e.g. Resumes or Notice.");
    if (toDateKey(a.showUntil) < toDateKey(a.showFrom)) {
      throw new BadRequestException("The last day to show it can't be before the first.");
    }
    if (a.linkUrl && !isSafeAnnouncementHref(a.linkUrl)) {
      throw new BadRequestException("The link must be a page on this site (starting with /) or an https:// address.");
    }
    if (Boolean(a.linkUrl) !== Boolean(a.linkLabel)) {
      throw new BadRequestException("A link needs both its address and the words to show.");
    }
  }

  /** Fire-and-forget, after the write: a failed call must not fail the save. */
  private revalidate() {
    void requestAnnouncementsRevalidation({
      webBaseUrl: this.config.get<string>("WEB_BASE_URL"),
      secret: this.config.get<string>("BLOG_REVALIDATE_SECRET"),
    }).then((result) => {
      if (result.ok) return;
      if ("skipped" in result) {
        if (!this.warnedNotConfigured) {
          this.logger.warn("BLOG_REVALIDATE_SECRET or WEB_BASE_URL is unset; the website's banner will refresh on its cache interval only");
          this.warnedNotConfigured = true;
        }
      } else {
        this.logger.warn(`Announcement revalidation failed: ${result.error}`);
      }
    });
  }
}

type Merged = Pick<Announcement, "message" | "label" | "showFrom" | "showUntil" | "linkUrl" | "linkLabel">;

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// Admin/Super-Admin only ("manage Announcement"). Every write is audited.
@Controller("announcements")
@UseGuards(JwtAuthGuard, PoliciesGuard)
export class AnnouncementController {
  constructor(private readonly service: AnnouncementService) {}

  @Get()
  @CheckPolicies((ability) => ability.can("manage", "Announcement"))
  findAll() {
    return this.service.findAll();
  }

  @Post()
  @CheckPolicies((ability) => ability.can("manage", "Announcement"))
  @Audited("Announcement")
  create(@Body() dto: CreateAnnouncementDto) {
    return this.service.create(dto);
  }

  @Patch(":id")
  @CheckPolicies((ability) => ability.can("manage", "Announcement"))
  @Audited("Announcement", "announcement")
  update(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateAnnouncementDto) {
    return this.service.update(id, dto);
  }

  @Delete(":id")
  @CheckPolicies((ability) => ability.can("manage", "Announcement"))
  @Audited("Announcement", "announcement")
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.service.remove(id);
  }
}

/** Unauthenticated: what the website's banner shows. Public fields only. */
@Controller("public/announcements")
export class AnnouncementPublicController {
  constructor(private readonly service: AnnouncementService) {}

  @Get()
  findPublic() {
    return this.service.findPublic();
  }
}
