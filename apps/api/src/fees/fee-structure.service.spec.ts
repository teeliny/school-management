import { BadRequestException } from "@nestjs/common";
import { FeeStructureService } from "./fee-structure";

const fee = (id: string, name: string, levels: string[], extra: object = {}) => ({
  id,
  termId: "t1",
  name,
  amount: 1000,
  isMandatory: true,
  classLevels: levels.map((classLevelId) => ({ feeStructureId: id, classLevelId })),
  ...extra,
});

const TUITION_JSS = fee("f1", "TUITION", ["jss1", "jss2"]);
const TUITION_SSS = fee("f2", "TUITION", ["sss1"]);
const UNIFORM = fee("f3", "UNIFORM", [], { isMandatory: false });

function setup(source: object[], existing: object[] = [], terms = [{ id: "t2", name: "2ND TERM", academicSessionId: "s1" }]) {
  const tx = {
    feeStructure: {
      findMany: jest.fn().mockResolvedValueOnce(source).mockResolvedValueOnce(existing),
      createMany: jest.fn(),
    },
    feeStructureClassLevel: { createMany: jest.fn() },
    term: { findMany: jest.fn().mockResolvedValue(terms) },
  };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  return { tx, service: new FeeStructureService(prisma as never) };
}

describe("FeeStructureService.copy", () => {
  it("copies the chosen fees, with their class levels, into every target term", async () => {
    const { tx, service } = setup(
      [TUITION_JSS, UNIFORM],
      [],
      [
        { id: "t2", name: "2ND TERM", academicSessionId: "s1" },
        { id: "t3", name: "1ST TERM", academicSessionId: "s2" },
      ],
    );
    const result = await service.copy({ sourceTermId: "t1", targetTermIds: ["t2", "t3"], feeStructureIds: ["f1", "f3"] });

    const rows = tx.feeStructure.createMany.mock.calls[0][0].data;
    expect(rows.map((r: { termId: string; academicSessionId: string; name: string; isMandatory: boolean }) => [r.termId, r.academicSessionId, r.name, r.isMandatory])).toEqual([
      ["t2", "s1", "TUITION", true],
      ["t2", "s1", "UNIFORM", false],
      ["t3", "s2", "TUITION", true],
      ["t3", "s2", "UNIFORM", false],
    ]);
    expect(tx.feeStructureClassLevel.createMany.mock.calls[0][0].data).toEqual([
      { feeStructureId: rows[0].id, classLevelId: "jss1" },
      { feeStructureId: rows[0].id, classLevelId: "jss2" },
      { feeStructureId: rows[2].id, classLevelId: "jss1" },
      { feeStructureId: rows[2].id, classLevelId: "jss2" },
    ]);
    expect(result.terms.map((t) => [t.created.length, t.skippedCount])).toEqual([[2, 0], [2, 0]]);
  });

  it("skips a fee the target already has even if repriced, but not a same-named fee for other classes", async () => {
    const existing = fee("x", "Tuition", ["jss2", "jss1"], { termId: "t2", amount: 9999 });
    const { tx, service } = setup([TUITION_JSS, TUITION_SSS], [existing]);
    const result = await service.copy({ sourceTermId: "t1", targetTermIds: ["t2"], feeStructureIds: ["f1", "f2"] });

    expect(result.terms[0]).toMatchObject({ skippedCount: 1, created: [{ copiedFromId: "f2" }] });
    expect(tx.feeStructure.createMany.mock.calls[0][0].data).toHaveLength(1);
  });

  it("rejects copying a term onto itself, and fees that aren't in the source term", async () => {
    const same = setup([TUITION_JSS]);
    await expect(same.service.copy({ sourceTermId: "t1", targetTermIds: ["t1"], feeStructureIds: ["f1"] })).rejects.toThrow(BadRequestException);

    const missing = setup([TUITION_JSS]);
    await expect(missing.service.copy({ sourceTermId: "t1", targetTermIds: ["t2"], feeStructureIds: ["f1", "nope"] })).rejects.toThrow(
      BadRequestException,
    );
    expect(missing.tx.feeStructure.createMany).not.toHaveBeenCalled();
  });
});
