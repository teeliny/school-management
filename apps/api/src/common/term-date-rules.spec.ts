import { changesAny, componentDateProblems, eventDateProblems, reportWindowDateProblems } from "./term-date-rules";

const term = { name: "2ND TERM", startDate: new Date("2027-01-11"), endDate: new Date("2027-04-16") };

describe("componentDateProblems", () => {
  it("accepts a component that opens at midnight Lagos time on the term's first day (23:00 UTC the day before)", () => {
    expect(
      componentDateProblems(term, {
        inputOpensAt: new Date("2027-01-10T23:00:00Z"),
        inputClosesAt: new Date("2027-02-18T11:00:00Z"),
        publishAt: new Date("2027-04-15T11:00:00Z"),
      }),
    ).toEqual([]);
  });

  it("rejects the previous term's dates (the 2026 JSS/SSS incident)", () => {
    const problems = componentDateProblems(term, {
      inputOpensAt: new Date("2026-09-14T05:00:00Z"),
      inputClosesAt: new Date("2026-10-22T11:00:00Z"),
      publishAt: new Date("2026-12-17T07:00:00Z"),
    });
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/^opens .*2026.*before 2ND TERM starts \(11 Jan 2027\)$/);
  });

  it("rejects one opening after the term ends, but lets closing/publishing run past the end", () => {
    expect(componentDateProblems(term, { inputOpensAt: new Date("2027-04-20T07:00:00Z") })).toEqual([
      expect.stringMatching(/after 2ND TERM ends/),
    ]);
    expect(
      componentDateProblems(term, {
        inputOpensAt: new Date("2027-04-09T00:00:00Z"),
        inputClosesAt: new Date("2027-04-20T11:00:00Z"),
        publishAt: new Date("2027-04-25T11:00:00Z"),
      }),
    ).toEqual([]);
  });

  it("rejects out-of-order dates", () => {
    expect(
      componentDateProblems(term, {
        inputOpensAt: new Date("2027-02-01T07:00:00Z"),
        inputClosesAt: new Date("2027-01-20T07:00:00Z"),
        publishAt: new Date("2027-01-19T07:00:00Z"),
      }),
    ).toEqual(["closes before it opens", "publishes before it closes"]);
  });

  it("ignores dates that aren't set (a carried-forward DRAFT component)", () => {
    expect(componentDateProblems(term, { inputOpensAt: null, inputClosesAt: null, publishAt: null })).toEqual([]);
  });
});

describe("reportWindowDateProblems", () => {
  it("accepts a window inside the term and rejects one that closes as it opens", () => {
    expect(
      reportWindowDateProblems(term, { inputOpensAt: new Date("2027-03-30T07:00:00Z"), inputClosesAt: new Date("2027-04-13T13:00:00Z") }),
    ).toEqual([]);
    const at = new Date("2027-03-30T07:00:00Z");
    expect(reportWindowDateProblems(term, { inputOpensAt: at, inputClosesAt: at })).toEqual(["closes before it opens"]);
  });
});

describe("eventDateProblems", () => {
  it("rejects an event that ends before it starts (Cultural Day, 2027-03-03 → 2026-03-03)", () => {
    expect(eventDateProblems(term, { date: new Date("2027-03-03"), endDate: new Date("2026-03-03") })).toEqual([
      "ends (3 Mar 2026) before it starts (3 Mar 2027)",
    ]);
  });

  it("rejects an event filed under a term it falls outside (Old School Day, 2026-03-03 in 2nd term)", () => {
    expect(eventDateProblems(term, { date: new Date("2026-03-03"), endDate: new Date("2026-03-03") })).toEqual([
      expect.stringMatching(/outside 2ND TERM/),
    ]);
  });

  it("only checks ordering for a school-wide event", () => {
    expect(eventDateProblems(null, { date: new Date("2026-03-03") })).toEqual([]);
  });
});

describe("changesAny", () => {
  const existing = { termId: "t2", opens: new Date("2027-01-10T23:00:00Z"), closes: null as Date | null };
  const keys = ["termId", "opens", "closes"] as const;

  it("is false for missing keys and for values equal to the stored ones", () => {
    expect(changesAny(existing, {}, keys)).toBe(false);
    expect(changesAny(existing, { termId: "t2", opens: new Date("2027-01-10T23:00:00Z"), closes: null }, keys)).toBe(false);
  });

  it("is true when a date, a cleared date or the term changes", () => {
    expect(changesAny(existing, { opens: new Date("2027-01-11T23:00:00Z") }, keys)).toBe(true);
    expect(changesAny(existing, { closes: new Date("2027-02-18T11:00:00Z") }, keys)).toBe(true);
    expect(changesAny({ ...existing, closes: new Date("2027-02-18T11:00:00Z") }, { closes: null }, keys)).toBe(true);
    expect(changesAny(existing, { termId: "t3" }, keys)).toBe(true);
  });
});
