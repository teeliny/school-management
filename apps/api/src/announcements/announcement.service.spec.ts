import { BadRequestException } from "@nestjs/common";
import {
  announcementStatus,
  currentAnnouncements,
  formatChipDate,
  isSafeAnnouncementHref,
  schoolDateKey,
  toDateKey,
  type PublicAnnouncement,
} from "@school/types";
import { AnnouncementService } from "./announcement";

const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

function setup(existing: Record<string, unknown> = {}) {
  const prisma = {
    announcement: {
      create: jest.fn(({ data }) => Promise.resolve({ id: "a1", ...data })),
      update: jest.fn(({ data }) => Promise.resolve({ id: "a1", ...existing, ...data })),
      delete: jest.fn(() => Promise.resolve({ id: "a1" })),
      findMany: jest.fn(() => Promise.resolve([])),
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({
          id: "a1",
          message: "Second term resumes",
          label: "Resumes",
          eventDate: day("2027-01-11"),
          linkUrl: null,
          linkLabel: null,
          showFrom: day("2026-12-20"),
          showUntil: day("2027-01-11"),
          isEnabled: true,
          ...existing,
        }),
      ),
    },
  };
  const config = { get: jest.fn(() => undefined) };
  const service = new AnnouncementService(prisma as never, config as never);
  return { service, prisma, config };
}

const valid = {
  message: "  Second term resumes on Monday, 11 January 2027.  ",
  label: " Resumes ",
  eventDate: day("2027-01-11"),
  showFrom: day("2026-12-20"),
  showUntil: day("2027-01-11"),
};

describe("AnnouncementService", () => {
  it("creates with trimmed text and blank links stored as null", async () => {
    const { service, prisma } = setup();
    await service.create({ ...valid, linkUrl: "  ", linkLabel: "" });
    const data = prisma.announcement.create.mock.calls[0][0].data;
    expect(data.message).toBe("Second term resumes on Monday, 11 January 2027.");
    expect(data.label).toBe("Resumes");
    expect(data.linkUrl).toBeNull();
    expect(data.linkLabel).toBeNull();
  });

  it("asks the website to refresh after a write", async () => {
    const { service, config } = setup();
    await service.create(valid);
    expect(config.get).toHaveBeenCalledWith("BLOG_REVALIDATE_SECRET");
  });

  it("refuses an end before the start", async () => {
    const { service } = setup();
    await expect(service.create({ ...valid, showUntil: day("2026-12-19") })).rejects.toThrow(BadRequestException);
  });

  it("allows a one-day announcement", async () => {
    const { service } = setup();
    await expect(service.create({ ...valid, showFrom: day("2027-01-11") })).resolves.toBeDefined();
  });

  it.each(["javascript:alert(1)", "//evil.example", "/\\evil.example", "http://example.com", "mailto:x@y.z"])(
    "refuses the link %s",
    async (linkUrl) => {
      const { service } = setup();
      await expect(service.create({ ...valid, linkUrl, linkLabel: "More" })).rejects.toThrow(BadRequestException);
    },
  );

  it("needs both halves of a link", async () => {
    const { service } = setup();
    await expect(service.create({ ...valid, linkUrl: "/admissions" })).rejects.toThrow(/both/);
    await expect(service.create({ ...valid, linkLabel: "Apply" })).rejects.toThrow(/both/);
    await expect(service.create({ ...valid, linkUrl: "/admissions", linkLabel: "Apply" })).resolves.toBeDefined();
  });

  it("checks an update against the stored row it changes", async () => {
    const { service, prisma } = setup();
    // Moving only the start past the stored end is refused.
    await expect(service.update("a1", { showFrom: day("2027-02-01") })).rejects.toThrow(BadRequestException);
    // Adding only a link label, with no stored link, is refused.
    await expect(service.update("a1", { linkLabel: "More" })).rejects.toThrow(/both/);
    // Switching it off touches nothing else.
    await service.update("a1", { isEnabled: false });
    expect(prisma.announcement.update.mock.calls[0][0].data).toEqual({ isEnabled: false });
  });

  it("clears the chip date with null", async () => {
    const { service, prisma } = setup();
    await service.update("a1", { eventDate: null });
    expect(prisma.announcement.update.mock.calls[0][0].data).toEqual({ eventDate: null });
  });

  it("public feed: enabled, not ended by today's Lagos date, public fields only", async () => {
    const { service, prisma } = setup();
    prisma.announcement.findMany.mockResolvedValueOnce([
      {
        id: "a1",
        message: "m",
        label: "Resumes",
        eventDate: day("2027-01-11"),
        linkUrl: null,
        linkLabel: null,
        showFrom: day("2026-12-20"),
        showUntil: day("2027-01-11"),
        isEnabled: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] as never);
    // 23:30 UTC on 11 Jan is already 12 Jan in Lagos (UTC+1).
    const list = await service.findPublic(new Date("2027-01-11T23:30:00Z"));
    const where = prisma.announcement.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ isEnabled: true, showUntil: { gte: day("2027-01-12") } });
    expect(list).toEqual([
      {
        id: "a1",
        message: "m",
        label: "Resumes",
        eventDate: "2027-01-11",
        linkUrl: null,
        linkLabel: null,
        showFrom: "2026-12-20",
        showUntil: "2027-01-11",
      },
    ]);
  });
});

