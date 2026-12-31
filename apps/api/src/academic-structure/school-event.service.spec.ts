import { SchoolEventService } from "./school-event";

describe("SchoolEventService date guard", () => {
  const term = { name: "2ND TERM", startDate: new Date("2027-01-11"), endDate: new Date("2027-04-16") };
  let prisma: { term: { findUniqueOrThrow: jest.Mock }; schoolEvent: { create: jest.Mock; update: jest.Mock; findUniqueOrThrow: jest.Mock } };
  let service: SchoolEventService;

  beforeEach(() => {
    prisma = {
      term: { findUniqueOrThrow: jest.fn().mockResolvedValue(term) },
      schoolEvent: { create: jest.fn(), update: jest.fn(), findUniqueOrThrow: jest.fn() },
    };
    service = new SchoolEventService(prisma as never);
  });

  it("rejects an event that ends before it starts", async () => {
    await expect(service.create({ name: "CULTURAL DAY", date: new Date("2027-03-03"), endDate: new Date("2026-03-03") })).rejects.toThrow(
      /ends \(3 Mar 2026\) before it starts/,
    );
    expect(prisma.schoolEvent.create).not.toHaveBeenCalled();
  });

  it("rejects an event filed under a term it falls outside", async () => {
    await expect(service.create({ name: "OLD SCHOOL DAY", date: new Date("2026-03-03"), termId: "t2" })).rejects.toThrow(/outside 2ND TERM/);
  });

  it("checks an update against the event's stored term and dates", async () => {
    prisma.schoolEvent.findUniqueOrThrow.mockResolvedValue({ date: new Date("2027-03-03"), endDate: null, termId: "t2" });
    await expect(service.update("e1", { date: new Date("2027-05-01") })).rejects.toThrow(/outside 2ND TERM/);
    await service.update("e1", { endDate: new Date("2027-03-04") });
    expect(prisma.schoolEvent.update).toHaveBeenCalledTimes(1);
  });
});