describe("announcement helpers (@school/types)", () => {
  it("uses the Lagos calendar day", () => {
    expect(schoolDateKey(new Date("2027-01-11T22:59:59Z"))).toBe("2027-01-11");
    expect(schoolDateKey(new Date("2027-01-11T23:00:00Z"))).toBe("2027-01-12");
  });

  it("shows a resumption notice through the day itself and not after", () => {
    const a = { isEnabled: true, showFrom: "2026-12-20", showUntil: "2027-01-11" };
    expect(announcementStatus(a, "2026-12-19")).toBe("SCHEDULED");
    expect(announcementStatus(a, "2026-12-20")).toBe("LIVE");
    expect(announcementStatus(a, "2027-01-11")).toBe("LIVE");
    expect(announcementStatus(a, "2027-01-12")).toBe("ENDED");
    expect(announcementStatus({ ...a, isEnabled: false }, "2027-01-01")).toBe("OFF");
  });

  it("picks today's announcements, soonest-ending first", () => {
    const base: Omit<PublicAnnouncement, "id" | "showFrom" | "showUntil"> = {
      message: "m",
      label: "Notice",
      eventDate: null,
      linkUrl: null,
      linkLabel: null,
    };
    const list = [
      { ...base, id: "later", showFrom: "2026-12-01", showUntil: "2027-03-01" },
      { ...base, id: "soon", showFrom: "2026-12-01", showUntil: "2027-01-11" },
      { ...base, id: "future", showFrom: "2027-01-05", showUntil: "2027-01-20" },
    ];
    expect(currentAnnouncements(list, "2027-01-01").map((a) => a.id)).toEqual(["soon", "later"]);
    expect(currentAnnouncements(list, "2027-01-12").map((a) => a.id)).toEqual(["future", "later"]);
  });

  it("formats the chip date and date keys", () => {
    expect(formatChipDate("2027-01-11")).toBe("11 JAN");
    expect(formatChipDate("2026-12-05")).toBe("5 DEC");
    expect(toDateKey(day("2027-01-11"))).toBe("2027-01-11");
    expect(toDateKey("2027-01-11T00:00:00.000Z")).toBe("2027-01-11");
  });

  it("accepts site paths and https only", () => {
    expect(isSafeAnnouncementHref("/admissions")).toBe(true);
    expect(isSafeAnnouncementHref("https://example.com/x")).toBe(true);
    expect(isSafeAnnouncementHref("//example.com")).toBe(false);
    expect(isSafeAnnouncementHref("/\\example.com")).toBe(false);
    expect(isSafeAnnouncementHref("data:text/html,x")).toBe(false);
    expect(isSafeAnnouncementHref("/\t/example.com")).toBe(false);
    expect(isSafeAnnouncementHref("/\n/example.com")).toBe(false);
  });
});
